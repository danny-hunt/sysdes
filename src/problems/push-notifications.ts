import type { ProblemSpec } from '../engine/types'

/**
 * Delivery pipeline against a rate-limited external provider that degrades
 * mid-run. Teaches idempotency: provider timeouts redeliver work that already
 * landed on the device — without dedup keys, users get duplicate pushes.
 */
export const pushNotifications: ProblemSpec = {
  id: 'push-notifications',
  title: 'Mobile Push Pipeline',
  narrative:
    'Your app sends pushes through a provider (think APNs) that rate-limits ' +
    'you at 9,000 rps and times out under weather. Every three minutes a ' +
    'digest batch job dumps a burst of extra sends into the pipeline (add a ' +
    'scheduler to model it — the product team will not turn it off). From ' +
    't=300s the provider slows to ~4x latency for two and a half minutes: ' +
    'sends start timing out and get redelivered. Users must not receive ' +
    'duplicate pushes, and the pipeline must catch up within a minute.',
  difficulty: 3,
  durationS: 600,
  seed: 13,
  budgetUsdMo: 13_000,
  requestClasses: [
    {
      id: 'push',
      kind: 'write',
      payloadKB: 1,
      asyncAfterEnqueue: true,
      arrival: {
        points: [
          { tS: 0, rps: 2_400 },
          { tS: 600, rps: 2_600 },
        ],
        jitterPct: 0.06,
      },
    },
  ],
  slos: [
    { kind: 'correctness', role: 'push', maxDuplicatePct: 0.5 },
    { kind: 'queueLag', role: 'push', maxS: 60 },
    { kind: 'availability', minPct: 99 },
    { kind: 'cost', maxUsdMo: 13_000 },
  ],
  events: [{ atS: 300, type: 'gradualDegradation', target: { kind: 'thirdparty' }, rampS: 60, maxFactor: 4, durationS: 150 }],
  palette: ['source', 'gateway', 'service', 'cache', 'queue', 'pubsub', 'thirdparty', 'scheduler', 'sql'],
  hints: [
    'Model the digest batch with a scheduler node feeding the same pipeline (a 12,000 rps burst for 20s every 180s).',
    'Tag the send queue with role "push" for the lag and duplicate SLOs.',
    'Provider timeouts mean the push often already reached the device — redelivery without idempotency keys = duplicate pushes.',
    'Keep the consumer drain rate under the provider rate limit or excess sends 429.',
    'A timeout on the queue -> provider edge decides what counts as "timed out" when the provider degrades.',
  ],
}
