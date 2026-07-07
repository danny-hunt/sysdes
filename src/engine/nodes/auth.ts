import { constantDist, exponentialDist, isZero, mixDists } from '../dist'
import type { AuthParams } from '../types'
import type { NodeBehavior } from './behavior'
import { composeDefault } from './compose'
import { capacityStep, emitServed, monthlyCostRate } from './service'

/** Token-cache hit path: a local lookup, ~0.3 ms. */
const CACHE_HIT_S = 0.0003

/**
 * Auth / session service: an M/M/c verifier fronted by an internal token
 * cache. Hits validate locally in ~0.3 ms; misses pay the full verification
 * (signature check, session lookup). Capacity blends the two, so a better
 * cache hit ratio is worth real instances.
 */
export const authBehavior: NodeBehavior = {
  process(ctx) {
    const { rt } = ctx
    const p = rt.node.params as AuthParams
    const hit = Math.min(Math.max(p.tokenCacheHit, 0), 1)
    const missS = (p.serviceTimeMs / 1000) * rt.latencyMult
    const blendedS = hit * CACHE_HIT_S + (1 - hit) * missS

    const servers = rt.instances * p.concurrencyPerInstance * rt.aliveFraction
    const served = capacityStep(ctx, { servers, serviceS: blendedS, queueLimit: p.queueLimit })

    // Replace the blended exponential with the hit/miss mixture (same queue
    // wait on both paths, so the mean is preserved and the tail is honest).
    if (!isZero(rt.localDist)) {
      const waitS = Math.max(rt.localDist.mean - blendedS, 0)
      rt.localDist = mixDists([
        { d: constantDist(CACHE_HIT_S + waitS), prob: hit },
        { d: exponentialDist(missS + waitS), prob: 1 - hit },
      ])
    }
    emitServed(ctx, served)
    rt.costRateUsdPerS = monthlyCostRate(rt, p.costPerInstanceMo)
  },

  compose(_rt, _classId, local, children) {
    return composeDefault(local, children)
  },
}
