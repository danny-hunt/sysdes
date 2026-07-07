import type { ProblemSpec } from '../engine/types'

/**
 * Burst tolerance: a partner integration goes live and quadruples traffic in
 * a minute. Autoscaling has lag; the rate limiter and queue shed strategy
 * decide who suffers while capacity catches up.
 */
export const publicApi: ProblemSpec = {
  id: 'public-api',
  title: 'Rate-limited Public API',
  narrative:
    'Your public data API sits behind an API gateway. At t=180s a large ' +
    'partner ships their integration and traffic ramps 4× in under a minute, ' +
    'staying high for three minutes. Autoscaling takes time — the gateway is ' +
    'what stands between the burst and your database. Decide what happens to ' +
    'the excess: queue it, shed it, or eat the latency.',
  difficulty: 2,
  durationS: 600,
  seed: 5,
  budgetUsdMo: 7_000,
  requestClasses: [
    {
      id: 'query',
      kind: 'read',
      payloadKB: 8,
      arrival: {
        points: [
          { tS: 0, rps: 2_000 },
          { tS: 180, rps: 2_000 },
          { tS: 230, rps: 8_000 },
          { tS: 420, rps: 8_000 },
          { tS: 480, rps: 3_000 },
          { tS: 600, rps: 3_000 },
        ],
        jitterPct: 0.05,
      },
    },
    {
      id: 'ingest',
      kind: 'write',
      payloadKB: 16,
      arrival: { points: [{ tS: 0, rps: 150 }], jitterPct: 0.08 },
    },
  ],
  slos: [
    { kind: 'latency', classId: 'query', pct: 99, maxMs: 300, window: 'rolling60s' },
    { kind: 'availability', classId: 'query', minPct: 99 },
    { kind: 'availability', classId: 'ingest', minPct: 99.9 },
    { kind: 'cost', maxUsdMo: 7_000 },
  ],
  hints: [
    'The ramp takes ~50s — faster than a cold autoscaler with a long delay.',
    'Pre-provision headroom or scale aggressively (short scale-up delay, low target utilization).',
    'Keep ingest writes on a path the read burst cannot starve.',
  ],
}
