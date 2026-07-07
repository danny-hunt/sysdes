import type { GatewayParams } from '../types'
import type { NodeBehavior } from './behavior'
import { totalInRate } from './behavior'
import { composeDefault } from './compose'
import { capacityStep, emitServed, monthlyCostRate } from './service'

/**
 * API gateway / rate limiter: a token bucket in front of an M/M/c auth stage.
 * Excess over the limit is rejected (429s, which count against availability)
 * or queued into the node's bounded backlog depending on shedStrategy.
 */
export const gatewayBehavior: NodeBehavior = {
  init(rt) {
    const p = rt.node.params as GatewayParams
    rt.state['tokens'] = p.burst
  },
  extraSeries: ['limited'],

  process(ctx) {
    const { rt, dtS } = ctx
    const p = rt.node.params as GatewayParams
    const lambda = totalInRate(rt)

    // Token bucket, integrated per tick.
    const tokens = Math.min((rt.state['tokens'] ?? 0) + p.rateLimitRps * dtS, p.burst + p.rateLimitRps * dtS)
    const admittedRps = p.rateLimitRps <= 0 ? lambda : Math.min(lambda, tokens / dtS)
    rt.state['tokens'] = Math.max(tokens - admittedRps * dtS, 0)
    const limitedRps = lambda - admittedRps
    rt.state['metric:limited'] = limitedRps

    // Scale inRates down to the admitted portion, then run the M/M/c stage.
    const admitFrac = lambda > 0 ? admittedRps / lambda : 1
    if (admitFrac < 1 && p.shedStrategy === 'reject') {
      for (const [classId, rate] of rt.inRates) {
        rt.dropped.set(classId, rate * (1 - admitFrac))
        rt.inRates.set(classId, rate * admitFrac)
      }
    }
    // shedStrategy 'queue': the full load enters and the bounded backlog +
    // capacity clamp (below) do the shaping instead of instant 429s.
    const servers = rt.instances * p.concurrencyPerInstance * rt.aliveFraction
    const capacityCap = p.shedStrategy === 'queue' && p.rateLimitRps > 0
      ? Math.min(servers, p.rateLimitRps * ((p.serviceTimeMs / 1000) || 1e-6))
      : servers
    const served = capacityStep(ctx, {
      servers: capacityCap,
      serviceS: (p.serviceTimeMs / 1000) * rt.latencyMult,
      queueLimit: p.queueLimit,
    })
    // Re-add the 429'd traffic to the drop accounting done by capacityStep.
    emitServed(ctx, served)
    rt.costRateUsdPerS = monthlyCostRate(rt, p.costPerInstanceMo)
  },

  compose(_rt, _classId, local, children) {
    return composeDefault(local, children)
  },
}
