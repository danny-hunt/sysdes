import type { SearchParams } from '../types'
import type { NodeBehavior } from './behavior'
import { composeDefault } from './compose'
import { capacityStep, emitServed, monthlyCostRate } from './service'

/**
 * Search index (Elasticsearch-like): an M/M/c node with fat, high-variance
 * service times — the p99 killer. Write traffic feeds an indexing pipeline
 * whose freshness lag inflates when the node is loaded.
 */
export const searchBehavior: NodeBehavior = {
  extraSeries: ['freshnessLagS'],

  process(ctx) {
    const { rt } = ctx
    const p = rt.node.params as SearchParams
    const served = capacityStep(ctx, {
      servers: rt.instances * p.concurrencyPerInstance * rt.aliveFraction,
      serviceS: (p.serviceTimeMs / 1000) * rt.latencyMult,
      queueLimit: p.queueLimit,
    })
    // Inflate the tail: search latency variance is much worse than exponential.
    const v = p.latencyVarianceMultiplier
    rt.localDist = { mean: rt.localDist.mean, variance: rt.localDist.variance * v * v }
    // Freshness lag grows with utilization pressure.
    rt.state['metric:freshnessLagS'] = p.indexingLagS * (1 + Math.pow(Math.min(rt.util, 2), 3))
    emitServed(ctx, served)
    rt.costRateUsdPerS = monthlyCostRate(rt, p.costPerInstanceMo)
  },

  compose(_rt, _classId, local, children) {
    return composeDefault(local, children)
  },
}
