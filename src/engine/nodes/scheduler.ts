import { ZERO_DIST } from '../dist'
import type { SchedulerParams } from '../types'
import type { NodeBehavior } from './behavior'
import { composeDefault } from './compose'

/**
 * Cron / batch traffic source: emits periodic bursts of internal traffic that
 * ride an existing request class (report generation, cache refresh sweeps,
 * nightly exports). The batch load competes with user traffic on every shared
 * node — and is counted in offered/failed accounting like any other traffic —
 * but client-facing latency percentiles are still measured from user sources.
 */
export const schedulerBehavior: NodeBehavior = {
  process(ctx) {
    const { rt, tS } = ctx
    const p = rt.node.params as SchedulerParams
    rt.localDist = ZERO_DIST
    rt.util = 0
    rt.costRateUsdPerS = 0

    // '' = the problem's first class (ctx.classes preserves problem order).
    const classId = p.classId || ctx.classes.keys().next().value
    if (!classId || !ctx.classes.has(classId)) return

    const everyS = Math.max(p.everyS, 1e-6)
    const inBurst = tS % everyS < p.burstDurationS
    const rps = inBurst ? p.burstRps * rt.aliveFraction : 0
    if (rps <= 0) return

    rt.inRates.set(classId, rps) // "offered" for availability accounting
    const edges = ctx.outEdges(classId)
    if (edges.length === 0) {
      rt.dropped.set(classId, rps)
      return
    }
    rt.served.set(classId, rps)
    for (const edge of edges) {
      ctx.emit(edge, classId, rps * edge.callsPerRequest)
    }
  },

  compose(_rt, _classId, local, children) {
    return composeDefault(local, children)
  },
}
