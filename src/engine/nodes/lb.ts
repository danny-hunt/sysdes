import { constantDist, mixDists, sumDists, ZERO_DIST, type Dist } from '../dist'
import { stepBacklog } from '../queueing'
import { SECONDS_PER_MONTH, type LbParams } from '../types'
import type { NodeBehavior } from './behavior'
import { totalInRate } from './behavior'

/**
 * Load balancer: near-transparent, splits traffic across downstream targets
 * weighted by their PERCEIVED health, refreshed only every health-check
 * interval — during the staleness window traffic keeps flowing to a dead
 * target (and dies there). A single LB is itself a SPOF for kill events.
 */
export const lbBehavior: NodeBehavior = {
  process(ctx) {
    const { rt } = ctx
    const p = rt.node.params as LbParams
    const lambda = totalInRate(rt)
    const capacity = p.maxRps * p.instances * rt.aliveFraction
    // No meaningful queue at an LB: excess connections are refused.
    const step = stepBacklog(0, lambda, capacity, 0, ctx.dtS)
    const servedFrac = lambda > 0 ? step.servedRps / lambda : 0
    rt.localDist = capacity > 0 ? constantDist((p.latencyMs / 1000) * rt.latencyMult) : ZERO_DIST
    rt.util = capacity > 0 ? lambda / capacity : 0
    rt.costRateUsdPerS = (p.instances * p.costPerInstanceMo) / SECONDS_PER_MONTH

    // Refresh perceived downstream health on the health-check cadence.
    const edges = ctx.outEdges()
    const lastCheck = rt.state['lastHealthCheckS'] ?? -Infinity
    if (ctx.tS - lastCheck >= p.healthCheckIntervalS || lastCheck === -Infinity) {
      rt.state['lastHealthCheckS'] = ctx.tS
      for (const e of edges) rt.state[`alive:${e.id}`] = ctx.peerAlive(e.to) > 0 ? 1 : 0
    }

    for (const [classId, rate] of rt.inRates) {
      const served = rate * servedFrac
      rt.served.set(classId, served)
      if (servedFrac < 1) rt.dropped.set(classId, rate * (1 - servedFrac))
      const classEdges = ctx.outEdges(classId)
      let totalW = 0
      for (const e of classEdges) totalW += rt.state[`alive:${e.id}`] ?? 1
      if (totalW <= 0) {
        // All targets perceived dead: traffic blackholes at the LB.
        rt.dropped.set(classId, (rt.dropped.get(classId) ?? 0) + served)
        rt.served.set(classId, 0)
        continue
      }
      for (const e of classEdges) {
        const w = (rt.state[`alive:${e.id}`] ?? 1) / totalW
        rt.state[`w:${classId}:${e.id}`] = w
        ctx.emit(e, classId, served * w * e.callsPerRequest)
      }
    }
  },

  compose(rt, classId, local, children) {
    if (children.length === 0) return local
    // A request goes to exactly ONE downstream: mixture weighted by the split.
    const parts: { d: Dist; prob: number }[] = []
    for (const { edge, dist } of children) {
      parts.push({ d: dist, prob: rt.state[`w:${classId}:${edge.id}`] ?? 1 / children.length })
    }
    return sumDists([
      { d: local, weight: 1 },
      { d: mixDists(parts), weight: 1 },
    ])
  },
}
