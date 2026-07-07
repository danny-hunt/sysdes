import { describe, expect, it } from 'vitest'
import { runSweep, sortSweepResults, sweepComboCount, type SweepAxis } from '../../src/engine/sweep'
import { constantClass, edge, graph, nosqlNode, problem, serviceNode, sourceNode, sqlNode } from '../helpers'

/** Underprovisioned app tier: 1 instance saturates at 1000 rps of 1500 offered. */
function testDesign() {
  return graph(
    [sourceNode(), serviceNode('app', { instances: 1 }), sqlNode('db', { replicas: 1 })],
    [edge('src', 'app'), edge('app', 'db')],
  )
}

function testProblem() {
  return problem({
    durationS: 30,
    requestClasses: [constantClass('read', 1500)],
    slos: [
      { kind: 'availability', minPct: 99.9 },
      { kind: 'latency', classId: 'read', pct: 99, maxMs: 500, window: 'overall' },
    ],
  })
}

describe('parameter sweep', () => {
  it('finds the cheapest passing combo across instances x replicas', () => {
    const axes: SweepAxis[] = [
      { nodeId: 'app', paramPath: 'instances', values: [1, 2, 4] },
      { nodeId: 'db', paramPath: 'replicas', values: [1, 2] },
    ]
    const progress: number[] = []
    const results = runSweep(testDesign(), testProblem(), axes, 42, (done) => progress.push(done))

    expect(results).toHaveLength(6)
    expect(progress).toEqual([1, 2, 3, 4, 5, 6])

    // 1 instance saturates (fails availability); 2 and 4 pass. Replicas only add cost.
    const sorted = sortSweepResults(results)
    expect(sorted[0]!.values).toEqual([2, 1])
    expect(sorted[0]!.pass).toBe(true)
    expect(sorted[0]!.grade).toBe('A')
    // Every failing combo has 1 app instance and names the failed SLO.
    for (const r of results.filter((x) => !x.pass)) {
      expect(r.values[0]).toBe(1)
      expect(r.failedSlos.length).toBeGreaterThan(0)
    }
    // Cost ordering among passing combos is ascending.
    const passing = sorted.filter((r) => r.pass)
    for (let i = 1; i < passing.length; i++) {
      expect(passing[i]!.totalCostMo).toBeGreaterThanOrEqual(passing[i - 1]!.totalCostMo)
    }
  })

  it('enforces the combo and axis caps', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => i + 1)
    expect(() =>
      runSweep(testDesign(), testProblem(), [
        { nodeId: 'app', paramPath: 'instances', values: many(5) },
        { nodeId: 'db', paramPath: 'replicas', values: many(13) },
      ], 42),
    ).toThrow(/exceeds the sweep cap/)
    expect(() =>
      runSweep(
        testDesign(),
        testProblem(),
        ['a', 'b', 'c', 'd'].map((p) => ({ nodeId: 'app', paramPath: p, values: [1] })),
        42,
      ),
    ).toThrow(/at most 3 axes/)
    expect(sweepComboCount([{ nodeId: 'app', paramPath: 'instances', values: [1, 2, 3] }])).toBe(3)
  })

  it('records invalid combos as failed instead of throwing', () => {
    const design = graph(
      [sourceNode(), nosqlNode('kv', { replicationFactor: 2, readQuorum: 1 })],
      [edge('src', 'kv')],
    )
    const axes: SweepAxis[] = [{ nodeId: 'kv', paramPath: 'readQuorum', values: [1, 4] }]
    const results = runSweep(design, testProblem(), axes, 42)

    expect(results).toHaveLength(2)
    const invalid = results.find((r) => r.values[0] === 4)!
    expect(invalid.grade).toBe('—')
    expect(invalid.pass).toBe(false)
    expect(invalid.failedSlos.join(' ')).toMatch(/read quorum/)
    // The valid combo still simulated normally.
    expect(results.find((r) => r.values[0] === 1)!.grade).not.toBe('—')
  })

  it('is deterministic: same seed, same results', () => {
    const axes: SweepAxis[] = [{ nodeId: 'app', paramPath: 'instances', values: [1, 2] }]
    const a = runSweep(testDesign(), testProblem(), axes, 7)
    const b = runSweep(testDesign(), testProblem(), axes, 7)
    expect(a).toEqual(b)
  })

  it('never mutates the input design', () => {
    const design = testDesign()
    const before = JSON.stringify(design)
    runSweep(design, testProblem(), [{ nodeId: 'app', paramPath: 'instances', values: [1, 2, 4] }], 42)
    expect(JSON.stringify(design)).toBe(before)
  })

  it('throws when an axis targets an unknown node', () => {
    expect(() =>
      runSweep(testDesign(), testProblem(), [{ nodeId: 'ghost', paramPath: 'instances', values: [1] }], 42),
    ).toThrow(/unknown node/)
  })
})
