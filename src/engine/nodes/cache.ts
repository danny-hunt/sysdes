import { mixDists, sumDists, ZERO_DIST } from '../dist'
import { USD_PER_GB_MEMORY_MO, type CacheParams } from '../types'
import type { NodeBehavior } from './behavior'
import { composeDefault } from './compose'
import { capacityStep, monthlyCostRate } from './service'

/**
 * Look-aside cache. Read hits are served locally; misses (and all writes)
 * flow downstream. Warmth decays to 0 on a cacheFlush event and recovers
 * exponentially over warmupS. Without request coalescing, a cold cache
 * multiplies downstream demand on hot keys — the thundering herd that melts
 * an underprovisioned database.
 */
export const cacheBehavior: NodeBehavior = {
  init(rt) {
    rt.state['warmth'] = 1
    rt.state['prevAlive'] = 1
  },
  extraSeries: ['hitRatio', 'warmth'],

  process(ctx) {
    const { rt, dtS } = ctx
    const p = rt.node.params as CacheParams

    // Flush event zeroes warmth; it recovers with time constant warmupS/3
    // (~95% warm after warmupS seconds).
    if ((rt.state['flushedAtS'] ?? -1) === ctx.tS) rt.state['warmth'] = 0

    // Instance loss remaps keyspace. Consistent hashing rewarms only the lost
    // share (losing 1 of 4 nodes costs ~25% of the warm keys); modulo hashing
    // remaps nearly every key — warmth x0.1 approximates "almost everything
    // misses". Instances returning carry no penalty: the cold share refills
    // via the normal warm-up curve.
    const prevAlive = rt.state['prevAlive'] ?? 1
    if (rt.aliveFraction < prevAlive - 1e-9) {
      const survivorShare = prevAlive > 0 ? rt.aliveFraction / prevAlive : 0
      const factor = (p.hashing ?? 'consistent') === 'modulo' ? 0.1 : survivorShare
      rt.state['warmth'] = (rt.state['warmth'] ?? 1) * factor
    }
    rt.state['prevAlive'] = rt.aliveFraction
    const warmth = rt.state['warmth'] ?? 1
    rt.state['warmth'] = Math.min(warmth + ((1 - warmth) * dtS) / (Math.max(p.warmupS, dtS) / 3), 1)

    // Target hit ratio: fixed (the param as-is) or derived from working-set
    // coverage — how much of the fronted store's hot data fits in memory.
    // hit = hitRatio x coverage^0.6: concave (Zipf-ish — the first GB of
    // cache buys far more hits than the last), with the param as ceiling.
    // The store's hotDataGB grows during the run, eroding coverage live.
    let targetHit = p.hitRatio
    if (p.hitRatioMode === 'derived') {
      const capacityGB = (p.memoryGB ?? 4) * rt.instances
      let hotGB = 0
      for (const e of ctx.outEdges()) hotGB = Math.max(hotGB, ctx.peerState(e.to, 'hotDataGB'))
      if (hotGB <= 0) hotGB = p.workingSetGB ?? 10
      const coverage = Math.min(1, capacityGB / Math.max(hotGB, 1e-9))
      targetHit = p.hitRatio * Math.pow(coverage, 0.6)
    }

    // The cache node itself is a saturable M/M/c over total ops.
    const served = capacityStep(ctx, {
      servers: rt.instances * p.concurrencyPerInstance * rt.aliveFraction,
      serviceS: (p.serviceTimeMs / 1000) * rt.latencyMult,
      queueLimit: p.queueLimit,
    })

    for (const [classId, servedRps] of served) {
      const cls = ctx.classes.get(classId)
      const cacheable = cls?.kind === 'read'
      // Keyspace loss from dead instances is already in the warmth dent above,
      // so hit does not scale by aliveFraction again (that would double-count).
      const hit = cacheable ? targetHit * warmth : 0
      rt.state[`hit:${classId}`] = hit
      let missOut = servedRps * (1 - hit)
      if (cacheable && !p.requestCoalescing) {
        // Cold-cache herd: concurrent misses for the same hot keys all go
        // downstream instead of one; severity scales with skew and coldness.
        missOut *= 1 + p.hotKeySkew * (1 - warmth) * 4
      }
      for (const edge of ctx.outEdges(classId)) {
        ctx.emit(edge, classId, missOut * edge.callsPerRequest)
      }
    }
    rt.state['metric:hitRatio'] = targetHit * warmth
    rt.state['metric:warmth'] = warmth
    rt.costRateUsdPerS = monthlyCostRate(rt, p.costPerInstanceMo + (p.memoryGB ?? 0) * USD_PER_GB_MEMORY_MO)
  },

  compose(rt, classId, local, children) {
    const hit = rt.state[`hit:${classId}`] ?? 0
    if (children.length === 0 || hit >= 1) return local
    const down = composeDefault(ZERO_DIST, children)
    if (down.mean <= 0) return local
    const missPath = sumDists([
      { d: local, weight: 1 },
      { d: down, weight: 1 },
    ])
    return mixDists([
      { d: local, prob: hit },
      { d: missPath, prob: 1 - hit },
    ])
  },
}
