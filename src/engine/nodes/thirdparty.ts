import type { ThirdPartyParams } from '../types'
import type { NodeBehavior } from './behavior'
import { totalInRate } from './behavior'
import { composeDefault } from './compose'

/**
 * Third-party dependency (payment gateway, push provider, geocoder…): a
 * service you don't control. No instances, no autoscaling — just a latency
 * contract, a steady error rate, and a rate limit. Your defenses live on the
 * IN-edge: timeout, retry policy, circuit breaker all work unchanged, since
 * its errors surface as ordinary drop fractions.
 */
export const thirdPartyBehavior: NodeBehavior = {
  extraSeries: ['errors', 'limited'],

  process(ctx) {
    const { rt } = ctx
    const p = rt.node.params as ThirdPartyParams
    const lambda = totalInRate(rt)

    // Rate limit first (429s), then the provider's own error rate.
    const admitFrac = p.rateLimitRps > 0 && lambda > p.rateLimitRps ? p.rateLimitRps / lambda : 1
    const errFrac = Math.min(Math.max(p.errorPct / 100, 0), 1) * (rt.aliveFraction > 0 ? 1 : 0)
    const okFrac = rt.aliveFraction * admitFrac * (1 - errFrac)
    for (const [classId, rate] of rt.inRates) {
      rt.served.set(classId, rate * okFrac)
      if (okFrac < 1) rt.dropped.set(classId, rate * (1 - okFrac))
      for (const edge of ctx.outEdges(classId)) {
        ctx.emit(edge, classId, rate * okFrac * edge.callsPerRequest)
      }
    }
    rt.state['metric:limited'] = lambda * (1 - admitFrac)
    rt.state['metric:errors'] = lambda * admitFrac * errFrac

    const meanS = (p.baseLatencyMs / 1000) * rt.latencyMult
    const sdS = (p.jitterMs / 1000) * rt.latencyMult
    rt.localDist = { mean: meanS, variance: sdS * sdS }
    // No real utilization — show load against the rate limit for the heat map.
    rt.util = p.rateLimitRps > 0 ? lambda / p.rateLimitRps : 0
    rt.costRateUsdPerS = (lambda * admitFrac * p.usdPerMillionReq) / 1e6
  },

  compose(_rt, _classId, local, children) {
    return composeDefault(local, children)
  },
}
