import { describe, expect, it } from 'vitest'
import { SimEngine } from '../../src/engine/engine'
import type { SimEvent } from '../../src/engine/types'
import { cacheNode, constantClass, edge, graph, problem, sourceNode, sqlNode } from '../helpers'

/** SQL horizontal sharding and cache key-hashing behavior. */
describe('sharding', () => {
  const writes = (rps: number) => [constantClass('w', rps, { kind: 'write', payloadKB: 0 })]

  it('4 shards with a uniform key quarter the hot-shard utilization', () => {
    const build = (over: object) =>
      new SimEngine(
        graph([sourceNode('src'), sqlNode('db', over)], [edge('src', 'db')]),
        problem({ durationS: 30, requestClasses: writes(6000) }),
      )
    const one = build({})
    const four = build({ shards: 4, shardKeySkew: 0 })
    one.run()
    four.run()
    const tick = one.totalTicks - 1
    const ratio = four.metrics.at('n.db.util', tick) / one.metrics.at('n.db.util', tick)
    expect(ratio).toBeGreaterThan(0.22)
    expect(ratio).toBeLessThan(0.28)
  })

  it('a pathological key saturates the hot shard despite 4x nominal capacity', () => {
    // Per-shard capacity is pool 50 / 5ms = 10k rps; 12k total would fit in
    // 4 uniform shards easily, but skew 1 lands everything on one shard.
    const build = (skew: number) =>
      new SimEngine(
        graph([sourceNode('src'), sqlNode('db', { shards: 4, shardKeySkew: skew })], [edge('src', 'db')]),
        problem({ durationS: 30, requestClasses: writes(12_000) }),
      )
    const uniform = build(0)
    const skewed = build(1)
    uniform.run()
    skewed.run()
    const tick = uniform.totalTicks - 1
    expect(uniform.metrics.at('n.db.util', tick)).toBeLessThan(0.5)
    expect(uniform.metrics.at('n.db.dropped', tick)).toBe(0)
    expect(skewed.metrics.at('n.db.util', tick)).toBeGreaterThanOrEqual(1)
    expect(skewed.metrics.at('n.db.dropped', tick)).toBeGreaterThan(0)
  })

  it('sharding partitions the hot set and relieves memory pressure', () => {
    // Hot set 20GB vs 5GB per node: unsharded pays mult 1 + 3x0.75; four
    // shards hold 5GB slices each -> fully in memory, mult 1 — on top of the
    // 4x capacity, so utilization falls by far more than 4x.
    const build = (over: object) =>
      new SimEngine(
        graph([sourceNode('src'), sqlNode('db', { memoryGB: 5, hotDataFraction: 0.2, ...over })], [edge('src', 'db')]),
        problem({ durationS: 30, initialDataGB: 100, requestClasses: [constantClass('r', 500)] }),
      )
    const one = build({})
    const four = build({ shards: 4, shardKeySkew: 0 })
    one.run()
    four.run()
    const tick = one.totalTicks - 1
    expect(four.metrics.at('n.db.util', tick)).toBeLessThan(one.metrics.at('n.db.util', tick) / 8)
    expect(four.metrics.at('n.db.p99ms', tick)).toBeLessThan(one.metrics.at('n.db.p99ms', tick))
  })

  it('shards=1 with sharding params present matches the defaults exactly', () => {
    const build = (over: object) =>
      new SimEngine(
        graph([sourceNode('src'), sqlNode('db', over)], [edge('src', 'db')]),
        problem({
          durationS: 30,
          requestClasses: [constantClass('r', 3000), constantClass('w', 800, { kind: 'write' })],
        }),
      )
    const bare = build({})
    // shardKeySkew is irrelevant at shards=1: everything is the "hot" shard.
    const explicit = build({ shards: 1, shardKeySkew: 0.9 })
    bare.run()
    explicit.run()
    for (const tick of [50, 150, 299]) {
      expect(explicit.metrics.at('n.db.util', tick)).toBe(bare.metrics.at('n.db.util', tick))
      expect(explicit.metrics.at('n.db.p99ms', tick)).toBe(bare.metrics.at('n.db.p99ms', tick))
    }
  })
})

describe('cache key hashing', () => {
  const killQuarter: SimEvent[] = [
    { atS: 20, type: 'killInstances', target: { nodeId: 'c' }, fraction: 0.25, durationS: 60 },
  ]
  const build = (over: object) =>
    new SimEngine(
      graph([sourceNode('src'), cacheNode('c', { instances: 4, warmupS: 30, ...over }), sqlNode('db')], [edge('src', 'c'), edge('c', 'db')]),
      problem({ durationS: 90, requestClasses: [constantClass('r', 1000)], events: killQuarter }),
    )
  const at = (eng: SimEngine, tS: number) => eng.metrics.at('n.c.hitRatio', Math.round(tS / 0.1))

  it('consistent hashing rewarms only the lost share, then recovers while still degraded', () => {
    const eng = build({})
    eng.run()
    expect(at(eng, 19)).toBeGreaterThan(0.88) // warm before the kill
    const dip = at(eng, 20.4)
    expect(dip).toBeGreaterThan(0.6) // ~0.9 x 0.75, not a cold start
    expect(dip).toBeLessThan(0.72)
    expect(at(eng, 55)).toBeGreaterThan(0.85) // rewarmed though instances are still dead
  })

  it('modulo hashing cold-starts the whole cache on the same loss', () => {
    const eng = build({ hashing: 'modulo' })
    eng.run()
    expect(at(eng, 20.4)).toBeLessThan(0.15) // ~0.9 x 0.1
    expect(at(eng, 55)).toBeGreaterThan(0.8) // same warm-up recovery applies
  })
})
