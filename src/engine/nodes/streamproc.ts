import { SECONDS_PER_MONTH, type StreamProcParams } from '../types'
import type { NodeBehavior } from './behavior'
import { composeDefault } from './compose'
import { capacityStep, emitServed } from './service'

/** Operator-state storage price (disk-backed state store). */
const USD_PER_GB_STATE_MO = 1

/**
 * Stream processor: a worker pool consuming from a queue/pubsub upstream,
 * micro-batching in a processing window before emitting downstream (into a
 * store, another topic…). Throughput caps at workers / perEventMs; the window
 * adds windowS/2 of latency to every event. It normally sits behind an async
 * boundary, so its latency shows up in queue lag, not client latency.
 */
export const streamProcBehavior: NodeBehavior = {
  process(ctx) {
    const { rt } = ctx
    const p = rt.node.params as StreamProcParams
    const servers = rt.instances * rt.aliveFraction // autoscaling adjusts workers
    const served = capacityStep(ctx, {
      servers,
      serviceS: (p.perEventMs / 1000) * rt.latencyMult,
      queueLimit: p.queueLimit,
    })
    // Micro-batch window: mean +windowS/2, spread (windowS/4)^2 — an event
    // lands anywhere in the window.
    if (p.windowS > 0 && rt.localDist.mean > 0) {
      rt.localDist = {
        mean: rt.localDist.mean + p.windowS / 2,
        variance: rt.localDist.variance + (p.windowS / 4) ** 2,
      }
    }
    emitServed(ctx, served)
    rt.costRateUsdPerS =
      (rt.instances * p.costPerWorkerMo + p.stateGB * USD_PER_GB_STATE_MO) / SECONDS_PER_MONTH
  },

  compose(_rt, _classId, local, children) {
    return composeDefault(local, children)
  },
}
