import { z } from 'zod'
import type { ProblemSpec } from '../engine/types'

/** Zod schema for user-imported problems; built-ins are TS objects typed as ProblemSpec. */

const arrivalPattern = z.object({
  points: z.array(z.object({ tS: z.number().min(0), rps: z.number().min(0) })).min(1),
  jitterPct: z.number().min(0).max(1).optional(),
  diurnal: z
    .object({
      amplitude: z.number().min(0).max(1),
      periodS: z.number().positive().optional(),
      phaseS: z.number().optional(),
    })
    .optional(),
})

const requestClass = z.object({
  id: z.string().min(1),
  kind: z.enum(['read', 'write', 'stream']),
  payloadKB: z.number().min(0),
  arrival: arrivalPattern,
  asyncAfterEnqueue: z.boolean().optional(),
  writesStoreKB: z.number().min(0).optional(),
})

const slo = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('latency'),
    classId: z.string(),
    pct: z.union([z.literal(50), z.literal(90), z.literal(99), z.literal(99.9)]),
    maxMs: z.number().positive(),
    window: z.enum(['overall', 'rolling60s']),
  }),
  z.object({
    kind: z.literal('availability'),
    classId: z.string().optional(),
    minPct: z.number().min(0).max(100),
    window: z.enum(['overall', 'rolling60s']).optional(),
  }),
  z.object({ kind: z.literal('queueLag'), role: z.string(), maxS: z.number().positive() }),
  z.object({ kind: z.literal('cost'), maxUsdMo: z.number().positive() }),
  z.object({ kind: z.literal('staleness'), classId: z.string().optional(), role: z.string().optional(), maxS: z.number().positive() }),
  z.object({ kind: z.literal('durability'), minCopies: z.number().int().min(1), classId: z.string().optional() }),
  z.object({ kind: z.literal('correctness'), role: z.string().optional(), maxDuplicatePct: z.number().min(0).max(100) }),
])

const nodeTarget = z.object({
  nodeId: z.string().optional(),
  kind: z
    .enum([
      'source', 'cdn', 'lb', 'gateway', 'service', 'cache', 'queue', 'sql', 'nosql', 'objectstore', 'search', 'wsgateway',
      'pubsub', 'thirdparty', 'auth', 'scheduler', 'streamproc',
    ])
    .optional(),
  role: z.string().optional(),
  region: z.string().optional(),
})

const simEvent = z.discriminatedUnion('type', [
  z.object({ atS: z.number().min(0), type: z.literal('killNode'), target: nodeTarget, durationS: z.number().positive() }),
  z.object({
    atS: z.number().min(0),
    type: z.literal('killInstances'),
    target: nodeTarget,
    fraction: z.number().min(0).max(1),
    durationS: z.number().positive(),
  }),
  z.object({
    atS: z.number().min(0),
    type: z.literal('latencyMultiplier'),
    target: nodeTarget,
    factor: z.number().positive(),
    durationS: z.number().positive(),
  }),
  z.object({
    atS: z.number().min(0),
    type: z.literal('trafficMultiplier'),
    classId: z.string().optional(),
    factor: z.number().positive(),
    durationS: z.number().positive(),
  }),
  z.object({ atS: z.number().min(0), type: z.literal('cacheFlush'), target: nodeTarget }),
  z.object({ atS: z.number().min(0), type: z.literal('killRegion'), region: z.string(), durationS: z.number().positive() }),
  z.object({
    atS: z.number().min(0),
    type: z.literal('poisonMessages'),
    target: nodeTarget,
    fraction: z.number().min(0).max(1),
    durationS: z.number().positive(),
  }),
  z.object({
    atS: z.number().min(0),
    type: z.literal('networkPartition'),
    edgeTarget: z.object({
      fromNodeId: z.string().optional(),
      toNodeId: z.string().optional(),
      fromRegion: z.string().optional(),
      toRegion: z.string().optional(),
    }),
    durationS: z.number().positive(),
  }),
  z.object({
    atS: z.number().min(0),
    type: z.literal('grayFailure'),
    target: nodeTarget,
    errorFraction: z.number().min(0).max(1),
    durationS: z.number().positive(),
  }),
  z.object({ atS: z.number().min(0), type: z.literal('killZone'), zone: z.string(), durationS: z.number().positive() }),
  z.object({
    atS: z.number().min(0),
    type: z.literal('gradualDegradation'),
    target: nodeTarget,
    rampS: z.number().positive(),
    maxFactor: z.number().min(1),
    durationS: z.number().positive(),
  }),
])

export const problemSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  narrative: z.string(),
  difficulty: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
  durationS: z.number().positive().max(3600),
  seed: z.number().optional(),
  budgetUsdMo: z.number().positive().optional(),
  requestClasses: z.array(requestClass).min(1),
  slos: z.array(slo).min(1),
  initialDataGB: z.number().min(0).optional(),
  events: z.array(simEvent).optional(),
  palette: z.array(nodeTarget.shape.kind.unwrap()).optional(),
  hints: z.array(z.string()).optional(),
})

export function parseProblem(json: unknown): { problem?: ProblemSpec; error?: string } {
  const result = problemSchema.safeParse(json)
  if (!result.success) {
    const issues = result.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`)
    return { error: issues.join('\n') }
  }
  return { problem: result.data as ProblemSpec }
}
