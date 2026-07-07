import { describe, expect, it } from 'vitest'
import { SimEngine } from '../../src/engine/engine'
import { evaluateScorecard } from '../../src/engine/slo'
import type { Slo } from '../../src/engine/types'
import { constantClass, edge, graph, nosqlNode, problem, serviceNode, sourceNode, sqlNode } from '../helpers'

const rwClasses = [constantClass('read', 300), constantClass('write', 100, { kind: 'write' })]

function sqlEngine(over: Parameters<typeof sqlNode>[1] = {}, slos: Slo[] = []) {
  const design = graph([sourceNode(), sqlNode('db', { replicas: 2, connectionPool: 5, serviceTimeMs: 5, ...over })], [edge('src', 'db')])
  return new SimEngine(design, problem({ requestClasses: rwClasses, slos, durationS: 60 }))
}

describe('sql read routing & staleness', () => {
  it('readFrom primary: zero staleness, hotter primary', () => {
    const primary = sqlEngine({ readFrom: 'primary' })
    const replicas = sqlEngine({ readFrom: 'replicas' })
    primary.run(200)
    replicas.run(200)
    expect(primary.metrics.at('n.db.stalenessS', 190)).toBe(0)
    expect(replicas.metrics.at('n.db.stalenessS', 190)).toBeGreaterThan(0)
    // All reads land on the primary: its utilization must be higher.
    expect(primary.metrics.at('n.db.util', 190)).toBeGreaterThan(replicas.metrics.at('n.db.util', 190) * 1.5)
  })

  it('staleness = replication lag x replica read share', () => {
    const eng = sqlEngine({ readFrom: 'replicas', readsFromReplicas: 0.8 })
    eng.run(200)
    const lag = eng.metrics.at('n.db.replicationLagS', 190)
    const staleness = eng.metrics.at('n.db.stalenessS', 190)
    expect(lag).toBeGreaterThan(0)
    expect(staleness).toBeCloseTo(lag * 0.8, 5)
  })
})

describe('nosql quorums', () => {
  function nosqlEngine(over: Parameters<typeof nosqlNode>[1] = {}, events: Parameters<typeof problem>[0]['events'] = undefined) {
    const design = graph([sourceNode(), nosqlNode('kv', { replicationFactor: 3, ...over })], [edge('src', 'kv')])
    return new SimEngine(design, problem({ requestClasses: rwClasses, durationS: 60, ...(events ? { events } : {}) }))
  }

  it('R+W > RF reads are strong; otherwise the eventual window applies', () => {
    const eventual = nosqlEngine({ readQuorum: 1, writeQuorum: 1, inconsistencyWindowS: 2 })
    const strong = nosqlEngine({ readQuorum: 2, writeQuorum: 2, inconsistencyWindowS: 2 })
    eventual.run(50)
    strong.run(50)
    expect(eventual.metrics.at('n.kv.stalenessS', 40)).toBeCloseTo(2, 5)
    expect(strong.metrics.at('n.kv.stalenessS', 40)).toBe(0)
  })

  it('read latency grows with the read quorum', () => {
    const r1 = nosqlEngine({ readQuorum: 1 })
    const r3 = nosqlEngine({ readQuorum: 3 })
    r1.run(50)
    r3.run(50)
    expect(r3.metrics.at('n.kv.p50ms', 40)).toBeGreaterThan(r1.metrics.at('n.kv.p50ms', 40) * 1.4)
  })

  it('full-RF read quorum fails for key ranges that lost a copy', () => {
    const killHalf = [{ atS: 2, type: 'killInstances' as const, target: { kind: 'nosql' as const }, fraction: 0.5, durationS: 30 }]
    const strict = nosqlEngine({ replicationFactor: 2, readQuorum: 2, writeQuorum: 1 }, killHalf)
    const lax = nosqlEngine({ replicationFactor: 2, readQuorum: 1, writeQuorum: 1 }, killHalf)
    strict.run(100)
    lax.run(100)
    expect(strict.metrics.at('c.read.failed', 80)).toBeGreaterThan(100)
    expect(lax.metrics.at('c.read.failed', 80)).toBeLessThan(1)
  })

  it('quorum wider than RF is a design-time error', () => {
    expect(() => nosqlEngine({ replicationFactor: 2, readQuorum: 3 })).toThrow(/read quorum/)
  })
})

describe('staleness & durability SLOs', () => {
  it('staleness SLO fails with attribution when replica lag exceeds the target', () => {
    // Pool of 1 conn @5ms = 200 rps capacity; 100 rps of writes -> ~50% write util.
    const eng = sqlEngine({ connectionPool: 1, readsFromReplicas: 0.8 }, [{ kind: 'staleness', maxS: 0.05 }])
    eng.run(200)
    const card = evaluateScorecard(eng)
    const result = card.results[0]!
    expect(result.pass).toBe(false)
    expect(result.attribution).toContain('db')
    expect(result.attribution).toContain('write utilization')
    expect(result.culpritNodeId).toBe('db')
  })

  it('durability SLO: 0-replica sql fails, 2 replicas pass', () => {
    const naked = sqlEngine({ replicas: 0 }, [{ kind: 'durability', minCopies: 2 }])
    const replicated = sqlEngine({ replicas: 2 }, [{ kind: 'durability', minCopies: 2 }])
    naked.run(10)
    replicated.run(10)
    const fail = evaluateScorecard(naked).results[0]!
    const pass = evaluateScorecard(replicated).results[0]!
    expect(fail.pass).toBe(false)
    expect(fail.measured).toBe(1)
    expect(fail.attribution).toContain('add read replicas')
    expect(fail.culpritNodeId).toBe('db')
    expect(pass.pass).toBe(true)
    expect(pass.measured).toBe(3)
  })

  it('durability SLO fails when writes are never persisted', () => {
    const design = graph([sourceNode(), serviceNode('app')], [edge('src', 'app')])
    const eng = new SimEngine(design, problem({ requestClasses: rwClasses, slos: [{ kind: 'durability', minCopies: 1 }], durationS: 10 }))
    eng.run(10)
    const result = evaluateScorecard(eng).results[0]!
    expect(result.pass).toBe(false)
    expect(result.attribution).toContain('never persisted')
  })
})

describe('availability windows', () => {
  it('rolling60s catches a transient outage the overall window forgives', () => {
    const events = [{ atS: 30, type: 'killNode' as const, target: { kind: 'service' as const }, durationS: 10 }]
    const mk = (window: 'overall' | 'rolling60s') =>
      new SimEngine(
        graph([sourceNode(), serviceNode('app', { instances: 10 })], [edge('src', 'app')]),
        problem({
          requestClasses: [constantClass('read', 100)],
          durationS: 300,
          events,
          slos: [{ kind: 'availability', minPct: 95, window }],
        }),
      )
    const overall = mk('overall')
    const rolling = mk('rolling60s')
    overall.run()
    rolling.run()
    const overallResult = evaluateScorecard(overall).results[0]!
    const rollingResult = evaluateScorecard(rolling).results[0]!
    expect(overallResult.pass).toBe(true) // 10s / 300s ≈ 96.7%
    expect(rollingResult.pass).toBe(false) // 10s dead inside a 60s window ≈ 83%
    expect(rollingResult.measured).toBeLessThan(90)
  })
})
