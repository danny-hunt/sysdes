import { cdf, percentile, ZERO_DIST, type Dist } from './dist'
import { compileGraph, edgesForClass, type CompiledGraph, type GraphIssue } from './graph'
import { MetricsStore } from './metrics'
import { behaviorFor } from './nodes'
import type { NodeBehavior, NodeRuntime } from './nodes/behavior'
import { mulberry32, type Rng } from './rng'
import { DT_S, SECONDS_PER_MONTH, type AutoscalePolicy, type DesignEdge, type DesignGraph, type DesignNode, type EdgeTarget, type NodeTarget, type ProblemSpec, type RequestClass, type SimEvent, type SourceParams } from './types'

export class GraphValidationError extends Error {
  readonly issues: GraphIssue[]
  constructor(issues: GraphIssue[]) {
    super(`invalid design graph: ${issues.map((i) => i.message).join('; ')}`)
    this.issues = issues
  }
}

interface FutureLoad {
  nodeId: string
  edgeId: string
  classId: string
  rps: number
}

type BreakerPhase = 'closed' | 'open' | 'half'

interface BreakerState {
  phase: BreakerPhase
  openedAtS: number
  /** Smoothed edge failure fraction. */
  errFrac: number
}

/**
 * The simulation engine. Pure and synchronous: construct it, call tick()
 * repeatedly (or run()), read metrics. The worker wraps this; vitest drives
 * it directly.
 */
export class SimEngine {
  readonly dtS = DT_S
  readonly totalTicks: number
  readonly metrics: MetricsStore
  readonly problem: ProblemSpec
  tickIndex = 0

  private readonly compiled: CompiledGraph
  private readonly runtimes = new Map<string, NodeRuntime>()
  private readonly nodeBehaviors = new Map<string, NodeBehavior>()
  private readonly classes = new Map<string, RequestClass>()
  private readonly rng: Rng
  private readonly events: SimEvent[]
  /** Retry load scheduled for future ticks, keyed by absolute tick index. */
  private readonly futureLoad = new Map<number, FutureLoad[]>()
  private readonly breakers = new Map<string, BreakerState>()
  /** classId -> traffic multiplier for the current tick. */
  private trafficMults = new Map<string, number>()
  /** edgeId -> offered RPS this tick (for metrics + retry math). */
  private edgeRates = new Map<string, number>()
  private edgeRetryRates = new Map<string, number>()
  /** classId -> RPS failed fast by open circuit breakers this tick. */
  private breakerFailed = new Map<string, number>()
  /** Per-tick memo for subtree latency composition: `${nodeId} ${classId}`. */
  private subtreeMemo = new Map<string, Dist>()
  /** Edges severed by an active networkPartition event this tick. */
  private partitionedEdges = new Set<string>()
  /** edgeId -> RPS that hit the partition this tick (feeds breaker errFrac). */
  private partitionBlocked = new Map<string, number>()
  /** Inter-region network latency paid on cross-region edges (edgeId -> dist). */
  private readonly edgeNetDist = new Map<string, Dist>()

  constructor(design: DesignGraph, problem: ProblemSpec, seed?: number) {
    const { compiled, issues } = compileGraph(design)
    if (!compiled) throw new GraphValidationError(issues.filter((i) => i.severity === 'error'))
    this.compiled = compiled
    this.problem = problem
    this.rng = mulberry32(seed ?? problem.seed ?? 1)
    this.events = [...(problem.events ?? [])].sort((a, b) => a.atS - b.atS)
    this.totalTicks = Math.ceil(problem.durationS / DT_S)
    for (const cls of problem.requestClasses) this.classes.set(cls.id, cls)

    this.metrics = new MetricsStore(this.totalTicks)
    for (const n of compiled.nodes) {
      const behavior = behaviorFor(n.kind)
      this.nodeBehaviors.set(n.id, behavior)
      const params = n.params as { instances?: number; consumers?: number; consumersPerSub?: number; workers?: number }
      const rt: NodeRuntime = {
        node: n,
        instances: params.instances ?? params.consumers ?? params.consumersPerSub ?? params.workers ?? 1,
        aliveFraction: 1,
        latencyMult: 1,
        poisonFrac: 0,
        grayErrFrac: 0,
        backlog: 0,
        state: {},
        inRates: new Map(),
        served: new Map(),
        dropped: new Map(),
        localDist: ZERO_DIST,
        localDistByClass: null,
        util: 0,
        costRateUsdPerS: 0,
      }
      behavior.init?.(rt)
      // Stores start out already holding the problem's corpus (naively: the
      // full amount each — the initial data isn't partitioned across stores).
      if (n.kind === 'sql' || n.kind === 'nosql') {
        const initGB = problem.initialDataGB ?? 0
        rt.state['dataGB'] = initGB
        rt.state['hotDataGB'] = initGB * ((n.params as { hotDataFraction?: number }).hotDataFraction ?? 0.2)
      }
      this.runtimes.set(n.id, rt)
      for (const m of ['in', 'served', 'dropped', 'util', 'backlog', 'p50ms', 'p99ms', 'instances', 'costMo', 'gray'])
        this.metrics.register(`n.${n.id}.${m}`)
      for (const extra of behavior.extraSeries ?? []) this.metrics.register(`n.${n.id}.${extra}`)
    }
    for (const e of compiled.edges) {
      for (const m of ['rps', 'retries', 'timeouts', 'breaker', 'partition']) this.metrics.register(`e.${e.id}.${m}`)
      // Pubsub out-edges are subscriptions with their own consumer lag.
      if (compiled.nodeById.get(e.from)?.kind === 'pubsub') this.metrics.register(`e.${e.id}.lagS`)
      if (e.breaker) this.breakers.set(e.id, { phase: 'closed', openedAtS: 0, errFrac: 0 })
    }
    for (const c of problem.requestClasses)
      for (const m of ['offered', 'failed', 'success', 'p50ms', 'p90ms', 'p99ms', 'p999ms'])
        this.metrics.register(`c.${c.id}.${m}`)
    this.metrics.register('total.costMo')

    // Schedulers must emit a class the problem actually defines.
    for (const n of compiled.nodes) {
      if (n.kind !== 'scheduler') continue
      const classId = (n.params as { classId: string }).classId
      if (classId && !this.classes.has(classId)) {
        throw new GraphValidationError([
          { severity: 'error', message: `scheduler "${n.label}" emits unknown request class "${classId}"`, nodeId: n.id },
        ])
      }
    }

    // Cross-region edges pay the mean of the two regions' RTTs (network time,
    // added to the downstream subtree so timeouts/retries see it too).
    const regionRtt = new Map((design.regions ?? []).map((r) => [r.id, r.rttMs]))
    for (const e of compiled.edges) {
      const from = compiled.nodeById.get(e.from)
      const to = compiled.nodeById.get(e.to)
      if (!from?.region || !to?.region || from.region === to.region) continue
      const rttMs = ((regionRtt.get(from.region) ?? 60) + (regionRtt.get(to.region) ?? 60)) / 2
      const meanS = rttMs / 1000
      this.edgeNetDist.set(e.id, { mean: meanS, variance: (0.1 * meanS) ** 2 })
    }

    // Multiple sources emitting the same class split its arrival rate by
    // their relative trafficShare (one source per region, weighted by users).
    for (const cls of problem.requestClasses) {
      const emitters = compiled.nodes.filter((n) => {
        if (n.kind !== 'source') return false
        const p = n.params as SourceParams
        return p.classIds.length === 0 || p.classIds.includes(cls.id)
      })
      let total = 0
      for (const s of emitters) total += Math.max((s.params as SourceParams).trafficShare ?? 1, 0)
      for (const s of emitters) {
        const share = Math.max((s.params as SourceParams).trafficShare ?? 1, 0)
        this.runtimes.get(s.id)!.state[`share:${cls.id}`] = total > 0 ? share / total : 0
      }
    }
  }

  get simTimeS(): number {
    return this.tickIndex * DT_S
  }

  get done(): boolean {
    return this.tickIndex >= this.totalTicks
  }

  runtime(nodeId: string): NodeRuntime {
    const rt = this.runtimes.get(nodeId)
    if (!rt) throw new Error(`unknown node "${nodeId}"`)
    return rt
  }

  get graphNodes(): readonly DesignNode[] {
    return this.compiled.nodes
  }

  get graphEdges(): readonly DesignEdge[] {
    return this.compiled.edges
  }

  inEdgesOf(nodeId: string): readonly DesignEdge[] {
    return this.compiled.inEdges.get(nodeId) ?? []
  }

  /** Cross-region network penalty (ms) an edge pays per traversal; 0 when colocated. */
  crossRegionPenaltyMs(edgeId: string): number {
    return (this.edgeNetDist.get(edgeId)?.mean ?? 0) * 1000
  }

  /** Inject an ad-hoc event (user chaos) at the current sim time. */
  injectEvent(ev: SimEvent): void {
    this.events.push(ev)
  }

  run(ticks?: number): void {
    const end = ticks === undefined ? this.totalTicks : Math.min(this.tickIndex + ticks, this.totalTicks)
    while (this.tickIndex < end) this.tick()
  }

  tick(): void {
    if (this.done) return
    const t = this.simTimeS
    const tick = this.tickIndex

    this.applyEvents(t)
    this.applyAutoscaling(t) // reads last tick's util before scratch reset

    // Reset per-tick scratch.
    for (const rt of this.runtimes.values()) {
      rt.inRates.clear()
      rt.served.clear()
      rt.dropped.clear()
      rt.localDist = ZERO_DIST
      rt.localDistByClass = null
      rt.util = 0
      rt.costRateUsdPerS = 0
    }
    this.edgeRates.clear()
    this.edgeRetryRates.clear()
    this.breakerFailed.clear()
    this.subtreeMemo.clear()
    this.partitionBlocked.clear()

    // Inject retry load scheduled by earlier ticks.
    const injected = this.futureLoad.get(tick)
    if (injected) {
      for (const f of injected) {
        const rt = this.runtimes.get(f.nodeId)
        if (!rt) continue
        rt.inRates.set(f.classId, (rt.inRates.get(f.classId) ?? 0) + f.rps)
        this.edgeRates.set(f.edgeId, (this.edgeRates.get(f.edgeId) ?? 0) + f.rps)
        this.edgeRetryRates.set(f.edgeId, (this.edgeRetryRates.get(f.edgeId) ?? 0) + f.rps)
      }
      this.futureLoad.delete(tick)
    }

    // Propagate flow through the DAG.
    for (const nodeId of this.compiled.topoOrder) {
      const rt = this.runtimes.get(nodeId)!
      const behavior = this.nodeBehaviors.get(nodeId)!
      behavior.process({
        dtS: DT_S,
        tS: t,
        rng: this.rng,
        rt,
        classes: this.classes,
        outEdges: (classId) =>
          classId === undefined ? this.compiled.outEdges.get(nodeId) ?? [] : edgesForClass(this.compiled, nodeId, classId),
        emit: (edge, classId, rps) => this.emitOnEdge(edge, classId, rps),
        trafficMult: (classId) => this.trafficMults.get(classId) ?? 1,
        peerAlive: (nodeId2) => this.runtimes.get(nodeId2)?.aliveFraction ?? 0,
        peerDropFracPrev: (nodeId2) => this.runtimes.get(nodeId2)?.state['prevDropFrac'] ?? 0,
        peerState: (nodeId2, key) => this.runtimes.get(nodeId2)?.state[key] ?? 0,
      })
      // Gray failure: silently fail a fraction of what was just served —
      // response-path errors, so latency/backlog stay healthy-looking and
      // downstream demand was already emitted. In-edge retries and breakers
      // see it through the node's failure fraction like any other drop.
      if (rt.grayErrFrac > 0) {
        for (const [classId, s] of rt.served) {
          const failedRps = s * rt.grayErrFrac
          if (failedRps <= 0) continue
          rt.served.set(classId, s - failedRps)
          rt.dropped.set(classId, (rt.dropped.get(classId) ?? 0) + failedRps)
        }
      }
    }

    // Edge dynamics: retries scheduled into the future, breakers updated.
    this.resolveEdgeDynamics(tick, t)

    this.recordMetrics(tick)
    this.tickIndex++
  }

  /** Client-visible latency distribution for a class, from its sources. */
  endToEnd(classId: string): Dist {
    const dists: { d: Dist; w: number }[] = []
    for (const n of this.compiled.nodes) {
      if (n.kind !== 'source') continue
      const params = n.params as { classIds: string[] }
      if (params.classIds.length > 0 && !params.classIds.includes(classId)) continue
      const w = this.runtimes.get(n.id)?.state[`share:${classId}`] ?? 1
      if (w <= 0) continue
      dists.push({ d: this.subtree(n.id, classId), w })
    }
    if (dists.length === 0) return ZERO_DIST
    if (dists.length === 1) return dists[0]!.d
    let totalW = 0
    for (const { w } of dists) totalW += w
    let mean = 0
    let e2 = 0
    for (const { d, w } of dists) {
      mean += (d.mean * w) / totalW
      e2 += ((d.variance + d.mean * d.mean) * w) / totalW
    }
    return { mean, variance: Math.max(e2 - mean * mean, 0) }
  }

  /** Subtree latency dist for classId rooted at nodeId (per-tick memoized). */
  subtree(nodeId: string, classId: string): Dist {
    const key = `${nodeId} ${classId}`
    const memod = this.subtreeMemo.get(key)
    if (memod) return memod
    const rt = this.runtimes.get(nodeId)!
    const behavior = this.nodeBehaviors.get(nodeId)!
    const local = rt.localDistByClass?.get(classId) ?? rt.localDist
    const children = edgesForClass(this.compiled, nodeId, classId).map((edge) => ({
      edge,
      dist: this.subtreeViaEdge(edge, classId),
    }))
    const out = behavior.compose(rt, classId, local, children)
    this.subtreeMemo.set(key, out)
    return out
  }

  /** Downstream subtree dist as seen across an edge (adds cross-region network time). */
  private subtreeViaEdge(edge: DesignEdge, classId: string): Dist {
    const sub = this.subtree(edge.to, classId)
    const net = this.edgeNetDist.get(edge.id)
    if (!net) return sub
    return { mean: sub.mean + net.mean, variance: sub.variance + net.variance }
  }

  // -------------------------------------------------------------------------

  private emitOnEdge(edge: DesignEdge, classId: string, rps: number): void {
    // Conditional edges: only a fraction of requests traverse at all.
    rps *= Math.min(Math.max(edge.probability ?? 1, 0), 1)
    if (rps <= 0) return
    // Network partition severs the edge outright (checked before the breaker:
    // the physical network fails first, and the breaker learns from it).
    if (this.partitionedEdges.has(edge.id)) {
      this.breakerFailed.set(classId, (this.breakerFailed.get(classId) ?? 0) + rps)
      this.partitionBlocked.set(edge.id, (this.partitionBlocked.get(edge.id) ?? 0) + rps)
      return
    }
    // Circuit breaker gates the edge using last tick's phase.
    const breaker = this.breakers.get(edge.id)
    if (breaker && edge.breaker) {
      const passFrac = breaker.phase === 'open' ? 0 : breaker.phase === 'half' ? edge.breaker.probeRate : 1
      const blocked = rps * (1 - passFrac)
      if (blocked > 0) this.breakerFailed.set(classId, (this.breakerFailed.get(classId) ?? 0) + blocked)
      rps *= passFrac
      if (rps <= 0) return
    }
    const downstream = this.runtimes.get(edge.to)
    if (!downstream) return
    downstream.inRates.set(classId, (downstream.inRates.get(classId) ?? 0) + rps)
    this.edgeRates.set(edge.id, (this.edgeRates.get(edge.id) ?? 0) + rps)
  }

  private matchesTarget(rtNodeId: string, target: NodeTarget): boolean {
    const node = this.compiled.nodeById.get(rtNodeId)
    if (!node) return false
    if (target.region !== undefined && node.region !== target.region) return false
    if (target.nodeId !== undefined) return node.id === target.nodeId
    if (target.role !== undefined) return node.role === target.role
    if (target.kind !== undefined) return node.kind === target.kind
    // Region-only targets match everything in the region.
    return target.region !== undefined
  }

  private applyEvents(t: number): void {
    for (const rt of this.runtimes.values()) {
      rt.aliveFraction = 1
      rt.latencyMult = 1
      rt.poisonFrac = 0
      rt.grayErrFrac = 0
    }
    this.trafficMults.clear()
    this.partitionedEdges.clear()

    for (const ev of this.events) {
      if (ev.type === 'cacheFlush') {
        if (ev.atS > t - DT_S && ev.atS <= t) {
          for (const [id, rt] of this.runtimes) {
            if (this.matchesTarget(id, ev.target)) rt.state['flushedAtS'] = t
          }
        }
        continue
      }
      const active = t >= ev.atS && t < ev.atS + ev.durationS
      if (!active) continue
      switch (ev.type) {
        case 'killNode':
          for (const [id, rt] of this.runtimes) if (this.matchesTarget(id, ev.target)) rt.aliveFraction = 0
          break
        case 'killRegion':
          // The region's infrastructure dies; its users (sources) live on and fail over if routed.
          for (const rt of this.runtimes.values())
            if (rt.node.kind !== 'source' && rt.node.region === ev.region) rt.aliveFraction = 0
          break
        case 'killInstances':
          for (const [id, rt] of this.runtimes)
            if (this.matchesTarget(id, ev.target)) rt.aliveFraction = Math.max(1 - ev.fraction, 0)
          break
        case 'latencyMultiplier':
          for (const [id, rt] of this.runtimes)
            if (this.matchesTarget(id, ev.target)) rt.latencyMult *= ev.factor
          break
        case 'trafficMultiplier': {
          const ids = ev.classId ? [ev.classId] : [...this.classes.keys()]
          for (const id of ids) this.trafficMults.set(id, (this.trafficMults.get(id) ?? 1) * ev.factor)
          break
        }
        case 'poisonMessages':
          for (const [id, rt] of this.runtimes)
            if (this.matchesTarget(id, ev.target)) rt.poisonFrac = Math.min(rt.poisonFrac + ev.fraction, 1)
          break
        case 'networkPartition':
          for (const e of this.compiled.edges)
            if (this.edgeMatchesPartition(e, ev.edgeTarget)) this.partitionedEdges.add(e.id)
          break
        case 'grayFailure':
          for (const [id, rt] of this.runtimes)
            if (this.matchesTarget(id, ev.target)) rt.grayErrFrac = Math.min(rt.grayErrFrac + ev.errorFraction, 1)
          break
        case 'killZone':
          // Like killRegion: the zone's infrastructure dies, its users live on.
          for (const rt of this.runtimes.values())
            if (rt.node.kind !== 'source' && rt.node.zone === ev.zone) rt.aliveFraction = 0
          break
        case 'gradualDegradation': {
          const ramp = 1 + (ev.maxFactor - 1) * Math.min((t - ev.atS) / Math.max(ev.rampS, DT_S), 1)
          for (const [id, rt] of this.runtimes) if (this.matchesTarget(id, ev.target)) rt.latencyMult *= ramp
          break
        }
      }
    }
  }

  /** True if an edge is severed by the given (directional) partition target. */
  edgeMatchesPartition(edge: DesignEdge, target: EdgeTarget): boolean {
    if (!target.fromNodeId && !target.toNodeId && !target.fromRegion && !target.toRegion) return false
    if (target.fromNodeId !== undefined && edge.from !== target.fromNodeId) return false
    if (target.toNodeId !== undefined && edge.to !== target.toNodeId) return false
    if (target.fromRegion !== undefined && this.compiled.nodeById.get(edge.from)?.region !== target.fromRegion) return false
    if (target.toRegion !== undefined && this.compiled.nodeById.get(edge.to)?.region !== target.toRegion) return false
    return true
  }

  /** Duration-bearing events active at a sim time (for scorecard attribution). */
  eventsActiveAt(tS: number): SimEvent[] {
    return this.events.filter((ev) => ev.type !== 'cacheFlush' && tS >= ev.atS && tS < ev.atS + ev.durationS)
  }


  /**
   * React to LAST tick's utilization with the policy's configured lags —
   * the delay between load rising and capacity arriving is exactly what makes
   * spike problems interesting.
   */
  private applyAutoscaling(t: number): void {
    for (const rt of this.runtimes.values()) {
      const policy = (rt.node.params as { autoscale?: AutoscalePolicy }).autoscale
      if (!policy) continue
      const util = rt.state['prevUtil'] ?? 0
      const above = util > policy.targetUtil
      const below = util < policy.targetUtil * 0.6
      if (above) {
        if ((rt.state['aboveSinceS'] ?? -1) < 0) rt.state['aboveSinceS'] = t
        rt.state['belowSinceS'] = -1
        const since = rt.state['aboveSinceS'] ?? t
        const lastScale = rt.state['lastScaleS'] ?? -Infinity
        if (t - since >= policy.scaleUpDelayS && t - lastScale >= policy.scaleUpDelayS) {
          const desired = Math.ceil((rt.instances * util) / Math.max(policy.targetUtil, 0.05))
          rt.instances = Math.min(Math.max(desired, rt.instances + 1), policy.max)
          rt.state['lastScaleS'] = t
        }
      } else if (below) {
        if ((rt.state['belowSinceS'] ?? -1) < 0) rt.state['belowSinceS'] = t
        rt.state['aboveSinceS'] = -1
        const since = rt.state['belowSinceS'] ?? t
        const lastScale = rt.state['lastScaleS'] ?? -Infinity
        if (t - since >= policy.scaleDownDelayS && t - lastScale >= policy.scaleDownDelayS) {
          rt.instances = Math.max(rt.instances - 1, policy.min)
          rt.state['lastScaleS'] = t
        }
      } else {
        rt.state['aboveSinceS'] = -1
        rt.state['belowSinceS'] = -1
      }
      rt.instances = Math.min(Math.max(rt.instances, policy.min), policy.max)
    }
  }

  /**
   * Retries as temporal feedback: the fraction of an edge's traffic whose
   * downstream subtree latency exceeds the timeout (plus the fraction
   * terminally dropped downstream) is re-offered on the same edge after the
   * retry backoff — never a structural cycle. The same failure estimate
   * drives the circuit breaker state machine.
   */
  private resolveEdgeDynamics(tick: number, t: number): void {
    // Duplicate side effects accumulate below from queue/pubsub redeliveries.
    for (const rt of this.runtimes.values()) {
      if (rt.node.kind === 'queue' || rt.node.kind === 'pubsub') rt.state['metric:duplicatesRps'] = 0
    }
    for (const edge of this.compiled.edges) {
      const rate = this.edgeRates.get(edge.id) ?? 0
      const downstream = this.runtimes.get(edge.to)
      if (!downstream) continue

      // Aggregate failure fraction seen by this edge.
      let pFailAgg = 0
      const perClass: { classId: string; share: number; pFail: number; pTimeout: number }[] = []
      const totalInDown = totalIn(downstream)
      if (rate > 0 && totalInDown > 0) {
        for (const [classId, inRate] of downstream.inRates) {
          const share = rate * (inRate / totalInDown)
          if (share <= 0) continue
          let pTimeout = 0
          if (edge.timeoutMs) {
            const sub = this.subtreeViaEdge(edge, classId)
            pTimeout = sub.mean > 0 ? 1 - cdf(sub, edge.timeoutMs / 1000) : 0
          }
          const pFail = Math.min(pTimeout + failFraction(downstream, classId), 1)
          perClass.push({ classId, share, pFail, pTimeout })
          pFailAgg += (share / rate) * pFail
        }
      }

      // Breaker state machine (uses the smoothed aggregate failure fraction).
      // Traffic that died on an active partition counts as pure failure.
      const breaker = this.breakers.get(edge.id)
      if (breaker && edge.breaker) {
        const partitioned = this.partitionBlocked.get(edge.id) ?? 0
        const attempted = rate + partitioned
        breaker.errFrac =
          attempted > 0 ? breaker.errFrac * 0.8 + ((pFailAgg * rate + partitioned) / attempted) * 0.2 : breaker.errFrac * 0.95
        switch (breaker.phase) {
          case 'closed':
            if (breaker.errFrac > edge.breaker.errorThreshold) {
              breaker.phase = 'open'
              breaker.openedAtS = t
            }
            break
          case 'open':
            if (t - breaker.openedAtS >= edge.breaker.openDurationS) breaker.phase = 'half'
            break
          case 'half':
            if (breaker.errFrac > edge.breaker.errorThreshold) {
              breaker.phase = 'open'
              breaker.openedAtS = t
            } else if (breaker.errFrac < edge.breaker.errorThreshold / 2) {
              breaker.phase = 'closed'
            }
            break
        }
      }

      // Retry scheduling.
      if (!edge.timeoutMs || !edge.retry) continue
      const maxRetries = edge.retry.maxAttempts - 1
      if (maxRetries <= 0) continue
      const fromRt = this.runtimes.get(edge.from)
      const fromKind = fromRt?.node.kind
      const dedups =
        (fromKind === 'queue' || fromKind === 'pubsub') &&
        (fromRt!.node.params as { idempotency?: string }).idempotency === 'keys'
      for (const { classId, share, pFail, pTimeout } of perClass) {
        if (pFail <= 1e-6) continue
        this.metrics.add(this.metrics.register(`e.${edge.id}.timeouts`), tick, share * pFail)
        let retryRps = share * pFail
        let backoffMs = edge.retry.backoffMs
        let redelivered = 0
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
          const delayTicks = Math.max(Math.round(backoffMs / 1000 / DT_S), 1)
          const at = tick + delayTicks
          if (at < this.totalTicks && retryRps > 1e-9) {
            const list = this.futureLoad.get(at) ?? []
            list.push({ nodeId: edge.to, edgeId: edge.id, classId, rps: retryRps })
            this.futureLoad.set(at, list)
            redelivered += retryRps
          }
          retryRps *= pFail
          backoffMs *= edge.retry.multiplier ?? 2
        }
        // Redelivery off a queue/pubsub duplicates side effects: attempts that
        // TIMED OUT likely completed their work before being re-offered, while
        // dropped attempts never ran. Idempotency keys suppress the duplicates.
        if (fromRt && (fromKind === 'queue' || fromKind === 'pubsub') && !dedups && redelivered > 0) {
          const timeoutShare = pTimeout / pFail
          fromRt.state['metric:duplicatesRps'] = (fromRt.state['metric:duplicatesRps'] ?? 0) + redelivered * timeoutShare
        }
      }
    }
  }

  private recordMetrics(tick: number): void {
    const m = this.metrics
    let totalCostRate = 0
    for (const [id, rt] of this.runtimes) {
      let inSum = 0
      let servedSum = 0
      let droppedSum = 0
      for (const v of rt.inRates.values()) inSum += v
      for (const v of rt.served.values()) servedSum += v
      for (const v of rt.dropped.values()) droppedSum += v
      m.write(m.register(`n.${id}.in`), tick, inSum)
      m.write(m.register(`n.${id}.served`), tick, servedSum)
      m.write(m.register(`n.${id}.dropped`), tick, droppedSum)
      m.write(m.register(`n.${id}.util`), tick, rt.util)
      m.write(m.register(`n.${id}.backlog`), tick, rt.backlog)
      m.write(m.register(`n.${id}.p50ms`), tick, percentile(rt.localDist, 0.5) * 1000)
      m.write(m.register(`n.${id}.p99ms`), tick, percentile(rt.localDist, 0.99) * 1000)
      m.write(m.register(`n.${id}.instances`), tick, rt.instances * rt.aliveFraction)
      m.write(m.register(`n.${id}.costMo`), tick, rt.costRateUsdPerS * SECONDS_PER_MONTH)
      m.write(m.register(`n.${id}.gray`), tick, rt.grayErrFrac)
      totalCostRate += rt.costRateUsdPerS
      // Behavior-specific series + state carried to next tick.
      const behavior = this.nodeBehaviors.get(id)
      for (const extra of behavior?.extraSeries ?? []) {
        m.write(m.register(`n.${id}.${extra}`), tick, rt.state[`metric:${extra}`] ?? 0)
      }
      rt.state['prevUtil'] = rt.util
      rt.state['prevDropFrac'] = inSum > 0 ? droppedSum / inSum : 0
    }
    for (const e of this.compiled.edges) {
      m.write(m.register(`e.${e.id}.rps`), tick, this.edgeRates.get(e.id) ?? 0)
      m.write(m.register(`e.${e.id}.retries`), tick, this.edgeRetryRates.get(e.id) ?? 0)
      m.write(m.register(`e.${e.id}.partition`), tick, this.partitionedEdges.has(e.id) ? 1 : 0)
      if (this.compiled.nodeById.get(e.from)?.kind === 'pubsub') {
        m.write(m.register(`e.${e.id}.lagS`), tick, this.runtimes.get(e.from)?.state[`elag:${e.id}`] ?? 0)
      }
      const breaker = this.breakers.get(e.id)
      m.write(
        m.register(`e.${e.id}.breaker`),
        tick,
        breaker ? (breaker.phase === 'open' ? 1 : breaker.phase === 'half' ? 0.5 : 0) : 0,
      )
    }
    for (const cls of this.classes.values()) {
      let offered = 0
      let failed = this.breakerFailed.get(cls.id) ?? 0
      for (const [id, rt] of this.runtimes) {
        // Schedulers inject internal traffic; it competes and is measured.
        const kind = this.compiled.nodeById.get(id)?.kind
        if (kind === 'source' || kind === 'scheduler') offered += rt.inRates.get(cls.id) ?? 0
        failed += rt.dropped.get(cls.id) ?? 0
      }
      const e2e = this.endToEnd(cls.id)
      m.write(m.register(`c.${cls.id}.offered`), tick, offered)
      m.write(m.register(`c.${cls.id}.failed`), tick, failed)
      m.write(m.register(`c.${cls.id}.success`), tick, offered > 0 ? Math.max(1 - failed / offered, 0) : 1)
      m.write(m.register(`c.${cls.id}.p50ms`), tick, percentile(e2e, 0.5) * 1000)
      m.write(m.register(`c.${cls.id}.p90ms`), tick, percentile(e2e, 0.9) * 1000)
      m.write(m.register(`c.${cls.id}.p99ms`), tick, percentile(e2e, 0.99) * 1000)
      m.write(m.register(`c.${cls.id}.p999ms`), tick, percentile(e2e, 0.999) * 1000)
    }
    m.write(m.register('total.costMo'), tick, totalCostRate * SECONDS_PER_MONTH)
  }
}

function totalIn(rt: NodeRuntime): number {
  let t = 0
  for (const v of rt.inRates.values()) t += v
  return t
}

function failFraction(rt: NodeRuntime, classId: string): number {
  const inRate = rt.inRates.get(classId) ?? 0
  if (inRate <= 0) return 0
  return Math.min((rt.dropped.get(classId) ?? 0) / inRate, 1)
}
