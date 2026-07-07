import { constantDist } from '../dist'
import { SECONDS_PER_MONTH, type ObjectStoreParams } from '../types'
import type { NodeBehavior } from './behavior'
import { composeDefault } from './compose'
import { stepDataGB } from './data'

/**
 * Object storage (S3-like): effectively infinite capacity. Latency depends on
 * payload size; the real failure mode is cost (storage + requests + egress)
 * and the rare scripted brownout (latencyMultiplier event).
 */
export const objectStoreBehavior: NodeBehavior = {
  extraSeries: ['dataGB'],

  process(ctx) {
    const { rt } = ctx
    const p = rt.node.params as ObjectStoreParams
    rt.localDistByClass = new Map()
    rt.util = 0

    let reqRps = 0
    let egressGBps = 0
    for (const [classId, rps] of rt.inRates) {
      const cls = ctx.classes.get(classId)
      const payloadKB = cls?.payloadKB ?? 0
      const transferS = payloadKB / 1024 / Math.max(p.throughputMBps, 1e-6)
      const latencyS = (p.baseLatencyMs / 1000 + transferS) * rt.latencyMult
      // Mild variance: object stores have long but fairly consistent latency.
      rt.localDistByClass.set(classId, { mean: latencyS, variance: (latencyS * 0.3) ** 2 })
      rt.served.set(classId, rps * rt.aliveFraction)
      if (rt.aliveFraction < 1) rt.dropped.set(classId, rps * (1 - rt.aliveFraction))
      reqRps += rps
      if (cls?.kind === 'read') egressGBps += (rps * payloadKB) / 1e6
      for (const edge of ctx.outEdges(classId)) ctx.emit(edge, classId, rps * rt.aliveFraction * edge.callsPerRequest)
    }
    rt.localDist = constantDist((p.baseLatencyMs / 1000) * rt.latencyMult)
    // storedGB is the starting corpus; served writes accumulate on top and
    // the storage line grows with them.
    const grownGB = stepDataGB(ctx, 0.2)
    rt.costRateUsdPerS =
      ((p.storedGB + grownGB) * p.usdPerGBMo) / SECONDS_PER_MONTH +
      (reqRps * p.usdPerMillionReq) / 1e6 +
      egressGBps * p.egressUsdPerGB
  },

  compose(rt, classId, local, children) {
    return composeDefault(rt.localDistByClass?.get(classId) ?? local, children)
  },
}
