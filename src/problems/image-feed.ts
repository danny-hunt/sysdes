import type { ProblemSpec } from '../engine/types'

/**
 * Big payloads: the lesson is edge caching and where the egress bill lands.
 * An objectstore brownout punishes designs that serve every image from origin.
 */
export const imageFeed: ProblemSpec = {
  id: 'image-feed',
  title: 'Image Sharing Feed',
  narrative:
    'A photo-sharing app: users scroll an image feed all day and upload photos ' +
    'occasionally. Images are big — bandwidth is the real cost. At t=240s the ' +
    'blob store browns out (4× latency for 90s): your users should barely ' +
    'notice if the edge is doing its job. Watch the bill: serving every image ' +
    'from origin storage is how startups die.',
  difficulty: 2,
  durationS: 600,
  seed: 3,
  budgetUsdMo: 20_000,
  requestClasses: [
    {
      id: 'view',
      kind: 'read',
      payloadKB: 60,
      arrival: {
        points: [
          { tS: 0, rps: 1_500 },
          { tS: 200, rps: 2_500 },
          { tS: 450, rps: 2_500 },
          { tS: 600, rps: 1_800 },
        ],
        jitterPct: 0.04,
      },
    },
    {
      id: 'upload',
      kind: 'write',
      payloadKB: 800,
      arrival: { points: [{ tS: 0, rps: 40 }], jitterPct: 0.1 },
    },
  ],
  slos: [
    { kind: 'latency', classId: 'view', pct: 99, maxMs: 250, window: 'rolling60s' },
    { kind: 'latency', classId: 'upload', pct: 99, maxMs: 2000, window: 'rolling60s' },
    { kind: 'availability', minPct: 99.9 },
    { kind: 'cost', maxUsdMo: 20_000 },
  ],
  events: [{ atS: 240, type: 'latencyMultiplier', target: { kind: 'objectstore' }, factor: 4, durationS: 90 }],
  hints: [
    'A CDN in front of image reads turns most requests into cheap edge hits.',
    'Object-store egress is ~2× CDN egress per GB — and the CDN absorbs most of it.',
    'During the brownout, only cache misses feel the pain. How many misses do you have?',
  ],
}
