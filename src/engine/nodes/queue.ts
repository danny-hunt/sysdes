import { constantDist, sumDists, ZERO_DIST } from '../dist'
import { SECONDS_PER_MONTH, type QueueParams } from '../types'
import type { NodeBehavior } from './behavior'
import { totalInRate } from './behavior'
import { composeDefault } from './compose'

/** Flat bill for the idempotency-key store (a small KV) when dedup is on. */
export const DEDUP_STORE_COST_MO = 50

/**
 * Message queue: the one stateful buffer node. Producers get a fast ack;
 * consumers drain at their own capacity, and the interesting metric is queue
 * lag (depth / drain rate). Overflow either backpressures producers (added
 * publish latency) or drops messages (to the DLQ if enabled). Redelivery on
 * downstream failure is modeled with edge retry policies on the queue's
 * out-edges.
 *
 * Classes marked asyncAfterEnqueue see only the ack latency client-side; the
 * pipeline behind the queue is measured as lag. Synchronous classes wait for
 * lag + downstream processing.
 */
export const queueBehavior: NodeBehavior = {
  init(rt) {
    rt.state['depth'] = 0
    rt.state['dlq'] = 0
  },
  extraSeries: ['depth', 'lagS', 'dlq', 'duplicatesRps'],

  process(ctx) {
    const { rt, dtS } = ctx
    const p = rt.node.params as QueueParams
    const lambda = totalInRate(rt)

    const consumers = Math.max(Math.round(rt.instances), 0) // autoscaling adjusts this
    // Idempotency keys cost a dedup-store lookup on every message.
    const dedupMs = p.idempotency === 'keys' ? p.dedupCheckMs ?? 2 : 0
    const slotCapacity =
      (consumers * p.consumerConcurrency * rt.aliveFraction) /
      Math.max((p.consumerServiceTimeMs + dedupMs) / 1000, 1e-6)
    // Poisoned messages burn a consumption attempt per redelivery before the
    // DLQ takes them, so message throughput shrinks by the blended work factor.
    const poison = Math.min(Math.max(rt.poisonFrac, 0), 1)
    const attempts = Math.max(p.redelivery.maxAttempts, 1)
    const drainCapacity = slotCapacity / (1 + poison * (attempts - 1))

    let depth = rt.state['depth'] ?? 0

    // Producers enqueue...
    let enqueueRps = lambda
    let blockedWaitS = 0
    let droppedRps = 0
    if (depth >= p.maxDepth) {
      if (p.backpressure === 'drop') {
        droppedRps = Math.max(lambda - drainCapacity, 0)
        enqueueRps = lambda - droppedRps
        if (p.dlq) rt.state['dlq'] = (rt.state['dlq'] ?? 0) + droppedRps * dtS
      } else {
        // Producers block until space frees: publish latency inflates by the
        // time needed to drain back under the limit.
        blockedWaitS = drainCapacity > 0 ? (depth - p.maxDepth + 1) / drainCapacity : 1e9
        enqueueRps = Math.min(lambda, drainCapacity)
      }
    }

    // ...consumers drain.
    const consumedRps = Math.min(depth / dtS + enqueueRps, drainCapacity)
    depth = Math.max(depth + (enqueueRps - consumedRps) * dtS, 0)
    // Poisoned messages exhaust their attempts and land in the DLQ, never
    // downstream. (They are pipeline losses, not client-visible failures.)
    if (poison > 0 && p.dlq) rt.state['dlq'] = (rt.state['dlq'] ?? 0) + consumedRps * poison * dtS
    if (depth > p.maxDepth && p.backpressure === 'drop') {
      const overflow = depth - p.maxDepth
      droppedRps += overflow / dtS
      if (p.dlq) rt.state['dlq'] = (rt.state['dlq'] ?? 0) + overflow
      depth = p.maxDepth
    }
    rt.state['depth'] = depth

    const lagS = drainCapacity > 0 ? depth / drainCapacity : 1e9
    rt.state['metric:depth'] = depth
    rt.state['metric:lagS'] = lagS
    rt.state['metric:dlq'] = rt.state['dlq'] ?? 0

    // Publish-side latency (what a producer awaits).
    rt.localDist = constantDist((p.ackLatencyMs / 1000 + blockedWaitS) * rt.latencyMult)
    rt.util = drainCapacity > 0 ? lambda / drainCapacity : 10
    rt.costRateUsdPerS =
      (p.costBaseMo + consumers * p.costPerConsumerMo + (p.idempotency === 'keys' ? DEDUP_STORE_COST_MO : 0)) /
      SECONDS_PER_MONTH

    const servedFrac = lambda > 0 ? (lambda - droppedRps) / lambda : 1
    const consumeFrac = lambda > 0 ? consumedRps / lambda : 0
    for (const [classId, rate] of rt.inRates) {
      rt.state[`sync:${classId}`] = ctx.classes.get(classId)?.asyncAfterEnqueue ? 0 : 1
      rt.served.set(classId, rate * servedFrac)
      if (servedFrac < 1) rt.dropped.set(classId, rate * (1 - servedFrac))
      // Consumers emit downstream at the drain rate, not the enqueue rate
      // (minus the poisoned share, which dies in the DLQ).
      for (const edge of ctx.outEdges(classId)) {
        ctx.emit(edge, classId, rate * consumeFrac * (1 - poison) * edge.callsPerRequest)
      }
    }
  },

  compose(rt, classId, local, children) {
    if (!(rt.state[`sync:${classId}`] ?? 0)) return local
    // Synchronous consumer wait: lag until the message is picked up, plus the
    // downstream processing pipeline.
    const lag = constantDist(Math.min(rt.state['metric:lagS'] ?? 0, 1e6))
    const down = composeDefault(ZERO_DIST, children)
    return sumDists([
      { d: local, weight: 1 },
      { d: lag, weight: 1 },
      { d: down, weight: 1 },
    ])
  },
}
