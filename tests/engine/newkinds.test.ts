import { describe, expect, it } from 'vitest'
import { SimEngine } from '../../src/engine/engine'
import { evaluateScorecard } from '../../src/engine/slo'
import {
  authNode,
  constantClass,
  edge,
  graph,
  problem,
  pubsubNode,
  queueNode,
  schedulerNode,
  serviceNode,
  sourceNode,
  sqlNode,
  streamNode,
  thirdPartyNode,
} from '../helpers'

describe('pubsub topic', () => {
  it('delivers the full published rate to every subscription independently', () => {
    const g = graph(
      [sourceNode(), pubsubNode('topic'), serviceNode('a'), serviceNode('b')],
      [edge('src', 'topic'), edge('topic', 'a'), edge('topic', 'b')],
    )
    const engine = new SimEngine(g, problem({ requestClasses: [constantClass('read', 100)] }))
    engine.run()
    const at = engine.tickIndex - 1
    // Each subscription consumes the FULL 100 rps stream — not a 50/50 split.
    expect(engine.metrics.at('n.a.in', at)).toBeCloseTo(100, 0)
    expect(engine.metrics.at('n.b.in', at)).toBeCloseTo(100, 0)
    expect(engine.metrics.at('n.topic.lagS', at)).toBeLessThan(0.1)
  })

  it('a heavy subscription lags while the light one keeps up, and queueLag sees the worst', () => {
    const g = graph(
      [sourceNode(), { ...pubsubNode('topic'), role: 'fan' }, serviceNode('light'), serviceNode('heavy', { instances: 50 })],
      [
        edge('src', 'topic'),
        edge('topic', 'light'),
        // 10 units of consumer work per published message: fan-out writes.
        edge('topic', 'heavy', { callsPerRequest: 10 }),
      ],
    )
    const engine = new SimEngine(
      g,
      problem({
        requestClasses: [constantClass('read', 100)],
        slos: [{ kind: 'queueLag', role: 'fan', maxS: 1 }],
      }),
    )
    engine.run()
    const at = engine.tickIndex - 1
    const lightLag = engine.metrics.at('e.topic->light.lagS', at)
    const heavyLag = engine.metrics.at('e.topic->heavy.lagS', at)
    expect(lightLag).toBeLessThan(0.1)
    expect(heavyLag).toBeGreaterThan(10) // (1000 - 400 drain) rps backlog over 60s
    expect(engine.metrics.at('n.topic.lagS', at)).toBeCloseTo(heavyLag, 1)

    const card = evaluateScorecard(engine)
    const lag = card.results.find((r) => r.slo.kind === 'queueLag')!
    expect(lag.pass).toBe(false)
    expect(lag.measured).toBeGreaterThan(10)
  })
})

describe('third-party API', () => {
  it('its steady error rate counts against availability', () => {
    const g = graph([sourceNode(), thirdPartyNode('pay', { errorPct: 10 })], [edge('src', 'pay')])
    const engine = new SimEngine(
      g,
      problem({ requestClasses: [constantClass('read', 100)], slos: [{ kind: 'availability', minPct: 99 }] }),
    )
    engine.run()
    const card = evaluateScorecard(engine)
    const avail = card.results.find((r) => r.slo.kind === 'availability')!
    expect(avail.pass).toBe(false)
    expect(avail.measured).toBeCloseTo(90, 0)
  })

  it('rejects traffic beyond its rate limit', () => {
    const g = graph([sourceNode(), thirdPartyNode('geo', { rateLimitRps: 50 })], [edge('src', 'geo')])
    const engine = new SimEngine(g, problem({ requestClasses: [constantClass('read', 100)] }))
    engine.run()
    const at = engine.tickIndex - 1
    expect(engine.metrics.at('n.geo.dropped', at)).toBeCloseTo(50, 0)
    expect(engine.metrics.at('n.geo.limited', at)).toBeCloseTo(50, 0)
  })

  it('an in-edge circuit breaker opens against a failing provider', () => {
    const g = graph(
      [sourceNode(), serviceNode('svc', { instances: 10 }), thirdPartyNode('push', { errorPct: 100 })],
      [
        edge('src', 'svc'),
        edge('svc', 'push', { breaker: { errorThreshold: 0.5, openDurationS: 30, probeRate: 0.05 } }),
      ],
    )
    const engine = new SimEngine(g, problem({ requestClasses: [constantClass('read', 100)] }))
    engine.run()
    expect(engine.metrics.at('e.svc->push.breaker', Math.round(10 / 0.1))).toBe(1)
  })
})

describe('auth service', () => {
  it('a hotter token cache lowers the median verify latency', () => {
    const mk = (tokenCacheHit: number) => {
      const g = graph([sourceNode(), authNode('auth', { tokenCacheHit })], [edge('src', 'auth')])
      const engine = new SimEngine(g, problem({ requestClasses: [constantClass('read', 100)] }))
      engine.run()
      return engine.metrics.at('n.auth.p50ms', engine.tickIndex - 1)
    }
    const hot = mk(0.95)
    const cold = mk(0)
    expect(hot).toBeLessThan(cold / 3)
    expect(cold).toBeGreaterThan(3) // full 8ms verify, exponential p50 ~5.5ms
  })
})

describe('scheduler', () => {
  it('emits bursts on schedule that add to the class load and count as offered', () => {
    const g = graph(
      [sourceNode(), schedulerNode('cron', { everyS: 20, burstRps: 300, burstDurationS: 5 }), serviceNode('svc', { instances: 20 })],
      [edge('src', 'svc'), edge('cron', 'svc')],
    )
    const engine = new SimEngine(g, problem({ requestClasses: [constantClass('read', 100)] }))
    engine.run()
    const inAt = (tS: number) => engine.metrics.at('n.svc.in', Math.round(tS / 0.1))
    expect(inAt(2)).toBeCloseTo(400, 0) // burst riding on 100 rps of user traffic
    expect(inAt(10)).toBeCloseTo(100, 0) // between bursts
    expect(inAt(22)).toBeCloseTo(400, 0) // next period
    expect(engine.metrics.at('c.read.offered', Math.round(2 / 0.1))).toBeCloseTo(400, 0)
  })

  it('rejects a scheduler that names an unknown request class', () => {
    const g = graph(
      [sourceNode(), schedulerNode('cron', { classId: 'nope' }), serviceNode('svc')],
      [edge('src', 'svc'), edge('cron', 'svc')],
    )
    expect(() => new SimEngine(g, problem())).toThrowError(/unknown request class/)
  })
})

describe('stream processor', () => {
  it('throughput caps at workers / per-event time', () => {
    const g = graph(
      [sourceNode(), streamNode('sp', { workers: 2, perEventMs: 10, windowS: 0 })],
      [edge('src', 'sp')],
    )
    const engine = new SimEngine(
      g,
      problem({ requestClasses: [constantClass('events', 400, { kind: 'write' })] }),
    )
    engine.run()
    const at = engine.tickIndex - 1
    expect(engine.metrics.at('n.sp.util', at)).toBeGreaterThanOrEqual(1)
    expect(engine.metrics.at('n.sp.served', at)).toBeLessThanOrEqual(210) // 2 / 10ms = 200 rps
  })

  it('the batch window adds latency through a queue -> streamproc -> sql chain', () => {
    const mk = (windowS: number) => {
      const g = graph(
        [sourceNode(), queueNode('q'), streamNode('sp', { windowS }), sqlNode('db')],
        [edge('src', 'q'), edge('q', 'sp'), edge('sp', 'db')],
      )
      const engine = new SimEngine(
        g,
        problem({ requestClasses: [constantClass('write', 100, { kind: 'write' })] }),
      )
      engine.run()
      return engine.metrics.at('c.write.p50ms', engine.tickIndex - 1)
    }
    const windowed = mk(2)
    const bare = mk(0)
    expect(windowed).toBeGreaterThan(700) // ~1s window midpoint dominates
    expect(bare).toBeLessThan(200)
    expect(windowed).toBeGreaterThan(bare + 500)
  })
})
