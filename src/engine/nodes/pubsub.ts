import { constantDist } from '../dist'
import { SECONDS_PER_MONTH, type PubsubParams } from '../types'
import type { NodeBehavior } from './behavior'
import { DEDUP_STORE_COST_MO } from './queue'

/** Retained-log storage price (disk, not memory). */
const USD_PER_GB_RETAINED_MO = 0.1

/**
 * Consumption attempts a poisoned message burns before being skipped. Pubsub
 * has no redelivery policy param (log offsets, not per-message retries), so a
 * typical retry-then-skip count is a documented constant.
 */
const POISON_ATTEMPTS = 3

/**
 * Pub/sub topic: every out-edge is an INDEPENDENT subscription that receives
 * the full published stream, with its own consumer group (shared pool config)
 * and its own lag. Publishing is fire-and-forget: producers see only the ack
 * latency; each subscription drains at its own pace and the interesting
 * metric is the worst subscription's lag.
 *
 * A subscription's per-message work scales with its edge's callsPerRequest —
 * a heavy subscriber (fan-out writes, image resizing) lags first while light
 * ones keep up. Log-based semantics: nothing drops on lag, consumers just
 * fall behind (unlike the point-to-point queue's bounded depth).
 */
export const pubsubBehavior: NodeBehavior = {
  extraSeries: ['lagS', 'depth', 'duplicatesRps'],

  process(ctx) {
    const { rt, dtS } = ctx
    const p = rt.node.params as PubsubParams
    const consumers = Math.max(Math.round(rt.instances), 0) // autoscaling adjusts this
    // Idempotency keys cost a dedup-store lookup on every message; poisoned
    // messages burn POISON_ATTEMPTS consumption slots before being skipped.
    const dedupMs = p.idempotency === 'keys' ? p.dedupCheckMs ?? 2 : 0
    const poison = Math.min(Math.max(rt.poisonFrac, 0), 1)
    const drain =
      (consumers * rt.aliveFraction) /
      Math.max((p.consumerServiceTimeMs + dedupMs) / 1000, 1e-6) /
      (1 + poison * (POISON_ATTEMPTS - 1))

    // Publisher side: everything is acked (times the broker's alive fraction).
    let published = 0
    for (const [classId, rate] of rt.inRates) {
      rt.served.set(classId, rate * rt.aliveFraction)
      if (rt.aliveFraction < 1) rt.dropped.set(classId, rate * (1 - rt.aliveFraction))
      published += rate * rt.aliveFraction
    }

    // Each subscription independently consumes the full published stream.
    const subs = ctx.outEdges()
    let worstLag = 0
    let totalDepth = 0
    let worstUtil = 0
    for (const edge of subs) {
      // Classes this subscription actually receives.
      let demand = 0
      const classRates: [string, number][] = []
      for (const [classId, rate] of rt.inRates) {
        if (edge.classIds.length > 0 && !edge.classIds.includes(classId)) continue
        const r = rate * rt.aliveFraction
        classRates.push([classId, r])
        demand += r * edge.callsPerRequest
      }
      const key = `sub:${edge.id}`
      let depth = rt.state[key] ?? 0
      const consumed = Math.min(depth / dtS + demand, drain)
      depth = Math.max(depth + (demand - consumed) * dtS, 0)
      rt.state[key] = depth

      const lag = drain > 0 ? depth / drain : 1e9
      rt.state[`elag:${edge.id}`] = lag
      worstLag = Math.max(worstLag, lag)
      totalDepth += depth
      worstUtil = Math.max(worstUtil, drain > 0 ? demand / drain : 10)

      // Consumers emit downstream at the drain rate, split by class share
      // (minus the poisoned share, which is skipped after its attempts).
      const consumeFrac = demand > 0 ? consumed / demand : 0
      for (const [classId, rate] of classRates) {
        ctx.emit(edge, classId, rate * edge.callsPerRequest * consumeFrac * (1 - poison))
      }
    }

    rt.state['metric:lagS'] = worstLag
    rt.state['metric:depth'] = totalDepth
    rt.localDist = constantDist((p.ackLatencyMs / 1000) * rt.latencyMult)
    rt.util = subs.length > 0 ? worstUtil : published > 0 ? 0 : 0
    rt.costRateUsdPerS =
      (p.costBaseMo +
        subs.length * consumers * p.costPerConsumerMo +
        p.retentionGB * USD_PER_GB_RETAINED_MO +
        (p.idempotency === 'keys' ? DEDUP_STORE_COST_MO : 0)) /
      SECONDS_PER_MONTH
  },

  compose(_rt, _classId, local, _children) {
    // Publishing is always async: clients await only the ack. Subscriptions'
    // pipelines are measured as lag, never as client latency.
    return local
  },
}
