import type { ProblemSpec } from '../engine/types'

/**
 * Fan-out-on-write feed. Posting is cheap for the client (async after the
 * publish ack) but every post explodes into ~25 follower-feed writes — the
 * fan-out pipeline, not the post API, is what melts when a celebrity posts.
 */
export const newsFeed: ProblemSpec = {
  id: 'news-feed',
  title: 'Social Feed Fan-out',
  narrative:
    'A social app where users read a precomputed home feed and posts fan out ' +
    'to followers at write time (about 25 feed writes per post). At t=260s a ' +
    'celebrity goes live and posting quadruples for two minutes. Feed reads ' +
    'must stay fast throughout, and the fan-out pipeline must not fall more ' +
    'than 45 seconds behind — stale feeds kill the product.',
  difficulty: 3,
  durationS: 600,
  seed: 11,
  budgetUsdMo: 30_000,
  requestClasses: [
    {
      id: 'feed',
      kind: 'read',
      payloadKB: 25,
      arrival: {
        points: [
          { tS: 0, rps: 12_000 },
          { tS: 260, rps: 13_000 },
          { tS: 380, rps: 17_000 },
          { tS: 600, rps: 14_000 },
        ],
        jitterPct: 0.05,
      },
    },
    {
      id: 'post',
      kind: 'write',
      payloadKB: 3,
      asyncAfterEnqueue: true,
      arrival: {
        points: [
          { tS: 0, rps: 240 },
          { tS: 600, rps: 260 },
        ],
        jitterPct: 0.08,
      },
    },
  ],
  slos: [
    { kind: 'latency', classId: 'feed', pct: 99, maxMs: 150, window: 'rolling60s' },
    { kind: 'latency', classId: 'post', pct: 99, maxMs: 120, window: 'rolling60s' },
    { kind: 'availability', minPct: 99.9 },
    { kind: 'queueLag', role: 'fanout', maxS: 45 },
    { kind: 'cost', maxUsdMo: 30_000 },
  ],
  events: [{ atS: 260, type: 'trafficMultiplier', classId: 'post', factor: 4, durationS: 120 }],
  palette: ['source', 'lb', 'gateway', 'service', 'cache', 'sql', 'nosql', 'queue', 'pubsub', 'streamproc', 'search'],
  hints: [
    'Posts are async after the publish ack — clients only wait for the topic/queue to accept.',
    'A pub/sub topic delivers every post to EACH subscription independently (fan-out to feed writer, indexer…); a point-to-point queue has just one consumer path.',
    'Tag the fan-out topic with role "fanout" so the lag SLO can find it.',
    'The fan-out amplification (~25 feed writes per post) lives on the subscription edge (calls/request).',
    'Autoscale the fan-out consumers: the celebrity spike is 4x for two minutes.',
  ],
}
