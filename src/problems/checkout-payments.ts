import type { ProblemSpec } from '../engine/types'

/**
 * Money path. The payment provider gray-fails mid-run; a buffered, idempotent
 * order pipeline absorbs it and never double-charges. Orders must live in a
 * replicated store — one copy of a paid order is not a durability story.
 */
export const checkoutPayments: ProblemSpec = {
  id: 'checkout-payments',
  title: 'Checkout with Payments',
  narrative:
    'An e-commerce checkout charging cards through an external payment ' +
    'provider (~250ms, occasionally flaky). From t=280s the provider silently ' +
    'fails 35% of charge calls for 90 seconds — latency looks normal, calls ' +
    'just fail. Browsing must stay fast, orders must be durably stored on at ' +
    'least two copies, nobody may be charged twice, and the order pipeline ' +
    'must catch up within a minute of the provider recovering.',
  difficulty: 4,
  durationS: 600,
  seed: 17,
  budgetUsdMo: 14_000,
  requestClasses: [
    {
      id: 'browse',
      kind: 'read',
      payloadKB: 35,
      arrival: {
        points: [
          { tS: 0, rps: 4_000 },
          { tS: 300, rps: 5_000 },
          { tS: 600, rps: 4_200 },
        ],
        jitterPct: 0.05,
      },
    },
    {
      id: 'checkout',
      kind: 'write',
      payloadKB: 2,
      asyncAfterEnqueue: true,
      arrival: {
        points: [
          { tS: 0, rps: 110 },
          { tS: 300, rps: 140 },
          { tS: 600, rps: 120 },
        ],
        jitterPct: 0.08,
      },
    },
  ],
  slos: [
    { kind: 'latency', classId: 'browse', pct: 99, maxMs: 250, window: 'rolling60s' },
    { kind: 'availability', classId: 'browse', minPct: 99.9 },
    { kind: 'durability', minCopies: 2, classId: 'checkout' },
    { kind: 'correctness', role: 'orders', maxDuplicatePct: 0.5 },
    { kind: 'queueLag', role: 'orders', maxS: 60 },
    { kind: 'cost', maxUsdMo: 14_000 },
  ],
  events: [{ atS: 280, type: 'grayFailure', target: { kind: 'thirdparty' }, errorFraction: 0.35, durationS: 90 }],
  palette: ['source', 'lb', 'gateway', 'service', 'cache', 'sql', 'queue', 'thirdparty', 'auth'],
  hints: [
    'Checkout is async after enqueue — buffer orders in a queue (role "orders") instead of calling the provider in-request.',
    'The provider fails silently during the incident: your queue redelivers failed charges, so the pipeline self-heals.',
    'Idempotency keys on the order queue are what stand between a timeout-retry and a double charge.',
    'The orders database needs at least one replica: two copies of every paid order.',
    'Keep browse on its own cached read path so a payment incident never touches it.',
  ],
}
