import { describe, expect, it } from 'vitest'
import { catalog, nodeCostBreakdown, nodeCostMo, type KindDef } from '../../src/catalog'
import { SimEngine } from '../../src/engine/engine'
import type { NodeKind, NodeParams } from '../../src/engine/types'
import { cacheNode, constantClass, edge, graph, lbNode, problem, serviceNode, sourceNode, sqlNode } from '../helpers'

describe('cost accounting', () => {
  it('per-node costMo series sum to total.costMo every tick', () => {
    const design = graph(
      [sourceNode(), lbNode('lb'), serviceNode('app'), cacheNode('cache'), sqlNode('db')],
      [edge('src', 'lb'), edge('lb', 'app'), edge('app', 'cache'), edge('cache', 'db')],
    )
    const eng = new SimEngine(design, problem({ durationS: 30 }), 1)
    eng.run()
    const ticks = Math.round(30 / 0.1)
    for (const tick of [0, Math.floor(ticks / 2), ticks - 1]) {
      let sum = 0
      for (const n of eng.graphNodes) sum += eng.metrics.at(`n.${n.id}.costMo`, tick)
      const total = eng.metrics.at('total.costMo', tick)
      expect(Math.abs(sum - total)).toBeLessThan(Math.max(total, 1) * 1e-4)
    }
  })

  it('autoscaling raises the fleet node cost series as it scales up', () => {
    const design = graph(
      [
        sourceNode(),
        serviceNode('app', {
          instances: 1,
          concurrencyPerInstance: 10,
          serviceTimeMs: 10,
          costPerInstanceMo: 100,
          autoscale: { targetUtil: 0.5, min: 1, max: 10, scaleUpDelayS: 5, scaleDownDelayS: 300 },
        }),
      ],
      [edge('src', 'app')],
    )
    // 100 rps against 1 instance × 10 conc / 10ms = 1000 rps capacity... use
    // enough load to force scaling: 800 rps → util 0.8 > target 0.5.
    const eng = new SimEngine(design, problem({ requestClasses: [constantClass('read', 800)], durationS: 60 }), 1)
    eng.run()
    const early = eng.metrics.at('n.app.costMo', 2)
    const late = eng.metrics.at('n.app.costMo', Math.round(60 / 0.1) - 1)
    expect(early).toBeCloseTo(100, 0)
    expect(late).toBeGreaterThan(early * 1.4)
  })

  it('catalog costBreakdown terms sum to costMo for every kind that itemizes', () => {
    let itemized = 0
    for (const kind of Object.keys(catalog) as NodeKind[]) {
      const def = catalog[kind] as KindDef
      if (!def.costBreakdown) continue
      itemized++
      const params = JSON.parse(JSON.stringify(def.defaults)) as NodeParams
      const sum = nodeCostBreakdown(kind, params).reduce((s, t) => s + t.usdMo, 0)
      expect(Math.abs(sum - nodeCostMo(kind, params)), kind).toBeLessThan(1e-6)
    }
    expect(itemized).toBeGreaterThanOrEqual(11)
  })
})
