import { exponentialDist, ZERO_DIST } from '../dist'
import { sakasegawaWaitS, stepBacklog, utilization } from '../queueing'
import { SECONDS_PER_MONTH, type ServiceParams } from '../types'
import type { BehaviorCtx, NodeBehavior, NodeRuntime } from './behavior'
import { totalInRate } from './behavior'
import { composeDefault } from './compose'

/**
 * Shared M/M/c capacity-node step used by service, gateway, search, etc.
 * Consumes rt.inRates, applies backlog integration + Sakasegawa wait, sets
 * served/dropped/localDist/util, and returns the per-class served rates.
 */
export function capacityStep(
  ctx: BehaviorCtx,
  opts: {
    servers: number
    serviceS: number
    queueLimit: number
    /** Extra fixed latency added on top of queueing sojourn (seconds). */
    extraLatencyS?: number
  },
): Map<string, number> {
  const { rt, dtS } = ctx
  const lambda = totalInRate(rt)
  const serviceS = Math.max(opts.serviceS, 1e-6)
  const servers = opts.servers
  const capacityRps = servers > 0 ? servers / serviceS : 0

  const step = stepBacklog(rt.backlog, lambda, capacityRps, opts.queueLimit, dtS)
  rt.backlog = step.backlog

  // Queueing wait: standing backlog dominates when present; otherwise the
  // steady-state Sakasegawa approximation.
  const waitS = step.backlog > 1e-9 ? step.backlogWaitS : sakasegawaWaitS(lambda, servers, serviceS)
  const sojournS = capacityRps > 0 ? serviceS + waitS + (opts.extraLatencyS ?? 0) : Infinity
  rt.localDist = capacityRps > 0 ? exponentialDist(sojournS) : ZERO_DIST
  rt.util = Math.min(utilization(lambda, servers, serviceS), 10)

  const servedByClass = new Map<string, number>()
  const servedFrac = lambda > 0 ? step.servedRps / lambda : 0
  const droppedFrac = lambda > 0 ? step.droppedRps / lambda : 0
  for (const [classId, rate] of rt.inRates) {
    const served = rate * servedFrac
    servedByClass.set(classId, served)
    rt.served.set(classId, served)
    if (droppedFrac > 0) rt.dropped.set(classId, rate * droppedFrac)
    if (capacityRps <= 0) rt.dropped.set(classId, rate)
  }
  return servedByClass
}

/** Emit served demand downstream on every out-edge carrying each class. */
export function emitServed(ctx: BehaviorCtx, servedByClass: Map<string, number>): void {
  for (const [classId, served] of servedByClass) {
    if (served <= 0) continue
    for (const edge of ctx.outEdges(classId)) {
      ctx.emit(edge, classId, served * edge.callsPerRequest)
    }
  }
}

export function monthlyCostRate(rt: NodeRuntime, costPerInstanceMo: number): number {
  return (rt.instances * costPerInstanceMo) / SECONDS_PER_MONTH
}

/** Stateless application service: the canonical M/M/c node. */
export const serviceBehavior: NodeBehavior = {
  process(ctx) {
    const { rt } = ctx
    const p = rt.node.params as ServiceParams
    const servers = rt.instances * p.concurrencyPerInstance * rt.aliveFraction
    const served = capacityStep(ctx, {
      servers,
      serviceS: (p.serviceTimeMs / 1000) * rt.latencyMult,
      queueLimit: p.queueLimit,
    })
    emitServed(ctx, served)
    rt.costRateUsdPerS = monthlyCostRate(rt, p.costPerInstanceMo)
  },

  compose(_rt, _classId, local, children) {
    return composeDefault(local, children)
  },
}
