import { exponentialDist, mixDists, ZERO_DIST, type Dist } from '../dist'
import { sakasegawaWaitS, stepBacklog, utilization } from '../queueing'
import { SECONDS_PER_MONTH, USD_PER_GB_MEMORY_MO, type SqlParams } from '../types'
import type { NodeBehavior, NodeRuntime } from './behavior'
import { composeDefault } from './compose'
import { memoryPressureMult, stepDataGB } from './data'
import { skewedHotFraction } from './skew'

/**
 * SQL database: a write primary plus read replicas, optionally split into
 * horizontal shards (each shard = its own primary + replicas). The connection
 * pool is the hard concurrency cap per shard — pool exhaustion is the classic
 * latency cliff. Write utilization drives replication lag; killing instances
 * triggers a failover window during which writes error, then a replica
 * promotes. Sharded tiers are modeled as the hot shard plus the remaining
 * shards pooled (see skew.ts): capacity multiplies by shards only as evenly
 * as the shard key spreads traffic, and replication lag / failover / rt.util
 * report the hot (worst) shard.
 */

/** Environment shared by the hot-shard and cold-pool computations. */
interface GroupEnv {
  p: SqlParams
  dtS: number
  failingOver: boolean
  replicas: number
  primaryAlive: boolean
  aliveFraction: number
  serviceS: number
  rServ: number
  wServ: number
  readMult: number
  replicaShare: number
}

interface GroupResult {
  primSojourn: Dist
  repSojourn: Dist
  primServedFrac: number
  repServedFrac: number
  primaryLambda: number
  replicaReadRps: number
  writeUtil: number
  readUtilPrim: number
  readUtilRep: number
  primaryUtil: number
  replicaUtil: number
}

/**
 * One shard group (nShards independent primaries+replicas pooled) carrying
 * the given slice of traffic. With shards=1 this is called once with the full
 * traffic and nShards=1 and reproduces the unsharded math bit-for-bit.
 */
function shardGroup(
  rt: NodeRuntime,
  env: GroupEnv,
  keys: { prim: string; rep: string },
  nShards: number,
  writeRps: number,
  readRps: number,
): GroupResult {
  const { p, dtS, failingOver, replicas, primaryAlive, aliveFraction, serviceS, rServ, wServ, readMult, replicaShare } = env

  const primaryReadRps = readRps * (1 - replicaShare)
  const replicaReadRps = readRps * replicaShare

  // Primary pool: pool-capped M/M/c per shard, aggregated across the group.
  // The effective service time blends write and read slowdowns by the mix.
  const cPrimary = primaryAlive ? p.connectionPool * nShards : 0
  const effWriteRps = failingOver ? 0 : writeRps
  const primaryLambda = effWriteRps + primaryReadRps
  const primService =
    readMult === 1 ? serviceS : primaryLambda > 0 ? (effWriteRps * wServ + primaryReadRps * rServ) / primaryLambda : wServ
  const primaryCap = cPrimary > 0 ? cPrimary / primService : 0
  const sPrim = stepBacklog(rt.state[keys.prim] ?? 0, primaryLambda, primaryCap, p.queueLimit * nShards, dtS)
  rt.state[keys.prim] = sPrim.backlog
  const primWait = sPrim.backlog > 1e-9 ? sPrim.backlogWaitS : sakasegawaWaitS(primaryLambda, cPrimary, primService)
  const primSojourn: Dist = primaryCap > 0 ? exponentialDist(primService + primWait) : ZERO_DIST

  // Replica pool: shared M/M/c across the group's replicas.
  const cReplica = replicas * p.connectionPool * nShards * (aliveFraction >= 1 ? 1 : aliveFraction)
  const replicaCap = cReplica > 0 ? cReplica / rServ : 0
  const sRep = stepBacklog(rt.state[keys.rep] ?? 0, replicaReadRps, replicaCap, p.queueLimit * nShards, dtS)
  rt.state[keys.rep] = sRep.backlog
  const repWait = sRep.backlog > 1e-9 ? sRep.backlogWaitS : sakasegawaWaitS(replicaReadRps, cReplica, rServ)
  const repSojourn: Dist = replicaCap > 0 ? exponentialDist(rServ + repWait) : primSojourn

  return {
    primSojourn,
    repSojourn,
    primServedFrac: primaryLambda > 0 ? sPrim.servedRps / primaryLambda : 1,
    repServedFrac: replicaReadRps > 0 ? sRep.servedRps / replicaReadRps : 1,
    primaryLambda,
    replicaReadRps,
    writeUtil: utilization(writeRps, cPrimary, wServ),
    readUtilPrim: utilization(primaryReadRps, cPrimary, rServ),
    readUtilRep: utilization(replicaReadRps, Math.max(cReplica, 1e-9), rServ),
    primaryUtil: utilization(primaryLambda, cPrimary, primService),
    replicaUtil: replicaReadRps > 0 ? utilization(replicaReadRps, Math.max(cReplica, 1e-9), rServ) : 0,
  }
}

export const sqlBehavior: NodeBehavior = {
  init(rt) {
    rt.state['qPrimary'] = 0
    rt.state['qReplica'] = 0
    rt.state['qPrimaryC'] = 0
    rt.state['qReplicaC'] = 0
    rt.state['deadSinceS'] = -1
  },
  extraSeries: ['replicationLagS', 'writeUtil', 'readUtil', 'stalenessS', 'dataGB'],

  process(ctx) {
    const { rt, dtS } = ctx
    const p = rt.node.params as SqlParams
    const serviceS = (p.serviceTimeMs / 1000) * rt.latencyMult
    const shards = Math.max(Math.round(p.shards ?? 1), 1)

    // Memory pressure: replicas within a shard hold full copies, but shards
    // partition the data — so each shard's slice of the hot set must fit in
    // ONE node's memoryGB. Reads pay the full disk slowdown, writes half of
    // it (B-tree page misses). Off (mult 1) unless memoryGB set.
    const readMult = memoryPressureMult(p.memoryGB, (rt.state['hotDataGB'] ?? 0) / shards)
    const rServ = readMult === 1 ? serviceS : serviceS * readMult
    const wServ = readMult === 1 ? serviceS : serviceS * (1 + (readMult - 1) / 2)

    // Failover state machine: a partial/total kill starts the failover clock;
    // while it runs, writes fail. Afterwards a replica is promoted (one fewer
    // replica until the event ends). Kills are modeled as hitting every shard
    // (worst case), so one machine covers the whole tier.
    let failingOver = false
    let promoted = false
    if (rt.aliveFraction < 1) {
      if ((rt.state['deadSinceS'] ?? -1) < 0) rt.state['deadSinceS'] = ctx.tS
      const since = rt.state['deadSinceS'] ?? ctx.tS
      if (ctx.tS - since < p.failoverS) failingOver = true
      else promoted = true
    } else {
      rt.state['deadSinceS'] = -1
    }

    const replicas = Math.max(p.replicas - (promoted ? 1 : 0), 0)
    const primaryAlive = rt.aliveFraction >= 1 || promoted

    // Split traffic: writes -> primary; reads -> replicas per readsFromReplicas.
    let writeRps = 0
    let readRps = 0
    for (const [classId, rate] of rt.inRates) {
      if (ctx.classes.get(classId)?.kind === 'write') writeRps += rate
      else readRps += rate
    }
    // Read routing: primary = strong reads at the primary's expense; nearest =
    // everything on replicas while any survive; replicas = configured split.
    const readFrom = p.readFrom ?? 'replicas'
    const replicaShare =
      replicas > 0 ? (readFrom === 'primary' ? 0 : readFrom === 'nearest' ? 1 : p.readsFromReplicas) : 0

    // Hot shard vs the pooled remainder. Shard-key skew decides how much of
    // the traffic the hot shard eats; with shards=1 everything is "hot" and
    // the math reduces to the unsharded model exactly.
    const hotFrac = shards > 1 ? skewedHotFraction(shards, p.shardKeySkew ?? 0.2) : 1
    const env: GroupEnv = { p, dtS, failingOver, replicas, primaryAlive, aliveFraction: rt.aliveFraction, serviceS, rServ, wServ, readMult, replicaShare }
    const hot = shardGroup(rt, env, { prim: 'qPrimary', rep: 'qReplica' }, 1, writeRps * hotFrac, readRps * hotFrac)
    const cold =
      shards > 1 && hotFrac < 1
        ? shardGroup(rt, env, { prim: 'qPrimaryC', rep: 'qReplicaC' }, shards - 1, writeRps * (1 - hotFrac), readRps * (1 - hotFrac))
        : null

    // Blend the two groups by traffic share.
    const primSojourn = cold
      ? mixDists([
          { d: hot.primSojourn, prob: hotFrac },
          { d: cold.primSojourn, prob: 1 - hotFrac },
        ])
      : hot.primSojourn
    const repSojourn = cold
      ? mixDists([
          { d: hot.repSojourn, prob: hotFrac },
          { d: cold.repSojourn, prob: 1 - hotFrac },
        ])
      : hot.repSojourn
    const primServedFrac = cold ? hotFrac * hot.primServedFrac + (1 - hotFrac) * cold.primServedFrac : hot.primServedFrac
    const repServedFrac = cold ? hotFrac * hot.repServedFrac + (1 - hotFrac) * cold.repServedFrac : hot.repServedFrac

    // Served/dropped accounting per class.
    rt.localDistByClass = new Map()
    for (const [classId, rate] of rt.inRates) {
      const isWrite = ctx.classes.get(classId)?.kind === 'write'
      if (isWrite) {
        const served = failingOver ? 0 : rate * primServedFrac
        rt.served.set(classId, served)
        if (served < rate) rt.dropped.set(classId, rate - served)
        rt.localDistByClass.set(classId, primSojourn)
      } else {
        const served = rate * ((1 - replicaShare) * primServedFrac + replicaShare * repServedFrac)
        rt.served.set(classId, served)
        if (served < rate - 1e-9) rt.dropped.set(classId, rate - served)
        rt.localDistByClass.set(
          classId,
          mixDists([
            { d: primSojourn, prob: 1 - replicaShare },
            { d: repSojourn, prob: replicaShare },
          ]),
        )
      }
      for (const edge of ctx.outEdges(classId)) {
        ctx.emit(edge, classId, (rt.served.get(classId) ?? 0) * edge.callsPerRequest)
      }
    }
    const totalPrimaryLambda = hot.primaryLambda + (cold?.primaryLambda ?? 0)
    const totalReplicaReadRps = hot.replicaReadRps + (cold?.replicaReadRps ?? 0)
    rt.localDist = mixDists([
      { d: primSojourn, prob: totalPrimaryLambda },
      { d: repSojourn, prob: totalReplicaReadRps },
    ])

    // Replication lag grows steeply as the hot shard's write side saturates
    // (memory pressure worsens it via the slower effective write time).
    const writeUtil = hot.writeUtil
    const lag = 0.05 / Math.max(1 - Math.min(writeUtil, 0.99), 0.01)
    rt.state['metric:replicationLagS'] = replicas > 0 ? lag : 0
    // Read staleness: replica lag weighted by the reads actually served there.
    rt.state['metric:stalenessS'] = replicas > 0 ? lag * replicaShare : 0
    rt.state['metric:writeUtil'] = Math.min(writeUtil, 10)
    rt.state['metric:readUtil'] = Math.min(hot.readUtilPrim + hot.readUtilRep, 10)
    // Node heat reports the hot (worst) shard.
    rt.util = Math.min(Math.max(hot.primaryUtil, hot.replicaUtil), 10)
    stepDataGB(ctx, p.hotDataFraction ?? 0.2)
    rt.costRateUsdPerS =
      ((1 + p.replicas) * shards * (p.costPerNodeMo + (p.memoryGB ?? 0) * USD_PER_GB_MEMORY_MO)) / SECONDS_PER_MONTH
  },

  compose(rt, classId, local, children) {
    const perClass = rt.localDistByClass?.get(classId) ?? local
    return composeDefault(perClass, children)
  },
}
