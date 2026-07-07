import { describe, expect, it } from 'vitest'
import { SimEngine } from '../../src/engine/engine'
import { evaluateScorecard } from '../../src/engine/slo'
import { parseProblem } from '../../src/problems/schema'
import type { QueueParams, SimEvent } from '../../src/engine/types'
import { constantClass, edge, graph, problem, queueNode, serviceNode, sourceNode } from '../helpers'

/** Sum of a series over the ticks run so far. */
function seriesSum(eng: SimEngine, name: string): number {
  const s = eng.metrics.get(name)
  if (!s) return 0
  let sum = 0
  for (let i = 0; i < eng.tickIndex; i++) sum += s[i] ?? 0
  return sum
}

describe('duplicate deliveries & idempotency', () => {
  // Consumers redeliver into a swamped service: attempts time out (work done,
  // response lost), redelivery repeats the side effect.
  function overloadedPipeline(queueOver: Partial<QueueParams> = {}) {
    const design = graph(
      [
        sourceNode(),
        queueNode('q', { consumers: 10, consumerServiceTimeMs: 20, ...queueOver }),
        serviceNode('svc', { instances: 1, concurrencyPerInstance: 1, serviceTimeMs: 100, queueLimit: 200 }),
      ],
      [edge('src', 'q'), edge('q', 'svc', { timeoutMs: 200, retry: { maxAttempts: 3, backoffMs: 500 } })],
    )
    return new SimEngine(
      design,
      problem({
        requestClasses: [constantClass('order', 50, { kind: 'write' })],
        slos: [{ kind: 'correctness', maxDuplicatePct: 0.5 }],
        durationS: 60,
      }),
    )
  }

  it('overloaded consumers redeliver and the correctness SLO fails with attribution', () => {
    const eng = overloadedPipeline()
    eng.run()
    expect(seriesSum(eng, 'n.q.duplicatesRps')).toBeGreaterThan(0)

    const card = evaluateScorecard(eng)
    const result = card.results.find((r) => r.slo.kind === 'correctness')!
    expect(result.pass).toBe(false)
    expect(result.measured).toBeGreaterThan(0.5)
    expect(result.attribution).toMatch(/duplicate side effects/)
    expect(result.attribution).toMatch(/idempotency keys/)
    expect(result.culpritNodeId).toBe('q')
  })

  it('idempotency keys suppress duplicates at a measurable capacity cost', () => {
    const none = overloadedPipeline()
    const keys = overloadedPipeline({ idempotency: 'keys', dedupCheckMs: 10 })
    none.run()
    keys.run()

    expect(seriesSum(keys, 'n.q.duplicatesRps')).toBe(0)
    const result = evaluateScorecard(keys).results.find((r) => r.slo.kind === 'correctness')!
    expect(result.pass).toBe(true)

    // The dedup check (10ms on a 20ms consumer) costs ~1.5x consumer capacity,
    // visible as higher utilization at identical load.
    const utilNone = none.metrics.at('n.q.util', 400)
    const utilKeys = keys.metrics.at('n.q.util', 400)
    expect(utilKeys).toBeGreaterThan(utilNone * 1.4)
    expect(utilKeys).toBeLessThan(utilNone * 1.6)
  })
})

describe('poison messages', () => {
  // 600 rps through a 1000 rps consumer pool; poisoning half the stream burns
  // redelivery attempts and drops effective drain below the offered rate.
  function poisonedQueue(maxAttempts: number): SimEngine {
    const design = graph(
      [
        sourceNode(),
        queueNode('q', { consumers: 4, consumerConcurrency: 5, consumerServiceTimeMs: 20, redelivery: { maxAttempts, backoffMs: 1000 } }),
        serviceNode('svc', { instances: 8, concurrencyPerInstance: 10, serviceTimeMs: 10 }),
      ],
      [edge('src', 'q'), edge('q', 'svc')],
    )
    return new SimEngine(
      design,
      problem({
        requestClasses: [constantClass('evt', 600, { kind: 'write', asyncAfterEnqueue: true })],
        durationS: 60,
        events: [{ atS: 10, type: 'poisonMessages', target: { nodeId: 'q' }, fraction: 0.5, durationS: 30 }],
      }),
    )
  }

  it('fills the DLQ and grows lag during the window, then recovers', () => {
    const eng = poisonedQueue(3)
    eng.run()
    const lagBefore = eng.metrics.at('n.q.lagS', 90)
    const lagPeak = eng.metrics.at('n.q.lagS', 395)
    const lagAfter = eng.metrics.at('n.q.lagS', 595)
    expect(lagPeak).toBeGreaterThan(lagBefore + 1)
    expect(lagAfter).toBeLessThan(lagPeak * 0.5)
    // Half the consumed stream dies in the DLQ for 30s.
    expect(eng.metrics.at('n.q.dlq', 595)).toBeGreaterThan(1000)
    expect(eng.metrics.at('n.q.dlq', 90)).toBe(0)
  })

  it('more redelivery attempts burn more capacity on poisoned messages', () => {
    const few = poisonedQueue(1)
    const many = poisonedQueue(5)
    few.run()
    many.run()
    // attempts=1: poison consumes its single attempt, no amplification (drain
    // 1000 > 600). attempts=5: work factor 3x drops drain to ~333 < 600.
    let worstFew = 0
    let worstMany = 0
    for (let i = 0; i < 600; i++) {
      worstFew = Math.max(worstFew, few.metrics.at('n.q.lagS', i))
      worstMany = Math.max(worstMany, many.metrics.at('n.q.lagS', i))
    }
    expect(worstMany).toBeGreaterThan(Math.max(worstFew, 0.1) * 5)
  })
})

describe('problem schema round-trips', () => {
  it('accepts killRegion, poisonMessages and correctness', () => {
    const events: SimEvent[] = [
      { atS: 30, type: 'killRegion', region: 'us-east', durationS: 60 },
      { atS: 90, type: 'poisonMessages', target: { kind: 'queue' }, fraction: 0.2, durationS: 30 },
    ]
    const spec = {
      ...problem({ durationS: 300 }),
      slos: [{ kind: 'correctness', role: 'orders', maxDuplicatePct: 1 }],
      events,
    }
    const { problem: parsed, error } = parseProblem(JSON.parse(JSON.stringify(spec)))
    expect(error).toBeUndefined()
    expect(parsed?.events).toHaveLength(2)
    expect(parsed?.slos[0]).toMatchObject({ kind: 'correctness', maxDuplicatePct: 1 })
  })
})
