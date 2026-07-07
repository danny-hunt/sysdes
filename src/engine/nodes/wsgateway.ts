import { exponentialDist, ZERO_DIST } from '../dist'
import { sakasegawaWaitS, utilization } from '../queueing'
import { SECONDS_PER_MONTH, type WsGatewayParams } from '../types'
import type { NodeBehavior } from './behavior'
import { composeDefault } from './compose'

/**
 * WebSocket / streaming gateway. Capacity is measured in concurrent
 * CONNECTIONS, an integrated state: stream-class RPS is treated as new
 * connections per second, sessions end at 1/avgSessionS. Killing instances
 * disconnects their share of connections, which then re-arrive over the
 * reconnect window — a self-inflicted reconnect storm on the survivors.
 * Message delivery latency is M/M/c over the aggregate message rate.
 */
export const wsGatewayBehavior: NodeBehavior = {
  init(rt) {
    rt.state['conns'] = 0
    rt.state['pendingReconnects'] = 0
    rt.state['prevCapacity'] = -1
  },
  extraSeries: ['conns', 'connUtil', 'reconnectRps'],

  process(ctx) {
    const { rt, dtS } = ctx
    const p = rt.node.params as WsGatewayParams
    const capacity = rt.instances * p.maxConnsPerInstance * rt.aliveFraction
    let conns = rt.state['conns'] ?? 0
    let pending = rt.state['pendingReconnects'] ?? 0

    // Capacity dropped (instance kill): the overflow disconnects and queues
    // up to reconnect over the reconnect window.
    const prevCapacity = rt.state['prevCapacity'] ?? capacity
    if (capacity < prevCapacity && conns > capacity) {
      pending += conns - capacity
      conns = capacity
    }
    rt.state['prevCapacity'] = capacity

    // Reconnect storm drains over the window on top of organic connects.
    const reconnectRps = pending > 0 ? pending / Math.max(p.reconnectWindowS, dtS) : 0
    pending = Math.max(pending - reconnectRps * dtS, 0)

    let newConnRps = reconnectRps
    let msgIntentRps = 0
    for (const [classId, rate] of rt.inRates) {
      const cls = ctx.classes.get(classId)
      if (cls?.kind === 'stream') newConnRps += rate
      else msgIntentRps += rate // non-stream traffic through the gateway = messages
    }

    const disconnectRps = conns / Math.max(p.avgSessionS, 1)
    const accepted = Math.min(newConnRps, Math.max((capacity - conns) / dtS + disconnectRps, 0))
    const rejectedRps = newConnRps - accepted
    // Rejected clients keep retrying: they rejoin the reconnect pool, which is
    // what makes a storm self-sustaining until capacity frees up.
    pending += rejectedRps * dtS
    conns = Math.max(Math.min(conns + (accepted - disconnectRps) * dtS, capacity), 0)
    rt.state['conns'] = conns
    rt.state['pendingReconnects'] = pending

    // Message plane: fan-out delivery load driven by connection count.
    const msgRps = conns * p.msgsPerSecPerConn + msgIntentRps
    const serviceS = (p.serviceTimeMs / 1000) * rt.latencyMult
    const servers = rt.instances * rt.aliveFraction * 50 // I/O-bound: high concurrency per instance
    const wait = sakasegawaWaitS(msgRps, servers, serviceS)
    rt.localDist = capacity > 0 ? exponentialDist(serviceS + wait) : ZERO_DIST
    rt.util = Math.max(capacity > 0 ? conns / capacity : 10, Math.min(utilization(msgRps, servers, serviceS), 10))

    const totalIn = newConnRps + msgIntentRps
    const acceptFrac = totalIn > 0 ? (accepted + msgIntentRps) / totalIn : 1
    for (const [classId, rate] of rt.inRates) {
      const served = rate * Math.min(acceptFrac, 1)
      rt.served.set(classId, served)
      if (rejectedRps > 0 && ctx.classes.get(classId)?.kind === 'stream')
        rt.dropped.set(classId, rate * (1 - Math.min(acceptFrac, 1)))
      for (const edge of ctx.outEdges(classId)) ctx.emit(edge, classId, served * edge.callsPerRequest)
    }

    rt.state['metric:conns'] = conns
    rt.state['metric:connUtil'] = capacity > 0 ? conns / capacity : 10
    rt.state['metric:reconnectRps'] = reconnectRps
    rt.costRateUsdPerS = (rt.instances * p.costPerInstanceMo) / SECONDS_PER_MONTH
  },

  compose(_rt, _classId, local, children) {
    return composeDefault(local, children)
  },
}
