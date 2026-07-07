import { describe, expect, it } from 'vitest'
import { SimEngine } from '../../src/engine/engine'
import { cacheNode, constantClass, edge, graph, nosqlNode, problem, sourceNode, sqlNode } from '../helpers'

/** Dataset growth, memory pressure, and derived cache hit ratios. */
describe('data growth', () => {
  it('dataGB integrates stored writes (1000 wps x 10KB x 100s ~ +1GB)', () => {
    const eng = new SimEngine(
      graph([sourceNode('src'), sqlNode('db')], [edge('src', 'db')]),
      problem({
        durationS: 100,
        initialDataGB: 2,
        requestClasses: [
          constantClass('w', 1000, { kind: 'write', payloadKB: 10 }),
          constantClass('r', 200, { writesStoreKB: 5 }), // reads can opt in explicitly
        ],
      }),
    )
    eng.run()
    // 2 initial + 1000x10KB/s = 1.0 GB + 200x5KB/s = 0.1 GB over 100s.
    expect(eng.metrics.at('n.db.dataGB', eng.totalTicks - 1)).toBeCloseTo(3.1, 1)
    // Reads without writesStoreKB store nothing: same run minus the opt-in.
    const noOptIn = new SimEngine(
      graph([sourceNode('src'), sqlNode('db')], [edge('src', 'db')]),
      problem({
        durationS: 100,
        initialDataGB: 2,
        requestClasses: [constantClass('w', 1000, { kind: 'write', payloadKB: 10 }), constantClass('r', 200)],
      }),
    )
    noOptIn.run()
    expect(noOptIn.metrics.at('n.db.dataGB', noOptIn.totalTicks - 1)).toBeCloseTo(3.0, 1)
  })

  it('sql memory pressure multiplies read service time and utilization', () => {
    const build = (memoryGB: number | undefined) =>
      new SimEngine(
        graph([sourceNode('src'), sqlNode('db', memoryGB === undefined ? {} : { memoryGB, hotDataFraction: 0.2 })], [edge('src', 'db')]),
        problem({ durationS: 30, initialDataGB: 100, requestClasses: [constantClass('r', 500)] }),
      )
    const cold = build(undefined)
    // hot set 20GB vs 4GB per node -> fitRatio 0.2 -> read mult 1 + 3x0.8 = 3.4
    const hot = build(4)
    cold.run()
    hot.run()
    const tick = cold.totalTicks - 1
    expect(hot.metrics.at('n.db.util', tick)).toBeGreaterThan(cold.metrics.at('n.db.util', tick) * 3)
    expect(hot.metrics.at('n.db.util', tick)).toBeLessThan(cold.metrics.at('n.db.util', tick) * 4)
    expect(hot.metrics.at('n.db.p99ms', tick)).toBeGreaterThan(cold.metrics.at('n.db.p99ms', tick) * 2.5)
  })

  it('nosql memory pressure raises utilization once the hot set spills', () => {
    const build = (over: object) =>
      new SimEngine(
        graph([sourceNode('src'), nosqlNode('kv', over)], [edge('src', 'kv')]),
        problem({ durationS: 30, initialDataGB: 100, requestClasses: [constantClass('r', 2000)] }),
      )
    const cold = build({})
    // hot set 20GB vs 0.1GB x 10 shards = 1GB -> fit 0.05 -> mult ~3.85
    const hot = build({ memoryGB: 0.1, hotDataFraction: 0.2 })
    cold.run()
    hot.run()
    const tick = cold.totalTicks - 1
    expect(hot.metrics.at('n.kv.util', tick)).toBeGreaterThan(cold.metrics.at('n.kv.util', tick) * 3)
  })

  it('fixed mode: hit ratio stays exactly the configured constant', () => {
    const eng = new SimEngine(
      graph([sourceNode('src'), cacheNode('c1'), sqlNode('db')], [edge('src', 'c1'), edge('c1', 'db')]),
      problem({ durationS: 60, initialDataGB: 50, requestClasses: [constantClass('r', 1000)] }),
    )
    eng.run()
    expect(eng.metrics.at('n.c1.hitRatio', 10)).toBeCloseTo(0.9, 6)
    expect(eng.metrics.at('n.c1.hitRatio', eng.totalTicks - 1)).toBeCloseTo(0.9, 6)
  })

  it('derived mode: hit ratio erodes as the store grows, raising DB load', () => {
    const eng = new SimEngine(
      graph(
        [
          sourceNode('src'),
          cacheNode('c1', { hitRatioMode: 'derived', memoryGB: 1, instances: 1 }),
          sqlNode('db', { hotDataFraction: 0.5 }),
        ],
        [edge('src', 'c1'), edge('c1', 'db')],
      ),
      problem({
        durationS: 300,
        initialDataGB: 4, // hot 2GB vs 1GB cache -> coverage 0.5 -> hit ~0.59
        requestClasses: [
          constantClass('r', 1000),
          constantClass('w', 100, { kind: 'write', writesStoreKB: 1000 }), // +0.1 GB/s
        ],
      }),
    )
    eng.run()
    const early = eng.metrics.at('n.c1.hitRatio', 50)
    const late = eng.metrics.at('n.c1.hitRatio', eng.totalTicks - 1)
    expect(early).toBeGreaterThan(0.55)
    expect(late).toBeLessThan(0.25)
    // The misses that no longer hit the cache land on the database.
    expect(eng.metrics.at('n.db.in', eng.totalTicks - 1)).toBeGreaterThan(eng.metrics.at('n.db.in', 50) * 1.3)
  })

  it('derived mode: flush still zeroes warmth and recovers toward the derived target', () => {
    const eng = new SimEngine(
      graph(
        [
          sourceNode('src'),
          cacheNode('c1', { hitRatioMode: 'derived', memoryGB: 1, instances: 1, warmupS: 30 }),
          sqlNode('db', { hotDataFraction: 0.5 }),
        ],
        [edge('src', 'c1'), edge('c1', 'db')],
      ),
      problem({
        durationS: 120,
        initialDataGB: 4,
        requestClasses: [constantClass('r', 1000)],
        events: [{ atS: 50, type: 'cacheFlush', target: { kind: 'cache' } }],
      }),
    )
    eng.run()
    const before = eng.metrics.at('n.c1.hitRatio', 495)
    const justAfter = eng.metrics.at('n.c1.hitRatio', 502)
    const recovered = eng.metrics.at('n.c1.hitRatio', 1150)
    expect(before).toBeGreaterThan(0.55)
    expect(justAfter).toBeLessThan(before * 0.15)
    expect(recovered).toBeGreaterThan(before * 0.9)
  })
})
