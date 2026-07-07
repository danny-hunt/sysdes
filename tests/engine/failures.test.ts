import { describe, expect, it } from 'vitest'
import { SimEngine } from '../../src/engine/engine'
import { parseProblem } from '../../src/problems/schema'
import type { DesignGraph, SimEvent } from '../../src/engine/types'
import { edge, graph, problem, serviceNode, sourceNode } from '../helpers'

function atFn(eng: SimEngine) {
  return (name: string, tS: number) => eng.metrics.at(name, Math.round(tS / eng.dtS))
}

describe('network partition', () => {
  it('fails all traffic on the edge for the window and opens the breaker', () => {
    const g = graph(
      [sourceNode('src'), serviceNode('app')],
      [edge('src', 'app', { breaker: { errorThreshold: 0.5, openDurationS: 10, probeRate: 0.1 } })],
    )
    const eng = new SimEngine(
      g,
      problem({
        durationS: 60,
        events: [{ atS: 10, type: 'networkPartition', edgeTarget: { fromNodeId: 'src', toNodeId: 'app' }, durationS: 20 }],
      }),
    )
    eng.run()
    const at = atFn(eng)
    // Before: healthy.
    expect(at('e.src->app.partition', 5)).toBe(0)
    expect(at('c.read.failed', 5)).toBe(0)
    // During: severed — nothing passes, everything fails.
    expect(at('e.src->app.partition', 15)).toBe(1)
    expect(at('e.src->app.rps', 15)).toBe(0)
    expect(at('c.read.failed', 15)).toBeCloseTo(100, 0)
    // The breaker learned from the partition and opened.
    expect(at('e.src->app.breaker', 15)).toBe(1)
    // Well after: breaker probed, closed, traffic restored.
    expect(at('e.src->app.breaker', 55)).toBe(0)
    expect(at('e.src->app.rps', 55)).toBeCloseTo(100, 0)
  })

  it('a region-pair partition severs exactly the cross-region edges', () => {
    const g: DesignGraph = {
      nodes: [
        { ...sourceNode('src'), region: 'us' },
        { ...serviceNode('appUs'), region: 'us' },
        { ...serviceNode('appEu'), region: 'eu' },
      ],
      edges: [edge('src', 'appUs'), edge('src', 'appEu')],
      regions: [
        { id: 'us', label: 'US', rttMs: 60 },
        { id: 'eu', label: 'EU', rttMs: 60 },
      ],
    }
    const eng = new SimEngine(
      g,
      problem({
        durationS: 60,
        events: [{ atS: 10, type: 'networkPartition', edgeTarget: { fromRegion: 'us', toRegion: 'eu' }, durationS: 20 }],
      }),
    )
    eng.run()
    const at = atFn(eng)
    expect(at('e.src->appEu.partition', 15)).toBe(1)
    expect(at('e.src->appEu.rps', 15)).toBe(0)
    expect(at('e.src->appUs.partition', 15)).toBe(0)
    expect(at('e.src->appUs.rps', 15)).toBeGreaterThan(0)
    // Heals after the window.
    expect(at('e.src->appEu.rps', 40)).toBeGreaterThan(0)
  })
})

describe('gray failure', () => {
  it('dents availability while every latency series stays flat', () => {
    const g = graph([sourceNode('src'), serviceNode('app')], [edge('src', 'app')])
    const eng = new SimEngine(
      g,
      problem({
        durationS: 60,
        events: [{ atS: 10, type: 'grayFailure', target: { nodeId: 'app' }, errorFraction: 0.5, durationS: 30 }],
      }),
    )
    eng.run()
    const at = atFn(eng)
    expect(at('n.app.gray', 20)).toBeCloseTo(0.5, 5)
    expect(at('c.read.failed', 20)).toBeCloseTo(50, 0)
    // The whole point: node and end-to-end latency look perfectly healthy.
    expect(at('n.app.p99ms', 20)).toBeCloseTo(at('n.app.p99ms', 5), 3)
    expect(at('c.read.p99ms', 20)).toBeCloseTo(at('c.read.p99ms', 5), 3)
    // Clears with the event.
    expect(at('c.read.failed', 50)).toBe(0)
  })

  it('trips the in-edge circuit breaker', () => {
    const g = graph(
      [sourceNode('src'), serviceNode('app')],
      [edge('src', 'app', { breaker: { errorThreshold: 0.3, openDurationS: 10, probeRate: 0.1 } })],
    )
    const eng = new SimEngine(
      g,
      problem({
        durationS: 60,
        events: [{ atS: 10, type: 'grayFailure', target: { nodeId: 'app' }, errorFraction: 0.6, durationS: 20 }],
      }),
    )
    eng.run()
    const at = atFn(eng)
    let opened = false
    for (let tS = 10; tS <= 30; tS++) if (at('e.src->app.breaker', tS) === 1) opened = true
    expect(opened).toBe(true)
  })
})

describe('killZone', () => {
  it('kills exactly the zone’s non-source nodes, then recovers', () => {
    const g: DesignGraph = {
      nodes: [sourceNode('src'), { ...serviceNode('appA'), zone: 'az-a' }, { ...serviceNode('appB'), zone: 'az-b' }],
      edges: [edge('src', 'appA'), edge('src', 'appB')],
    }
    const eng = new SimEngine(
      g,
      problem({ durationS: 60, events: [{ atS: 10, type: 'killZone', zone: 'az-a', durationS: 20 }] }),
    )
    eng.run()
    const at = atFn(eng)
    expect(at('n.appA.instances', 15)).toBe(0)
    expect(at('n.appB.instances', 15)).toBeGreaterThan(0)
    expect(at('n.src.served', 15)).toBeGreaterThan(0)
    expect(at('n.appA.instances', 40)).toBeGreaterThan(0)
  })
})

describe('gradualDegradation', () => {
  it('ramps latency monotonically to ~maxFactor, holds, then snaps back', () => {
    const g = graph([sourceNode('src'), serviceNode('app')], [edge('src', 'app')])
    const eng = new SimEngine(
      g,
      problem({
        durationS: 60,
        events: [{ atS: 10, type: 'gradualDegradation', target: { nodeId: 'app' }, rampS: 20, maxFactor: 4, durationS: 30 }],
      }),
    )
    eng.run()
    const at = atFn(eng)
    const p50 = (tS: number) => at('n.app.p50ms', tS)
    const base = p50(5)
    // Monotone ramp.
    expect(p50(14)).toBeGreaterThan(base)
    expect(p50(20)).toBeGreaterThan(p50(14))
    expect(p50(29)).toBeGreaterThan(p50(20))
    // Holding near the max factor after the ramp completes.
    expect(p50(35) / base).toBeGreaterThan(3)
    expect(p50(35) / base).toBeLessThan(5.5)
    // Instant clear at the end of the window ("the box got restarted").
    expect(p50(45)).toBeCloseTo(base, 2)
  })
})

describe('problem schema round-trips the failure events', () => {
  it('accepts networkPartition, grayFailure, killZone and gradualDegradation', () => {
    const events: SimEvent[] = [
      { atS: 10, type: 'networkPartition', edgeTarget: { fromRegion: 'us', toRegion: 'eu' }, durationS: 20 },
      { atS: 20, type: 'grayFailure', target: { kind: 'service' }, errorFraction: 0.15, durationS: 60 },
      { atS: 30, type: 'killZone', zone: 'az-a', durationS: 60 },
      { atS: 40, type: 'gradualDegradation', target: { role: 'db' }, rampS: 120, maxFactor: 4, durationS: 300 },
    ]
    const json = {
      id: 'p',
      title: 'P',
      narrative: '',
      difficulty: 1,
      durationS: 600,
      requestClasses: [{ id: 'read', kind: 'read', payloadKB: 1, arrival: { points: [{ tS: 0, rps: 100 }] } }],
      slos: [{ kind: 'availability', minPct: 99 }],
      events,
    }
    const { problem: parsed, error } = parseProblem(json)
    expect(error).toBeUndefined()
    expect(parsed?.events).toEqual(events)
  })
})
