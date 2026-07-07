import { describe, expect, it } from 'vitest'
import { SimEngine } from '../../src/engine/engine'
import { evaluateScorecard, type Scorecard } from '../../src/engine/slo'
import type { DesignGraph, ProblemSpec } from '../../src/engine/types'
import { checkoutPayments } from '../../src/problems/checkout-payments'
import { globalApi } from '../../src/problems/global-api'
import { newsFeed } from '../../src/problems/news-feed'
import { pushNotifications } from '../../src/problems/push-notifications'
import {
  checkoutNaive,
  checkoutReference,
  globalApiNaive,
  globalApiReference,
  newsFeedNaive,
  newsFeedReference,
  pushNaive,
  pushReference,
} from './designs2'

function runScorecard(design: DesignGraph, problem: ProblemSpec): Scorecard {
  const eng = new SimEngine(design, problem)
  eng.run()
  return evaluateScorecard(eng)
}

function expectPasses(card: Scorecard): void {
  const failing = card.results
    .filter((r) => !r.pass)
    .map((r) => `${r.label} (measured ${r.measured.toFixed(1)}): ${r.attribution}`)
  expect(failing, failing.join('\n')).toHaveLength(0)
  expect(card.grade).toBe('A')
}

describe('golden: news feed fan-out', () => {
  it('reference (pub/sub topic, autoscaled fan-out) passes every SLO', () => {
    expectPasses(runScorecard(newsFeedReference, newsFeed))
  })

  it('naive (fixed point-to-point queue) falls behind during the celebrity spike', () => {
    const card = runScorecard(newsFeedNaive, newsFeed)
    expect(card.pass).toBe(false)
    const lag = card.results.find((r) => r.slo.kind === 'queueLag')!
    expect(lag.pass).toBe(false)
    expect(lag.measured).toBeGreaterThan(90) // 2x the 45s target — not a marginal miss
    expect(lag.attribution ?? '').toContain('consumers drained slower')
  })
})

describe('golden: mobile push pipeline', () => {
  it('reference (idempotency keys, sane timeout, breaker) passes every SLO', () => {
    expectPasses(runScorecard(pushReference, pushNotifications))
  })

  it('naive (no dedup keys, hair-trigger timeout) double-sends and flaps its breaker', () => {
    const card = runScorecard(pushNaive, pushNotifications)
    expect(card.pass).toBe(false)
    const correctness = card.results.find((r) => r.slo.kind === 'correctness')!
    expect(correctness.pass).toBe(false)
    expect(correctness.measured).toBeGreaterThan(2)
    expect(correctness.attribution ?? '').toContain('idempotency keys')
    const availability = card.results.find((r) => r.slo.kind === 'availability')!
    expect(availability.pass).toBe(false)
  })
})

describe('golden: checkout with payments', () => {
  it('reference (buffered idempotent orders, replicated store) passes every SLO', () => {
    expectPasses(runScorecard(checkoutReference, checkoutPayments))
  })

  it('naive (synchronous charge, single-copy orders) fails durability and has no order pipeline', () => {
    const card = runScorecard(checkoutNaive, checkoutPayments)
    expect(card.pass).toBe(false)
    const durability = card.results.find((r) => r.slo.kind === 'durability')!
    expect(durability.pass).toBe(false)
    expect(durability.attribution ?? '').toContain('add read replicas')
    expect(durability.attribution ?? '').toContain('Orders DB')
    const correctness = card.results.find((r) => r.slo.kind === 'correctness')!
    expect(correctness.pass).toBe(false)
    expect(correctness.attribution ?? '').toContain('no queue node with role "orders"')
  })
})

describe('golden: multi-region read API', () => {
  it('reference (regional stacks, two AZs each, zone failover) passes every SLO', () => {
    expectPasses(runScorecard(globalApiReference, globalApi))
  })

  it('naive (single region for the world) fails read p99 on cross-region RTT', () => {
    const card = runScorecard(globalApiNaive, globalApi)
    expect(card.pass).toBe(false)
    const read = card.results.find((r) => r.slo.kind === 'latency' && r.slo.classId === 'read')!
    expect(read.pass).toBe(false)
    expect(read.measured).toBeGreaterThan(150) // way past the 100ms target, driven by the 90ms RTT
    // Structural breach (nothing degraded over time) names the cross-region hop.
    expect(read.attribution).toContain('cross-region hop')
    expect(read.attribution).toContain('serve this class within one region')
  })

  it('reference survives the eu-a zone kill with availability to spare', () => {
    const card = runScorecard(globalApiReference, globalApi)
    const avail = card.results.find((r) => r.slo.kind === 'availability')!
    expect(avail.measured).toBeGreaterThan(99.9)
  })
})
