import type { ProblemSpec } from '../engine/types'

/**
 * The classic. Heavy read skew, tight read latency, a viral-link spike, and a
 * cache flush mid-run to punish designs with no herd protection.
 */
export const urlShortener: ProblemSpec = {
  id: 'url-shortener',
  title: 'URL Shortener',
  narrative:
    'Design bit.ly. Users create short links (writes) and the world follows them ' +
    '(redirect reads, ~100:1 read:write). Baseline 20k redirects/s with a diurnal ' +
    'curve; a celebrity tweet at t=300s triples read traffic for two minutes, and ' +
    'at t=420s an ops mishap flushes your cache tier (if you have one). Redirects ' +
    'must stay fast — a slow redirect is a broken product.',
  difficulty: 1,
  durationS: 600,
  seed: 1,
  budgetUsdMo: 12_000,
  requestClasses: [
    {
      id: 'redirect',
      kind: 'read',
      payloadKB: 1,
      arrival: {
        points: [
          { tS: 0, rps: 14_000 },
          { tS: 150, rps: 20_000 },
          { tS: 450, rps: 20_000 },
          { tS: 600, rps: 16_000 },
        ],
        jitterPct: 0.03,
      },
    },
    {
      id: 'create',
      kind: 'write',
      payloadKB: 2,
      arrival: { points: [{ tS: 0, rps: 200 }], jitterPct: 0.05 },
    },
  ],
  slos: [
    { kind: 'latency', classId: 'redirect', pct: 99, maxMs: 100, window: 'rolling60s' },
    { kind: 'latency', classId: 'create', pct: 99, maxMs: 500, window: 'rolling60s' },
    { kind: 'availability', minPct: 99.9 },
    { kind: 'cost', maxUsdMo: 12_000 },
  ],
  events: [
    { atS: 300, type: 'trafficMultiplier', classId: 'redirect', factor: 3, durationS: 120 },
    { atS: 420, type: 'cacheFlush', target: { kind: 'cache' } },
  ],
  hints: [
    'Reads outnumber writes 100:1 — serve redirects from a cache tier.',
    'What happens to your database the moment the cache is flushed at peak?',
    'Request coalescing (or a warm standby) tames the thundering herd.',
  ],
}
