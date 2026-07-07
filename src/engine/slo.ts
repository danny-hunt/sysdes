import type { SimEngine } from './engine'
import { DT_S, type DesignEdge, type Slo } from './types'

export interface SloResult {
  slo: Slo
  pass: boolean
  /** Human-readable statement of the SLO. */
  label: string
  /** Measured value in the SLO's own units. */
  measured: number
  target: number
  /** Metric series to chart alongside this result. */
  seriesName: string
  /** Ticks of the worst breach window, or null if it never breached. */
  breach: { fromTick: number; toTick: number } | null
  attribution: string | null
  /** Node the breach is attributed to (for "show me" navigation). */
  culpritNodeId?: string
}

export interface Scorecard {
  pass: boolean
  grade: 'A' | 'B' | 'C' | 'D' | 'F'
  results: SloResult[]
  totalCostMo: number
}

const ROLLING_WINDOW_S = 60

/** Evaluate all problem SLOs against the metrics recorded so far. */
export function evaluateScorecard(engine: SimEngine, uptoTick?: number): Scorecard {
  const end = Math.min(uptoTick ?? engine.tickIndex, engine.tickIndex)
  const results = engine.problem.slos.map((slo) => evaluateSlo(engine, slo, end))
  const passed = results.filter((r) => r.pass).length
  const frac = results.length > 0 ? passed / results.length : 1
  const grade = frac === 1 ? 'A' : frac >= 0.8 ? 'B' : frac >= 0.6 ? 'C' : frac >= 0.4 ? 'D' : 'F'
  const costSeries = engine.metrics.get('total.costMo')
  let totalCostMo = 0
  for (let i = 0; i < end; i++) totalCostMo = Math.max(totalCostMo, costSeries?.[i] ?? 0)
  return { pass: frac === 1, grade, results, totalCostMo }
}

function evaluateSlo(engine: SimEngine, slo: Slo, end: number): SloResult {
  switch (slo.kind) {
    case 'latency':
      return evaluateLatency(engine, slo, end)
    case 'availability':
      return evaluateAvailability(engine, slo, end)
    case 'queueLag':
      return evaluateQueueLag(engine, slo, end)
    case 'cost':
      return evaluateCost(engine, slo, end)
    case 'staleness':
      return evaluateStaleness(engine, slo, end)
    case 'durability':
      return evaluateDurability(engine, slo)
    case 'correctness':
      return evaluateCorrectness(engine, slo, end)
  }
}

function pctSeries(pct: number): string {
  return pct === 50 ? 'p50ms' : pct === 90 ? 'p90ms' : pct === 99 ? 'p99ms' : 'p999ms'
}

function evaluateLatency(engine: SimEngine, slo: Extract<Slo, { kind: 'latency' }>, end: number): SloResult {
  const seriesName = `c.${slo.classId}.${pctSeries(slo.pct)}`
  const series = engine.metrics.get(seriesName)
  const offered = engine.metrics.get(`c.${slo.classId}.offered`)
  const label = `p${slo.pct} ${slo.classId} latency < ${slo.maxMs} ms (${slo.window})`
  if (!series || end === 0) {
    return { slo, pass: true, label, measured: 0, target: slo.maxMs, seriesName, breach: null, attribution: null }
  }

  let measured: number
  if (slo.window === 'overall') {
    // Traffic-weighted average of the per-tick percentile.
    let sum = 0
    let w = 0
    for (let i = 0; i < end; i++) {
      const weight = offered?.[i] ?? 1
      sum += (series[i] ?? 0) * weight
      w += weight
    }
    measured = w > 0 ? sum / w : 0
  } else {
    // Worst rolling-window mean.
    const win = Math.max(Math.round(ROLLING_WINDOW_S / DT_S), 1)
    measured = worstRollingMean(series, end, win)
  }

  const breach = findBreach(series, end, (v) => v > slo.maxMs)
  const pass = measured <= slo.maxMs
  const attr = pass || !breach ? null : attributeLatency(engine, slo.classId, breach)
  return {
    slo,
    pass,
    label,
    measured,
    target: slo.maxMs,
    seriesName,
    breach,
    attribution: attr?.text ?? null,
    ...(attr?.culpritId ? { culpritNodeId: attr.culpritId } : {}),
  }
}

function evaluateAvailability(engine: SimEngine, slo: Extract<Slo, { kind: 'availability' }>, end: number): SloResult {
  const classIds = slo.classId ? [slo.classId] : engine.problem.requestClasses.map((c) => c.id)
  const window = slo.window ?? 'overall'
  let measured: number
  if (window === 'rolling60s') {
    // Worst 60s window of aggregate failed/offered.
    const offArr = new Float64Array(end)
    const failArr = new Float64Array(end)
    for (const id of classIds) {
      const off = engine.metrics.get(`c.${id}.offered`)
      const fail = engine.metrics.get(`c.${id}.failed`)
      for (let i = 0; i < end; i++) {
        offArr[i] = (offArr[i] ?? 0) + (off?.[i] ?? 0)
        failArr[i] = (failArr[i] ?? 0) + (fail?.[i] ?? 0)
      }
    }
    const win = Math.min(Math.max(Math.round(ROLLING_WINDOW_S / DT_S), 1), Math.max(end, 1))
    let offSum = 0
    let failSum = 0
    let worstFrac = 0
    for (let i = 0; i < end; i++) {
      offSum += offArr[i] ?? 0
      failSum += failArr[i] ?? 0
      if (i >= win) {
        offSum -= offArr[i - win] ?? 0
        failSum -= failArr[i - win] ?? 0
      }
      if (i >= win - 1 && offSum > 0) worstFrac = Math.max(worstFrac, failSum / offSum)
    }
    measured = (1 - worstFrac) * 100
  } else {
    let offered = 0
    let failed = 0
    for (const id of classIds) {
      const off = engine.metrics.get(`c.${id}.offered`)
      const fail = engine.metrics.get(`c.${id}.failed`)
      for (let i = 0; i < end; i++) {
        offered += off?.[i] ?? 0
        failed += fail?.[i] ?? 0
      }
    }
    measured = offered > 0 ? (1 - failed / offered) * 100 : 100
  }
  const seriesName = `c.${classIds[0]}.success`
  const series = engine.metrics.get(seriesName)
  const breach = series ? findBreach(series, end, (v) => v * 100 < slo.minPct) : null
  const pass = measured >= slo.minPct
  const label = `${slo.classId ?? 'all traffic'} availability >= ${slo.minPct}%${window === 'rolling60s' ? ' (rolling60s)' : ''}`
  const attr = pass || !breach ? null : attributeAvailability(engine, classIds, breach)
  return {
    slo,
    pass,
    label,
    measured,
    target: slo.minPct,
    seriesName,
    breach,
    attribution: attr?.text ?? null,
    ...(attr?.culpritId ? { culpritNodeId: attr.culpritId } : {}),
  }
}

function evaluateQueueLag(engine: SimEngine, slo: Extract<Slo, { kind: 'queueLag' }>, end: number): SloResult {
  const label = `queue "${slo.role}" lag <= ${slo.maxS}s`
  // Pubsub topics expose their WORST subscription's lag on the same series.
  const queues = engine.graphNodes.filter(
    (n) => (n.kind === 'queue' || n.kind === 'pubsub') && (n.role === slo.role || slo.role === 'any'),
  )
  let measured = 0
  let seriesName = 'total.costMo'
  let worstBreach: { fromTick: number; toTick: number } | null = null
  if (queues.length === 0) {
    // No queue with this role: the design can't satisfy an async-pipeline SLO.
    return { slo, pass: false, label, measured: Infinity, target: slo.maxS, seriesName, breach: null, attribution: `no queue node with role "${slo.role}" exists in the design` }
  }
  for (const q of queues) {
    const name = `n.${q.id}.lagS`
    const series = engine.metrics.get(name)
    if (!series) continue
    for (let i = 0; i < end; i++) {
      if ((series[i] ?? 0) > measured) {
        measured = series[i] ?? 0
        seriesName = name
      }
    }
    const b = findBreach(series, end, (v) => v > slo.maxS)
    if (b && !worstBreach) {
      worstBreach = b
      seriesName = name
    }
  }
  const pass = measured <= slo.maxS
  return {
    slo,
    pass,
    label,
    measured,
    target: slo.maxS,
    seriesName,
    breach: worstBreach,
    attribution: pass
      ? null
      : `queue lag peaked at ${fmt(measured)}s: consumers drained slower than producers filled${worstBreach ? ` from t=${Math.round(worstBreach.fromTick * DT_S)}s` : ''} — add consumers or autoscale the consumer group`,
  }
}

function evaluateCost(engine: SimEngine, slo: Extract<Slo, { kind: 'cost' }>, end: number): SloResult {
  const series = engine.metrics.get('total.costMo')
  let measured = 0
  for (let i = 0; i < end; i++) measured = Math.max(measured, series?.[i] ?? 0)
  const pass = measured <= slo.maxUsdMo
  // Name the most expensive node in the attribution.
  let culprit = ''
  if (!pass) {
    let worst = 0
    for (const n of engine.graphNodes) {
      const cost = engine.metrics.at(`n.${n.id}.costMo`, Math.max(end - 1, 0))
      if (cost > worst) {
        worst = cost
        culprit = n.label
      }
    }
  }
  return {
    slo,
    pass,
    label: `monthly cost <= $${slo.maxUsdMo}`,
    measured,
    target: slo.maxUsdMo,
    seriesName: 'total.costMo',
    breach: null,
    attribution: pass ? null : `projected $${fmt(measured)}/mo exceeds the $${slo.maxUsdMo}/mo budget; biggest line item is "${culprit}"`,
  }
}

function evaluateStaleness(engine: SimEngine, slo: Extract<Slo, { kind: 'staleness' }>, end: number): SloResult {
  const label = `${slo.classId ?? 'read'} staleness <= ${slo.maxS}s${slo.role ? ` (role "${slo.role}")` : ''}`
  let nodes = engine.graphNodes.filter((n) => n.kind === 'sql' || n.kind === 'nosql')
  if (slo.role) nodes = nodes.filter((n) => n.role === slo.role)
  if (slo.classId) {
    const reach = reachableForClass(engine, slo.classId)
    nodes = nodes.filter((n) => reach.has(n.id))
  }
  if (slo.role && nodes.length === 0) {
    return { slo, pass: false, label, measured: Infinity, target: slo.maxS, seriesName: 'total.costMo', breach: null, attribution: `no datastore with role "${slo.role}" exists in the design` }
  }
  // No replicated store on the path: reads are trivially fresh.
  let measured = 0
  let seriesName = 'total.costMo'
  let culpritId = ''
  let worstBreach: { fromTick: number; toTick: number } | null = null
  for (const n of nodes) {
    const name = `n.${n.id}.stalenessS`
    const series = engine.metrics.get(name)
    if (!series) continue
    for (let i = 0; i < end; i++) {
      if ((series[i] ?? 0) > measured) {
        measured = series[i] ?? 0
        seriesName = name
        culpritId = n.id
      }
    }
    if (!worstBreach) {
      const b = findBreach(series, end, (v) => v > slo.maxS)
      if (b) {
        worstBreach = b
        seriesName = name
        culpritId = n.id
      }
    }
  }
  const pass = measured <= slo.maxS
  let attribution: string | null = null
  if (!pass && culpritId) {
    const culprit = engine.graphNodes.find((n) => n.id === culpritId)!
    if (culprit.kind === 'sql') {
      const at = worstBreach ? Math.min(Math.floor((worstBreach.fromTick + worstBreach.toTick) / 2), end - 1) : end - 1
      const writeUtil = engine.metrics.at(`n.${culpritId}.writeUtil`, at)
      attribution = `"${culprit.label}" replica lag reached ${fmt(measured)}s (write utilization ${Math.round(writeUtil * 100)}%) — reads on replicas trail the primary; route reads to the primary or add write capacity`
    } else {
      attribution = `"${culprit.label}" serves eventual reads (R+W <= replication factor) with a ${fmt(measured)}s inconsistency window — raise the read/write quorums for strong reads`
    }
  }
  return {
    slo,
    pass,
    label,
    measured,
    target: slo.maxS,
    seriesName,
    breach: worstBreach,
    attribution,
    ...(culpritId && !pass ? { culpritNodeId: culpritId } : {}),
  }
}

/** Structural check: every stateful node on the write path holds enough copies. */
function evaluateDurability(engine: SimEngine, slo: Extract<Slo, { kind: 'durability' }>): SloResult {
  const label = `data durability >= ${slo.minCopies} ${slo.minCopies === 1 ? 'copy' : 'copies'}${slo.classId ? ` (${slo.classId})` : ''}`
  let classIds: string[]
  if (slo.classId) classIds = [slo.classId]
  else {
    const writes = engine.problem.requestClasses.filter((c) => c.kind === 'write').map((c) => c.id)
    classIds = writes.length > 0 ? writes : engine.problem.requestClasses.map((c) => c.id)
  }
  const reach = new Set<string>()
  for (const id of classIds) for (const n of reachableForClass(engine, id)) reach.add(n)

  let measured = Infinity
  let culpritId = ''
  let culpritCopies = 0
  for (const n of engine.graphNodes) {
    if (!reach.has(n.id)) continue
    const copies = durableCopies(n)
    if (copies === null) continue
    if (copies < measured) {
      measured = copies
      culpritId = n.id
      culpritCopies = copies
    }
  }
  if (!Number.isFinite(measured)) {
    return { slo, pass: false, label, measured: 0, target: slo.minCopies, seriesName: 'total.costMo', breach: null, attribution: `no stateful component stores ${classIds.join('/')} traffic — writes are never persisted` }
  }
  const pass = measured >= slo.minCopies
  const culprit = engine.graphNodes.find((n) => n.id === culpritId)
  return {
    slo,
    pass,
    label,
    measured,
    target: slo.minCopies,
    seriesName: 'total.costMo',
    breach: null,
    attribution: pass || !culprit
      ? null
      : `"${culprit.label}" holds only ${culpritCopies} ${culpritCopies === 1 ? 'copy' : 'copies'} of the data — ${
          culprit.kind === 'sql' ? 'add read replicas' : culprit.kind === 'nosql' ? 'raise the replication factor' : culprit.kind === 'queue' ? 'enable queue persistence' : 'replicate it'
        } to reach ${slo.minCopies}`,
    ...(culpritId && !pass ? { culpritNodeId: culpritId } : {}),
  }
}

/**
 * Duplicate side effects (redeliveries of already-completed work off a
 * queue/pubsub) as a percentage of the messages that node handled, worst node
 * over the whole run.
 */
function evaluateCorrectness(engine: SimEngine, slo: Extract<Slo, { kind: 'correctness' }>, end: number): SloResult {
  const label = `duplicate side effects <= ${slo.maxDuplicatePct}%${slo.role ? ` (role "${slo.role}")` : ''}`
  const nodes = engine.graphNodes.filter(
    (n) => (n.kind === 'queue' || n.kind === 'pubsub') && (!slo.role || n.role === slo.role || slo.role === 'any'),
  )
  if (slo.role && nodes.length === 0) {
    return { slo, pass: false, label, measured: Infinity, target: slo.maxDuplicatePct, seriesName: 'total.costMo', breach: null, attribution: `no queue node with role "${slo.role}" exists in the design` }
  }
  let measured = 0
  let seriesName = 'total.costMo'
  let culpritId = ''
  for (const n of nodes) {
    const dup = engine.metrics.get(`n.${n.id}.duplicatesRps`)
    const served = engine.metrics.get(`n.${n.id}.served`)
    if (!dup || !served) continue
    let dupSum = 0
    let servedSum = 0
    for (let i = 0; i < end; i++) {
      dupSum += dup[i] ?? 0
      servedSum += served[i] ?? 0
    }
    const pct = servedSum > 0 ? (dupSum / servedSum) * 100 : 0
    if (pct > measured) {
      measured = pct
      seriesName = `n.${n.id}.duplicatesRps`
      culpritId = n.id
    }
  }
  const pass = measured <= slo.maxDuplicatePct
  let attribution: string | null = null
  let breach: { fromTick: number; toTick: number } | null = null
  if (!pass && culpritId) {
    const culprit = engine.graphNodes.find((n) => n.id === culpritId)!
    const series = engine.metrics.get(seriesName)
    if (series) breach = findBreach(series, end, (v) => v > 0.01)
    const idem = (culprit.params as { idempotency?: string }).idempotency === 'keys'
    attribution = `"${culprit.label}" delivered ${fmt(measured)}% duplicate side effects — consumers time out under load and redeliver work that already completed; ${idem ? 'raise the consumer timeout' : 'enable idempotency keys or raise the consumer timeout'}`
  }
  return {
    slo,
    pass,
    label,
    measured,
    target: slo.maxDuplicatePct,
    seriesName,
    breach,
    attribution,
    ...(culpritId && !pass ? { culpritNodeId: culpritId } : {}),
  }
}

/** Copies of data a node durably holds, or null if it is stateless. */
function durableCopies(n: SimEngine['graphNodes'][number]): number | null {
  switch (n.kind) {
    case 'sql':
      return 1 + (n.params as { replicas: number }).replicas
    case 'nosql':
      return (n.params as { replicationFactor: number }).replicationFactor
    case 'objectstore':
      return 11 // durable by contract (11 nines style)
    case 'queue':
    case 'pubsub':
      return (n.params as { persistent?: boolean }).persistent === false ? 1 : 3
    default:
      return null
  }
}

/** Node ids reachable by a class from its emitting sources. */
function reachableForClass(engine: SimEngine, classId: string): Set<string> {
  const out = new Map<string, string[]>()
  for (const e of engine.graphEdges) {
    if (e.classIds.length > 0 && !e.classIds.includes(classId)) continue
    const list = out.get(e.from) ?? []
    list.push(e.to)
    out.set(e.from, list)
  }
  const seen = new Set<string>()
  const stack: string[] = []
  for (const n of engine.graphNodes) {
    if (n.kind === 'source') {
      const p = n.params as { classIds: string[] }
      if (p.classIds.length === 0 || p.classIds.includes(classId)) stack.push(n.id)
    } else if (n.kind === 'scheduler') {
      const emits = (n.params as { classId: string }).classId || engine.problem.requestClasses[0]?.id
      if (emits === classId) stack.push(n.id)
    }
  }
  while (stack.length > 0) {
    const id = stack.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    for (const next of out.get(id) ?? []) stack.push(next)
  }
  return seen
}

// ---------------------------------------------------------------------------
// Attribution
// ---------------------------------------------------------------------------

/**
 * Name the hop whose latency inflated the most during the breach window, then
 * explain WHY from that node's own metrics, chaining one causal hop upstream
 * (cache gone cold, retry amplification, kill event).
 */
function attributeLatency(
  engine: SimEngine,
  classId: string,
  breach: { fromTick: number; toTick: number },
): { text: string; culpritId?: string } {
  const at = Math.min(Math.floor((breach.fromTick + breach.toTick) / 2), engine.tickIndex - 1)
  const baseTick = Math.max(breach.fromTick - Math.round(30 / DT_S), 0)

  let culpritId = ''
  let culpritDelta = -Infinity
  for (const n of engine.graphNodes) {
    if (n.kind === 'source' || n.kind === 'scheduler') continue
    const p99 = engine.metrics.get(`n.${n.id}.p99ms`)
    if (!p99) continue
    const delta = (p99[at] ?? 0) - (p99[baseTick] ?? 0)
    if (delta > culpritDelta) {
      culpritDelta = delta
      culpritId = n.id
    }
  }
  const culprit = engine.graphNodes.find((n) => n.id === culpritId)
  if (!culprit) return { text: `latency breached at t=${Math.round(breach.fromTick * DT_S)}s` }

  const tS = Math.round(breach.fromTick * DT_S)
  const util = engine.metrics.at(`n.${culpritId}.util`, at)
  const backlog = engine.metrics.at(`n.${culpritId}.backlog`, at)
  const instances = engine.metrics.at(`n.${culpritId}.instances`, at)
  const instancesBase = engine.metrics.at(`n.${culpritId}.instances`, baseTick)

  let why: string
  if (instances < instancesBase) {
    why = `lost capacity (${fmt(instancesBase)} -> ${fmt(instances)} instances during a failure event)`
  } else if (util >= 1) {
    why = `saturated (utilization ${Math.round(util * 100)}% with ${fmt(instances)} instances${backlog > 1 ? `, backlog ${Math.round(backlog)} requests` : ''})`
  } else if (backlog > 1) {
    why = `working through a backlog of ${Math.round(backlog)} requests`
  } else if (util >= 0.85) {
    why = `running hot (utilization ${Math.round(util * 100)}%)`
  } else {
    // Nothing actually *changed* at any node — a structural cost is the story.
    // The usual case is a cross-region hop paying RTT on every request.
    if (culpritDelta < 5) {
      const reach = reachableForClass(engine, classId)
      let hop: { edge: DesignEdge; ms: number } | null = null
      for (const e of engine.graphEdges) {
        if (!reach.has(e.from) || !reach.has(e.to)) continue
        const ms = engine.crossRegionPenaltyMs(e.id)
        if (ms > 0 && (!hop || ms > hop.ms)) hop = { edge: e, ms }
      }
      if (hop) {
        const from = engine.graphNodes.find((n) => n.id === hop.edge.from)
        const to = engine.graphNodes.find((n) => n.id === hop.edge.to)
        return {
          text: `${classId} latency breached at t=${tS}s: cross-region hop "${from?.label ?? hop.edge.from}" -> "${to?.label ?? hop.edge.to}" adds ~${Math.round(hop.ms)}ms to every request — serve this class within one region`,
          culpritId: hop.edge.to,
        }
      }
    }
    why = `local latency inflated (p99 +${Math.round(culpritDelta)} ms vs baseline)`
  }

  // One causal hop upstream: retry amplification or a cache gone cold.
  let upstream = ''
  for (const e of engine.inEdgesOf(culpritId)) {
    const retries = engine.metrics.at(`e.${e.id}.retries`, at)
    const base = engine.metrics.at(`e.${e.id}.rps`, baseTick)
    if (retries > 0 && base > 0 && retries > base * 0.2) {
      upstream = `; retry amplification on ${e.from} -> ${e.to} added ${Math.round(retries)} rps`
      break
    }
  }
  if (!upstream) {
    for (const n of engine.graphNodes) {
      if (n.kind !== 'cache' && n.kind !== 'cdn') continue
      const hitBase = engine.metrics.at(`n.${n.id}.hitRatio`, baseTick)
      const hitNow = engine.metrics.at(`n.${n.id}.hitRatio`, at)
      if (hitBase > 0.1 && hitNow < hitBase * 0.6) {
        upstream = `; cache "${n.label}" hit ratio fell ${Math.round(hitBase * 100)}% -> ${Math.round(hitNow * 100)}%, multiplying downstream load`
        break
      }
    }
  }

  const inRate = engine.metrics.at(`n.${culpritId}.in`, at)
  const inBase = engine.metrics.at(`n.${culpritId}.in`, baseTick)
  if (!upstream && inBase > 0 && inRate > inBase * 1.5) {
    upstream = `; incoming load rose ${Math.round(inBase)} -> ${Math.round(inRate)} rps`
  }

  return {
    text: `${classId} latency breached at t=${tS}s: "${culprit.label}" ${why}${upstream}`,
    culpritId,
  }
}

function attributeAvailability(
  engine: SimEngine,
  classIds: string[],
  breach: { fromTick: number; toTick: number },
): { text: string; culpritId?: string } {
  const at = Math.min(Math.floor((breach.fromTick + breach.toTick) / 2), engine.tickIndex - 1)
  let culpritId = ''
  let worstDropped = 0
  for (const n of engine.graphNodes) {
    const dropped = engine.metrics.at(`n.${n.id}.dropped`, at)
    if (dropped > worstDropped) {
      worstDropped = dropped
      culpritId = n.id
    }
  }
  const tS = Math.round(breach.fromTick * DT_S)
  const culprit = engine.graphNodes.find((n) => n.id === culpritId)
  const activeEvents = engine.eventsActiveAt(at * DT_S)
  if (!culprit) {
    // Nothing dropped at a node: a partition or an open breaker failed fast.
    for (const ev of activeEvents) {
      if (ev.type !== 'networkPartition') continue
      const cut = engine.graphEdges.find((e) => engine.edgeMatchesPartition(e, ev.edgeTarget))
      if (cut) {
        return {
          text: `availability breached at t=${tS}s: network partition on edge ${cut.from} -> ${cut.to} severed the path`,
          culpritId: cut.to,
        }
      }
    }
    return { text: `availability breached at t=${tS}s: requests failed fast at an open circuit breaker` }
  }
  const util = engine.metrics.at(`n.${culpritId}.util`, at)
  const instances = engine.metrics.at(`n.${culpritId}.instances`, at)
  const grayFrac = engine.metrics.at(`n.${culpritId}.gray`, at)
  let why: string
  if (grayFrac > 0) why = `is failing ${Math.round(grayFrac * 100)}% of requests without any latency change — gray failure`
  else if (culprit.kind === 'gateway') why = `rate limiter rejected traffic over the configured limit (429s)`
  else if (culprit.kind === 'queue') why = `queue overflowed its max depth and shed messages`
  else if (instances <= 0) why = `was down (failure event)`
  else if (util >= 1) why = `saturated (utilization ${Math.round(util * 100)}%) and overflowed its queue`
  else why = `dropped requests`
  void classIds
  return {
    text: `availability breached at t=${tS}s: "${culprit.label}" ${why}, dropping ~${Math.round(worstDropped)} rps`,
    culpritId,
  }
}

// ---------------------------------------------------------------------------

/** Longest contiguous run of ticks where pred holds. */
function findBreach(series: Float32Array, end: number, pred: (v: number) => boolean): { fromTick: number; toTick: number } | null {
  let best: { fromTick: number; toTick: number } | null = null
  let start = -1
  for (let i = 0; i < end; i++) {
    const bad = pred(series[i] ?? 0)
    if (bad && start < 0) start = i
    if ((!bad || i === end - 1) && start >= 0) {
      const to = bad ? i : i - 1
      if (!best || to - start > best.toTick - best.fromTick) best = { fromTick: start, toTick: to }
      start = -1
    }
  }
  return best
}

function worstRollingMean(series: Float32Array, end: number, win: number): number {
  if (end === 0) return 0
  const w = Math.min(win, end)
  let sum = 0
  for (let i = 0; i < w; i++) sum += series[i] ?? 0
  let worst = sum / w
  for (let i = w; i < end; i++) {
    sum += (series[i] ?? 0) - (series[i - w] ?? 0)
    worst = Math.max(worst, sum / w)
  }
  return worst
}

function fmt(x: number): string {
  return x >= 100 ? String(Math.round(x)) : x.toFixed(1)
}
