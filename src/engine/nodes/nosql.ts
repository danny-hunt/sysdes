import { exponentialDist, mixDists, ZERO_DIST, type Dist } from '../dist'
import { sakasegawaWaitS, stepBacklog, utilization } from '../queueing'
import { SECONDS_PER_MONTH, USD_PER_GB_MEMORY_MO, type NosqlParams } from '../types'
import type { NodeBehavior } from './behavior'
import { composeDefault } from './compose'
import { memoryPressureMult, stepDataGB } from './data'
import { clampedHotFraction } from './skew'

/**
 * Sharded NoSQL / KV store, modeled as two aggregate M/M/c queues: the
 * hottest shard (hotShardFraction of traffic) and the remaining shards
 * pooled. Under skew, p99 is dominated by the hot shard — 10 shards is not
 * 10x capacity. Losing nodes with RF=1 errors the affected key range; with
 * RF>1 it's only a capacity dip.
 */
export const nosqlBehavior: NodeBehavior = {
  init(rt) {
    rt.state['qHot'] = 0
    rt.state['qCold'] = 0
  },
  extraSeries: ['hotUtil', 'stalenessS', 'dataGB'],

  process(ctx) {
    const { rt, dtS } = ctx
    const p = rt.node.params as NosqlParams
    const baseServiceS = (p.serviceTimeMs / 1000) * p.quorumLatencyMultiplier * rt.latencyMult
    const cPerShard = Math.max(p.perShardRps * baseServiceS, 1e-9) // implied concurrency per shard (rated)
    const rf = Math.max(p.replicationFactor, 1)
    const readQ = Math.min(Math.max(Math.round(p.readQuorum ?? 1), 1), rf)
    const writeQ = Math.min(Math.max(Math.round(p.writeQuorum ?? 1), 1), rf)

    // Node loss: RF=1 errors the lost key range outright. RF>1 dips capacity,
    // and key ranges that lost a copy can no longer meet a full-RF quorum.
    let readLossFrac = 0
    let writeLossFrac = 0
    let capacityFactor = 1
    if (rt.aliveFraction < 1) {
      if (rf <= 1) {
        readLossFrac = writeLossFrac = 1 - rt.aliveFraction
      } else {
        capacityFactor = rt.aliveFraction
        // Fraction of key ranges missing at least one live copy.
        const degraded = Math.min(rf * (1 - rt.aliveFraction), 1)
        if (readQ > rf - 1) readLossFrac = degraded
        if (writeQ > rf - 1) writeLossFrac = degraded
      }
    }

    // Split admitted traffic by class kind (writes pay W, reads pay R).
    let lambda = 0
    let readRps = 0
    let writeRps = 0
    const lossFor = (classId: string): number =>
      ctx.classes.get(classId)?.kind === 'write' ? writeLossFrac : readLossFrac
    for (const [classId, rate] of rt.inRates) {
      const admitted = rate * (1 - lossFor(classId))
      lambda += admitted
      if (ctx.classes.get(classId)?.kind === 'write') writeRps += admitted
      else readRps += admitted
    }

    // Memory pressure: shards partition the data, so total memory adds up
    // across shards. Reads slow once the hot set spills to disk; writes share
    // the queue with them, so the effective service time blends by mix.
    // cPerShard stays rated at the base time, so capacity genuinely shrinks.
    const readMult = memoryPressureMult(
      p.memoryGB ? p.memoryGB * Math.max(p.shards, 1) : undefined,
      rt.state['hotDataGB'] ?? 0,
    )
    const serviceS =
      readMult === 1 || readRps + writeRps <= 0
        ? baseServiceS
        : (baseServiceS * (readRps * readMult + writeRps)) / (readRps + writeRps)

    const hotFrac = clampedHotFraction(p.shards, p.hotShardFraction)
    const hotLambda = lambda * hotFrac
    const coldLambda = lambda * (1 - hotFrac)

    const hotCap = (cPerShard / serviceS) * capacityFactor
    const coldCap = ((p.shards - 1) * cPerShard * capacityFactor) / serviceS
    const sHot = stepBacklog(rt.state['qHot'] ?? 0, hotLambda, hotCap, p.queueLimit, dtS)
    const sCold = stepBacklog(rt.state['qCold'] ?? 0, coldLambda, Math.max(coldCap, 1e-9), p.queueLimit * Math.max(p.shards - 1, 1), dtS)
    rt.state['qHot'] = sHot.backlog
    rt.state['qCold'] = sCold.backlog

    const hotWait = sHot.backlog > 1e-9 ? sHot.backlogWaitS : sakasegawaWaitS(hotLambda, cPerShard, serviceS)
    const coldWait =
      sCold.backlog > 1e-9 ? sCold.backlogWaitS : sakasegawaWaitS(coldLambda, (p.shards - 1) * cPerShard, serviceS)
    const hotSojourn: Dist = exponentialDist(serviceS + hotWait)
    const coldSojourn: Dist = p.shards > 1 ? exponentialDist(serviceS + coldWait) : ZERO_DIST

    // Traffic-weighted latency mix: the hot shard drags the tail. Quorum
    // breadth multiplies it — waiting on the k-th of RF parallel replicas is
    // approximated as latency x (1 + 0.35(k-1)), variance scaled by its square
    // (cheaper than a per-tick maxDists and close enough for k <= 5).
    const baseMix: Dist =
      p.shards > 1
        ? mixDists([
            { d: hotSojourn, prob: hotFrac },
            { d: coldSojourn, prob: 1 - hotFrac },
          ])
        : hotSojourn
    const quorumDist = (k: number): Dist => {
      const m = 1 + 0.35 * (k - 1)
      return { mean: baseMix.mean * m, variance: baseMix.variance * m * m }
    }
    const readDist = quorumDist(readQ)
    const writeDist = quorumDist(writeQ)
    rt.localDist =
      readRps + writeRps > 0
        ? mixDists([
            { d: readDist, prob: readRps },
            { d: writeDist, prob: writeRps },
          ])
        : readDist

    const servedRps = sHot.servedRps + sCold.servedRps
    const servedFrac = lambda > 0 ? servedRps / lambda : 1
    rt.localDistByClass = new Map()
    for (const [classId, rate] of rt.inRates) {
      const served = rate * (1 - lossFor(classId)) * servedFrac
      rt.served.set(classId, served)
      if (served < rate - 1e-9) rt.dropped.set(classId, rate - served)
      rt.localDistByClass.set(classId, ctx.classes.get(classId)?.kind === 'write' ? writeDist : readDist)
      for (const edge of ctx.outEdges(classId)) ctx.emit(edge, classId, served * edge.callsPerRequest)
    }

    rt.util = Math.min(utilization(hotLambda, cPerShard * capacityFactor, serviceS), 10)
    rt.state['metric:hotUtil'] = rt.util
    // R+W > RF -> quorums overlap: strong reads. Otherwise reads may trail
    // writes by the eventual-consistency window.
    rt.state['metric:stalenessS'] = readQ + writeQ > rf ? 0 : p.inconsistencyWindowS ?? 1
    stepDataGB(ctx, p.hotDataFraction ?? 0.2)
    rt.costRateUsdPerS =
      (p.shards * p.replicationFactor * (p.costPerShardMo + (p.memoryGB ?? 0) * USD_PER_GB_MEMORY_MO)) /
      SECONDS_PER_MONTH
  },

  compose(rt, classId, local, children) {
    const perClass = rt.localDistByClass?.get(classId) ?? local
    return composeDefault(perClass, children)
  },
}
