import type { ProblemSpec } from '../engine/types'

/**
 * Spiky write-heavy checkout. The sane design absorbs the spike with a queue
 * (checkout is async after enqueue) and keeps browsing latency intact.
 */
export const flashSale: ProblemSpec = {
  id: 'flash-sale',
  title: 'Flash Sale Checkout',
  narrative:
    'Your store runs a flash sale at t=120s. Checkout traffic jumps 20x in ' +
    'seconds and stays high for three minutes. Orders must not be lost, order ' +
    'confirmation can be asynchronous — but the order pipeline must catch up ' +
    'within a minute. Browsing must stay snappy throughout: nothing kills a ' +
    'sale like a dead product page.',
  difficulty: 2,
  durationS: 600,
  seed: 7,
  budgetUsdMo: 9_000,
  requestClasses: [
    {
      id: 'browse',
      kind: 'read',
      payloadKB: 30,
      arrival: {
        points: [
          { tS: 0, rps: 3_000 },
          { tS: 110, rps: 3_500 },
          { tS: 125, rps: 9_000 },
          { tS: 300, rps: 8_000 },
          { tS: 360, rps: 4_000 },
          { tS: 600, rps: 3_000 },
        ],
        jitterPct: 0.05,
      },
    },
    {
      id: 'checkout',
      kind: 'write',
      payloadKB: 4,
      asyncAfterEnqueue: true,
      arrival: {
        points: [
          { tS: 0, rps: 50 },
          { tS: 119, rps: 60 },
          { tS: 122, rps: 1_200 },
          { tS: 300, rps: 900 },
          { tS: 340, rps: 150 },
          { tS: 600, rps: 60 },
        ],
        jitterPct: 0.08,
      },
    },
  ],
  slos: [
    { kind: 'latency', classId: 'browse', pct: 99, maxMs: 200, window: 'rolling60s' },
    { kind: 'latency', classId: 'checkout', pct: 99, maxMs: 300, window: 'rolling60s' },
    { kind: 'availability', classId: 'checkout', minPct: 99.9 },
    { kind: 'availability', classId: 'browse', minPct: 99 },
    { kind: 'queueLag', role: 'orders', maxS: 60 },
    { kind: 'cost', maxUsdMo: 9_000 },
  ],
  hints: [
    'Checkout is async after enqueue: the client only waits for the queue ack.',
    'A queue absorbs the spike, but under-provisioned consumers never catch up — watch the lag SLO.',
    'Give the order queue the role "orders" so the lag SLO can find it.',
    'Keep browse and checkout on separate paths so one cannot starve the other.',
  ],
}
