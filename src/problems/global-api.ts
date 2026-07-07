import type { ProblemSpec } from '../engine/types'

/**
 * Two-region active-active read API. Draw region boxes: cross-region hops pay
 * the RTT, so serving Europe from us-east alone can never meet the read p99.
 * A zone outage takes down one region's stack mid-run; surviving it means
 * health-checked cross-region failover at the load-balancer layer.
 */
export const globalApi: ProblemSpec = {
  id: 'global-api',
  title: 'Multi-Region Read API',
  narrative:
    'A read-heavy content API with 60% of users in North America and 40% in ' +
    'Europe (90ms RTT apart — a cross-region hop cannot meet the read p99, ' +
    'so each region needs its own serving stack). Traffic follows a daily ' +
    'cycle, compressed here into the 10-minute run (peak x1.4 mid-morning, ' +
    'trough x0.6 overnight). At t=380s availability zone "eu-a" loses power ' +
    'for 90 seconds. European users must keep getting answers, reads must ' +
    'stay fresh, and the footprint has to fit the budget through the trough.',
  difficulty: 5,
  durationS: 600,
  seed: 19,
  budgetUsdMo: 9_000,
  requestClasses: [
    {
      id: 'read',
      kind: 'read',
      payloadKB: 12,
      arrival: {
        points: [
          { tS: 0, rps: 22_000 },
          { tS: 600, rps: 24_000 },
        ],
        jitterPct: 0.05,
        diurnal: { amplitude: 0.4, periodS: 600 },
      },
    },
    {
      id: 'write',
      kind: 'write',
      payloadKB: 4,
      arrival: {
        points: [
          { tS: 0, rps: 700 },
          { tS: 600, rps: 800 },
        ],
        jitterPct: 0.06,
      },
    },
  ],
  slos: [
    { kind: 'latency', classId: 'read', pct: 99, maxMs: 100, window: 'rolling60s' },
    { kind: 'latency', classId: 'write', pct: 99, maxMs: 400, window: 'rolling60s' },
    { kind: 'availability', minPct: 99.5 },
    { kind: 'staleness', classId: 'read', maxS: 2 },
    { kind: 'cost', maxUsdMo: 9_000 },
  ],
  events: [{ atS: 380, type: 'killZone', zone: 'eu-a', durationS: 90 }],
  palette: ['source', 'lb', 'gateway', 'service', 'cache', 'sql', 'nosql'],
  hints: [
    'Two region boxes (~90ms RTT), one traffic source per region with trafficShare 60/40.',
    'Inside each region, draw two zone boxes ("eu-a"/"eu-b", "us-a"/"us-b") and run an API+cache per zone — the outage kills everything in zone "eu-a".',
    'Each region\'s edge LB fans out to that region\'s two zones: health checks shift traffic to the surviving zone within seconds.',
    'Keep databases regional but OUTSIDE the zone boxes (multi-AZ managed stores survive a zone loss).',
    'Route all writes to one primary region\'s database; the other region keeps a local read store for its cache misses.',
    'Autoscale the API tiers: the daily cycle swings load ±40%, and the surviving zone briefly carries its whole region.',
  ],
}
