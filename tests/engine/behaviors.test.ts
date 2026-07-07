import { describe, expect, it } from 'vitest'
import { SimEngine } from '../../src/engine/engine'
import {
  cacheNode,
  constantClass,
  edge,
  gatewayNode,
  graph,
  lbNode,
  nosqlNode,
  problem,
  queueNode,
  serviceNode,
  sourceNode,
  sqlNode,
  wsNode,
} from '../helpers'

describe('cache', () => {
  it('forwards only misses downstream when warm', () => {
    const g = graph(
      [sourceNode('s'), cacheNode('c', { hitRatio: 0.9 }), serviceNode('db')],
      [edge('s', 'c'), edge('c', 'db')],
    )
    const eng = new SimEngine(g, problem({ requestClasses: [constantClass('read', 1000)] }))
    eng.run(100)
    expect(eng.metrics.at('n.db.in', 99)).toBeCloseTo(100, -1) // 10% of 1000
    expect(eng.metrics.at('c.read.p50ms', 99)).toBeLessThan(10) // mostly hits
  })

  it('cacheFlush without coalescing melts an underprovisioned DB; coalescing saves it', () => {
    const mk = (coalescing: boolean) => {
      const g = graph(
        [
          sourceNode('s'),
          cacheNode('c', { hitRatio: 0.9, warmupS: 60, requestCoalescing: coalescing, hotKeySkew: 0.8 }),
          // DB capacity 2*10/0.01=200 rps: fine for 100 rps of misses, dead for 1000+.
          serviceNode('db', { serviceTimeMs: 100, queueLimit: 500 }),
        ],
        [edge('s', 'c'), edge('c', 'db')],
      )
      const eng = new SimEngine(
        g,
        problem({
          durationS: 120,
          requestClasses: [constantClass('read', 1000)],
          events: [{ atS: 30, type: 'cacheFlush', target: { kind: 'cache' } }],
        }),
      )
      eng.run()
      return eng
    }
    const herd = mk(false)
    const calm = mk(true)
    // Right after the flush every request misses; without coalescing the herd
    // amplifies downstream demand beyond even that.
    const herdDbIn = herd.metrics.at('n.db.in', 320) // t=32
    const calmDbIn = calm.metrics.at('n.db.in', 320)
    expect(herdDbIn).toBeGreaterThan(calmDbIn * 1.2)
    // The herd run drops requests at the DB.
    let herdDrops = 0
    let calmDrops = 0
    for (let i = 300; i < 600; i++) {
      herdDrops += herd.metrics.at('n.db.dropped', i)
      calmDrops += calm.metrics.at('n.db.dropped', i)
    }
    expect(herdDrops).toBeGreaterThan(calmDrops)
    // Warmth recovers: near the end the DB load is back to ~miss rate.
    expect(herd.metrics.at('n.db.in', 1150)).toBeLessThan(250)
  })
})

describe('retry storm and circuit breaker', () => {
  const slowProblem = (withBreaker: boolean) => {
    const g = graph(
      [sourceNode('s'), serviceNode('app', { instances: 4 }), serviceNode('dep', { serviceTimeMs: 100, queueLimit: 2000 })],
      [
        edge('s', 'app'),
        edge('app', 'dep', {
          timeoutMs: 300,
          retry: { maxAttempts: 3, backoffMs: 200 },
          ...(withBreaker ? { breaker: { errorThreshold: 0.3, openDurationS: 5, probeRate: 0.1 } } : {}),
        }),
      ],
    )
    // dep capacity = 2*10/0.1 = 200; latency injection makes it time out.
    return new SimEngine(
      g,
      problem({
        durationS: 60,
        requestClasses: [constantClass('read', 180)],
        events: [{ atS: 10, type: 'latencyMultiplier', target: { nodeId: 'dep' }, factor: 10, durationS: 20 }],
      }),
    )
  }

  it('timeouts amplify offered load on the edge', () => {
    const eng = slowProblem(false)
    eng.run()
    // During the injection, retries add load on top of the base 180 rps.
    const edgeRps = eng.metrics.at('e.app->dep.rps', 150) // t=15
    expect(edgeRps).toBeGreaterThan(200)
    let retries = 0
    for (let i = 100; i < 300; i++) retries += eng.metrics.at('e.app->dep.retries', i)
    expect(retries).toBeGreaterThan(0)
  })

  it('a circuit breaker caps the amplification', () => {
    const without = slowProblem(false)
    const withB = slowProblem(true)
    without.run()
    withB.run()
    let loadWithout = 0
    let loadWith = 0
    for (let i = 110; i < 290; i++) {
      loadWithout += without.metrics.at('e.app->dep.rps', i)
      loadWith += withB.metrics.at('e.app->dep.rps', i)
    }
    expect(loadWith).toBeLessThan(loadWithout * 0.7)
    // Breaker actually opened at some point.
    let opened = false
    for (let i = 100; i < 300; i++) if (withB.metrics.at('e.app->dep.breaker', i) === 1) opened = true
    expect(opened).toBe(true)
  })
})

describe('load balancer', () => {
  it('splits traffic across healthy targets and reroutes after health checks', () => {
    const g = graph(
      [sourceNode('s'), lbNode('lb', { healthCheckIntervalS: 7 }), serviceNode('a'), serviceNode('b')],
      [edge('s', 'lb'), edge('lb', 'a'), edge('lb', 'b')],
    )
    const eng = new SimEngine(
      g,
      problem({
        durationS: 60,
        requestClasses: [constantClass('read', 200)],
        events: [{ atS: 20, type: 'killNode', target: { nodeId: 'a' }, durationS: 20 }],
      }),
    )
    eng.run()
    // Before the kill: ~50/50.
    expect(eng.metrics.at('n.a.in', 100)).toBeCloseTo(100, -1)
    expect(eng.metrics.at('n.b.in', 100)).toBeCloseTo(100, -1)
    // Right after the kill, before the next health check: traffic still goes to a and dies.
    let earlyDrops = 0
    for (let i = 200; i < 250; i++) earlyDrops += eng.metrics.at('n.a.dropped', i)
    expect(earlyDrops).toBeGreaterThan(0)
    // After the health check notices: everything goes to b.
    expect(eng.metrics.at('n.b.in', 300)).toBeCloseTo(200, -1) // t=30
    expect(eng.metrics.at('n.a.in', 300)).toBeCloseTo(0, 0)
    // After recovery + health check: split returns.
    expect(eng.metrics.at('n.a.in', 500)).toBeGreaterThan(50) // t=50
  })

  it('a killed single LB blackholes everything behind it', () => {
    const g = graph(
      [sourceNode('s'), lbNode('lb'), serviceNode('a')],
      [edge('s', 'lb'), edge('lb', 'a')],
    )
    const eng = new SimEngine(
      g,
      problem({
        durationS: 30,
        requestClasses: [constantClass('read', 100)],
        events: [{ atS: 10, type: 'killNode', target: { nodeId: 'lb' }, durationS: 10 }],
      }),
    )
    eng.run()
    expect(eng.metrics.at('c.read.success', 150)).toBeLessThan(0.05)
    expect(eng.metrics.at('c.read.success', 280)).toBeCloseTo(1, 3)
  })
})

describe('gateway rate limiter', () => {
  it('rejects traffic over the limit as availability failures', () => {
    const g = graph(
      [sourceNode('s'), gatewayNode('gw', { rateLimitRps: 500, burst: 50 }), serviceNode('app')],
      [edge('s', 'gw'), edge('gw', 'app')],
    )
    const eng = new SimEngine(g, problem({ requestClasses: [constantClass('read', 800)] }))
    eng.run(200)
    expect(eng.metrics.at('n.app.in', 199)).toBeLessThan(550)
    expect(eng.metrics.at('c.read.success', 199)).toBeLessThan(0.7) // ~300/800 rejected
    expect(eng.metrics.at('n.gw.limited', 199)).toBeGreaterThan(200)
  })
})

describe('sql database', () => {
  it('pool exhaustion is a latency cliff', () => {
    // pool 20, S=5ms -> capacity 4000 rps per node side.
    const mk = (rps: number) => {
      const g = graph(
        [sourceNode('s'), sqlNode('db', { connectionPool: 20, replicas: 0, serviceTimeMs: 5 })],
        [edge('s', 'db')],
      )
      const eng = new SimEngine(g, problem({ requestClasses: [constantClass('read', rps)] }))
      eng.run(100)
      return eng.metrics.at('c.read.p99ms', 99)
    }
    const relaxed = mk(1000)
    const nearCliff = mk(3900)
    expect(nearCliff).toBeGreaterThan(relaxed * 2)
  })

  it('primary kill fails writes during failover, then a replica promotes', () => {
    const g = graph(
      [sourceNode('s'), sqlNode('db', { replicas: 2, failoverS: 15 })],
      [edge('s', 'db')],
    )
    const eng = new SimEngine(
      g,
      problem({
        durationS: 90,
        requestClasses: [
          constantClass('read', 500),
          constantClass('write', 100, { kind: 'write' }),
        ],
        events: [{ atS: 20, type: 'killInstances', target: { nodeId: 'db' }, fraction: 0.34, durationS: 60 }],
      }),
    )
    eng.run()
    // t=25: failing over -> writes drop.
    expect(eng.metrics.at('c.write.success', 250)).toBeLessThan(0.1)
    // t=45: promoted -> writes flow again.
    expect(eng.metrics.at('c.write.success', 450)).toBeGreaterThan(0.9)
    // Reads keep flowing throughout (replicas serve them).
    expect(eng.metrics.at('c.read.success', 250)).toBeGreaterThan(0.5)
  })
})

describe('nosql hot shard', () => {
  it('skew wrecks p99 even when aggregate capacity looks fine', () => {
    const mk = (hotShardFraction: number) => {
      const g = graph(
        [sourceNode('s'), nosqlNode('kv', { shards: 10, perShardRps: 1000, hotShardFraction })],
        [edge('s', 'kv')],
      )
      // 5000 rps into nominal 10k rps capacity.
      const eng = new SimEngine(g, problem({ requestClasses: [constantClass('read', 5000)] }))
      eng.run(100)
      return eng.metrics.at('c.read.p99ms', 99)
    }
    const uniform = mk(0.1) // even spread: each shard at 50%
    const skewed = mk(0.19) // hot shard at 95%
    expect(skewed).toBeGreaterThan(uniform * 1.5)
  })
})

describe('message queue', () => {
  it('slow consumers grow depth and lag; fast consumers keep up', () => {
    const mk = (consumers: number) => {
      const g = graph(
        [sourceNode('s'), queueNode('q', { consumers, consumerServiceTimeMs: 50, consumerConcurrency: 1 }), serviceNode('worker')],
        [edge('s', 'q'), edge('q', 'worker')],
      )
      const cls = constantClass('job', 100, { kind: 'write', asyncAfterEnqueue: true })
      const eng = new SimEngine(g, problem({ durationS: 60, requestClasses: [cls] }))
      eng.run()
      return eng
    }
    const slow = mk(2) // drain capacity 40 rps < 100 rps in
    const fast = mk(8) // drain capacity 160 rps
    expect(slow.metrics.at('n.q.lagS', 590)).toBeGreaterThan(5)
    expect(fast.metrics.at('n.q.lagS', 590)).toBeLessThan(0.5)
    // Async class: client latency is just the ack, even when consumers lag.
    expect(slow.metrics.at('c.job.p99ms', 590)).toBeLessThan(50)
  })

  it('drop backpressure sheds when the queue fills', () => {
    const g = graph(
      [sourceNode('s'), queueNode('q', { maxDepth: 100, consumers: 1, consumerServiceTimeMs: 100, consumerConcurrency: 1, backpressure: 'drop' })],
      [edge('s', 'q')],
    )
    const cls = constantClass('job', 200, { kind: 'write', asyncAfterEnqueue: true })
    const eng = new SimEngine(g, problem({ durationS: 30, requestClasses: [cls] }))
    eng.run()
    expect(eng.metrics.at('n.q.depth', 290)).toBeLessThanOrEqual(101)
    expect(eng.metrics.at('c.job.success', 290)).toBeLessThan(0.2) // 10/200 drain
    expect(eng.metrics.at('n.q.dlq', 290)).toBeGreaterThan(0)
  })
})

describe('autoscaling', () => {
  it('scales instances up under load after the delay, respecting max', () => {
    const g = graph(
      [
        sourceNode('s'),
        serviceNode('app', {
          instances: 2,
          serviceTimeMs: 100,
          queueLimit: 100_000,
          autoscale: { targetUtil: 0.6, min: 2, max: 20, scaleUpDelayS: 5, scaleDownDelayS: 30 },
        }),
      ],
      [edge('s', 'app')],
    )
    // 2x10/0.1 = 200 rps capacity; offer 500 -> needs ~8+ instances.
    const eng = new SimEngine(g, problem({ durationS: 120, requestClasses: [constantClass('read', 500)] }))
    eng.run()
    expect(eng.metrics.at('n.app.instances', 30)).toBe(2) // before delay
    expect(eng.metrics.at('n.app.instances', 1190)).toBeGreaterThanOrEqual(8)
    expect(eng.metrics.at('n.app.instances', 1190)).toBeLessThanOrEqual(20)
    // Latency recovered vs the pre-scale overload (t=4: backlogged on 2 instances).
    expect(eng.metrics.at('c.read.p99ms', 1190)).toBeLessThan(eng.metrics.at('c.read.p99ms', 40))
  })
})

describe('websocket gateway', () => {
  it('builds connections toward steady state and storms on instance kill', () => {
    const g = graph(
      [sourceNode('s'), wsNode('ws', { instances: 4, maxConnsPerInstance: 10_000, avgSessionS: 300 })],
      [edge('s', 'ws')],
    )
    // 100 new conns/s * 300s sessions -> 30k steady conns (75% of 40k capacity).
    const cls = constantClass('connect', 100, { kind: 'stream' })
    const eng = new SimEngine(
      g,
      problem({
        durationS: 600,
        requestClasses: [cls],
        events: [{ atS: 400, type: 'killInstances', target: { nodeId: 'ws' }, fraction: 0.5, durationS: 100 }],
      }),
    )
    eng.run()
    const connsBefore = eng.metrics.at('n.ws.conns', 3990) // t=399
    expect(connsBefore).toBeGreaterThan(15_000)
    // Kill halves capacity to 20k: overflow disconnects and reconnect storm begins.
    let storm = 0
    for (let i = 4000; i < 4300; i++) storm = Math.max(storm, eng.metrics.at('n.ws.reconnectRps', i))
    expect(storm).toBeGreaterThan(100) // reconnects alone exceed organic connect rate
  })
})
