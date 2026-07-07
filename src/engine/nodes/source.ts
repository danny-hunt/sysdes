import { rpsAt } from '../arrival'
import { ZERO_DIST } from '../dist'
import type { SourceParams } from '../types'
import { composeDefault, } from './compose'
import type { NodeBehavior } from './behavior'

/**
 * Traffic source: emits per-class offered load from the problem's arrival
 * patterns (times any active traffic-multiplier events). This is also where
 * end-to-end latency and availability are measured.
 */
export const sourceBehavior: NodeBehavior = {
  process(ctx) {
    const { rt } = ctx
    const params = rt.node.params as SourceParams
    const wanted = params.classIds
    rt.localDist = ZERO_DIST
    rt.util = 0
    rt.costRateUsdPerS = 0
    for (const cls of ctx.classes.values()) {
      if (wanted.length > 0 && !wanted.includes(cls.id)) continue
      // share:<classId> is precomputed by the engine when multiple sources emit the class.
      const share = rt.state[`share:${cls.id}`] ?? 1
      const rps = rpsAt(cls.arrival, ctx.tS, ctx.rng) * ctx.trafficMult(cls.id) * rt.aliveFraction * share
      if (rps <= 0) continue
      rt.inRates.set(cls.id, rps) // "offered" for availability accounting
      const edges = ctx.outEdges(cls.id)
      if (edges.length === 0) {
        // Nowhere to route this class: every request fails.
        rt.dropped.set(cls.id, rps)
        continue
      }
      rt.served.set(cls.id, rps)
      for (const edge of edges) {
        ctx.emit(edge, cls.id, rps * edge.callsPerRequest)
      }
    }
  },

  compose(_rt, _classId, local, children) {
    return composeDefault(local, children)
  },
}
