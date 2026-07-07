import { describe, expect, it } from 'vitest'
import { SimEngine } from '../../src/engine/engine'
import { percentile } from '../../src/engine/dist'
import type { DesignGraph, RegionSpec } from '../../src/engine/types'
import { constantClass, edge, graph, problem, serviceNode, sourceNode } from '../helpers'

const REGIONS: RegionSpec[] = [
  { id: 'us', label: 'US', rttMs: 80 },
  { id: 'eu', label: 'EU', rttMs: 40 },
]

function withRegions(g: DesignGraph, regionByNode: Record<string, string>): DesignGraph {
  return {
    ...g,
    regions: REGIONS,
    nodes: g.nodes.map((n) => (regionByNode[n.id] ? { ...n, region: regionByNode[n.id] } : n)),
  }
}

const noJitter = { requestClasses: [constantClass('read', 100)], seed: 7 }

describe('regions', () => {
  const base = () => graph([sourceNode('src'), serviceNode('app')], [edge('src', 'app')])

  it('cross-region edges add the mean of the two RTTs to end-to-end latency', () => {
    const local = new SimEngine(base(), problem(noJitter))
    const remote = new SimEngine(withRegions(base(), { src: 'us', app: 'eu' }), problem(noJitter))
    local.run(50)
    remote.run(50)
    const p50Local = percentile(local.endToEnd('read'), 0.5) * 1000
    const p50Remote = percentile(remote.endToEnd('read'), 0.5) * 1000
    // mean of RTTs = (80 + 40) / 2 = 60ms
    expect(p50Remote - p50Local).toBeGreaterThan(45)
    expect(p50Remote - p50Local).toBeLessThan(75)
  })

  it('edges within one region pay no network penalty', () => {
    const local = new SimEngine(base(), problem(noJitter))
    const sameRegion = new SimEngine(withRegions(base(), { src: 'us', app: 'us' }), problem(noJitter))
    local.run(50)
    sameRegion.run(50)
    expect(percentile(sameRegion.endToEnd('read'), 0.5)).toBeCloseTo(percentile(local.endToEnd('read'), 0.5), 6)
  })

  it('killRegion kills exactly the region’s non-source nodes, then recovers', () => {
    const g = withRegions(
      graph(
        [sourceNode('src'), serviceNode('appUs'), serviceNode('appEu')],
        [edge('src', 'appUs'), edge('src', 'appEu')],
      ),
      { src: 'us', appUs: 'us', appEu: 'eu' },
    )
    const eng = new SimEngine(
      g,
      problem({ ...noJitter, durationS: 60, events: [{ atS: 10, type: 'killRegion', region: 'us', durationS: 20 }] }),
    )
    eng.run()
    const at = (name: string, tS: number) => eng.metrics.at(name, Math.round(tS / eng.dtS))
    // During the kill: US app down, EU app up, source still emitting.
    expect(at('n.appUs.instances', 15)).toBe(0)
    expect(at('n.appEu.instances', 15)).toBeGreaterThan(0)
    expect(at('n.src.served', 15)).toBeGreaterThan(0)
    // After: recovered.
    expect(at('n.appUs.instances', 40)).toBeGreaterThan(0)
  })

  it('multiple sources split a class’s arrival rate by trafficShare', () => {
    const g = graph(
      [
        { ...sourceNode('usSrc'), params: { classIds: [], trafficShare: 3 } },
        { ...sourceNode('euSrc'), params: { classIds: [], trafficShare: 1 } },
        serviceNode('app', { instances: 10 }),
      ],
      [edge('usSrc', 'app'), edge('euSrc', 'app')],
    )
    const eng = new SimEngine(g, problem({ requestClasses: [constantClass('read', 1000)], seed: 7 }))
    eng.run(100)
    const tick = 99
    const us = eng.metrics.at('n.usSrc.served', tick)
    const eu = eng.metrics.at('n.euSrc.served', tick)
    expect(us / (us + eu)).toBeCloseTo(0.75, 2)
    expect(us + eu).toBeCloseTo(1000, 0)
    // Offered accounting still sums to the class rate.
    expect(eng.metrics.at('c.read.offered', tick)).toBeCloseTo(1000, 0)
  })

  it('cross-region latency is visible to timeouts (retries fire on slow remote calls)', () => {
    const g = withRegions(
      graph([sourceNode('src'), serviceNode('app')], [edge('src', 'app', { timeoutMs: 30, retry: { maxAttempts: 2, backoffMs: 200 } })]),
      { src: 'us', app: 'eu' },
    )
    const eng = new SimEngine(g, problem(noJitter))
    eng.run(100)
    // Subtree latency ≈ 10ms service + 60ms network >> 30ms timeout ⇒ timeouts recorded.
    let timeouts = 0
    for (let i = 0; i < 100; i++) timeouts += eng.metrics.at('e.src->app.timeouts', i)
    expect(timeouts).toBeGreaterThan(0)
  })
})
