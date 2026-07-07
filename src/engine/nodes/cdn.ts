import { constantDist, mixDists, sumDists, ZERO_DIST } from '../dist'
import { SECONDS_PER_MONTH, type CdnParams } from '../types'
import type { NodeBehavior } from './behavior'
import { composeDefault } from './compose'

/**
 * CDN / edge cache. Effectively infinite capacity: its failure mode is cost
 * (egress) and event-injected latency, not overload. Read traffic splits into
 * edge hits and origin misses; writes and streams pass straight through.
 */
export const cdnBehavior: NodeBehavior = {
  process(ctx) {
    const { rt } = ctx
    const p = rt.node.params as CdnParams
    const edgeLatencyS = (p.edgeLatencyMs / 1000) * rt.latencyMult
    rt.localDist = constantDist(edgeLatencyS)
    rt.localDistByClass = new Map()
    rt.util = 0

    let egressGBps = 0
    for (const [classId, rps] of rt.inRates) {
      const cls = ctx.classes.get(classId)
      const cacheable = cls?.kind === 'read'
      const hit = cacheable ? p.hitRatio * rt.aliveFraction : 0
      rt.state[`hit:${classId}`] = hit
      const missRps = rps * (1 - hit)
      rt.served.set(classId, rps * rt.aliveFraction)
      if (rt.aliveFraction < 1) rt.dropped.set(classId, rps * (1 - rt.aliveFraction))
      for (const edge of ctx.outEdges(classId)) {
        ctx.emit(edge, classId, missRps * edge.callsPerRequest * rt.aliveFraction)
      }
      // Egress is billed on content served to clients, i.e. reads.
      if (cacheable) egressGBps += (rps * (cls?.payloadKB ?? 0)) / 1e6
    }
    rt.costRateUsdPerS = p.costBaseMo / SECONDS_PER_MONTH + egressGBps * p.egressUsdPerGB
  },

  compose(rt, classId, local, children) {
    const down = composeDefault(ZERO_DIST, children)
    // Per-class hit ratio recorded by process(); non-reads always miss.
    const hit = rt.state[`hit:${classId}`] ?? 0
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
