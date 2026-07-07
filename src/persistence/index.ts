import { z } from 'zod'
import type { DesignGroup, EditorNode } from '../state/designStore'
import type { ArrivalPattern, DesignEdge, NodeKind } from '../engine/types'

/**
 * Design persistence: autosave per problem to localStorage, plus JSON file
 * export/import. Params are validated loosely (record of unknowns) — the
 * catalog defaults fill gaps and the engine tolerates extra keys.
 */

const SCHEMA_VERSION = 2 // v2 adds groups (bounding boxes) + node rationale
const KEY_PREFIX = 'sysdes.design.'

const nodeKinds: [NodeKind, ...NodeKind[]] = [
  'source', 'cdn', 'lb', 'gateway', 'service', 'cache', 'queue', 'sql', 'nosql', 'objectstore', 'search', 'wsgateway',
  'pubsub', 'thirdparty', 'auth', 'scheduler', 'streamproc',
]

const editorNode = z.object({
  id: z.string(),
  kind: z.enum(nodeKinds),
  label: z.string(),
  role: z.string().optional(),
  params: z.record(z.string(), z.unknown()),
  x: z.number(),
  y: z.number(),
  rationale: z.string().optional(),
})

const designGroup = z.object({
  id: z.string(),
  kind: z.enum(['region', 'zone', 'boundary', 'note']),
  label: z.string(),
  color: z.string(),
  x: z.number(),
  y: z.number(),
  w: z.number().positive(),
  h: z.number().positive(),
  rttMs: z.number().min(0).optional(),
  text: z.string().optional(),
})

const designEdge = z.object({
  id: z.string(),
  from: z.string(),
  to: z.string(),
  classIds: z.array(z.string()),
  callsPerRequest: z.number().min(0),
  probability: z.number().min(0).max(1).optional(),
  fanout: z.enum(['sequential', 'parallel']),
  timeoutMs: z.number().positive().optional(),
  retry: z.object({ maxAttempts: z.number().int().min(1), backoffMs: z.number().min(0), multiplier: z.number().optional() }).optional(),
  breaker: z.object({ errorThreshold: z.number().min(0).max(1), openDurationS: z.number().positive(), probeRate: z.number().min(0).max(1) }).optional(),
})

const arrivalPattern = z.object({
  points: z.array(z.object({ tS: z.number().min(0), rps: z.number().min(0) })).min(1),
  jitterPct: z.number().min(0).max(1).optional(),
})

export const designFileSchema = z.object({
  schemaVersion: z.number(),
  problemId: z.string(),
  nodes: z.array(editorNode),
  edges: z.array(designEdge),
  trafficOverrides: z.record(z.string(), arrivalPattern).optional(),
  groups: z.array(designGroup).optional(), // absent in v1 files
})

export interface SavedDesign {
  problemId: string
  nodes: EditorNode[]
  edges: DesignEdge[]
  trafficOverrides: Record<string, ArrivalPattern>
  groups: DesignGroup[]
}

export function saveDesign(
  problemId: string,
  nodes: EditorNode[],
  edges: DesignEdge[],
  trafficOverrides: Record<string, ArrivalPattern> = {},
  groups: DesignGroup[] = [],
): void {
  try {
    localStorage.setItem(
      KEY_PREFIX + problemId,
      JSON.stringify({ schemaVersion: SCHEMA_VERSION, problemId, nodes, edges, trafficOverrides, groups }),
    )
  } catch {
    // Quota/private-mode failures: losing autosave is acceptable.
  }
}

export function loadDesign(problemId: string): SavedDesign | null {
  try {
    const raw = localStorage.getItem(KEY_PREFIX + problemId)
    if (!raw) return null
    const parsed = designFileSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) return null
    return {
      problemId: parsed.data.problemId,
      nodes: parsed.data.nodes as unknown as EditorNode[],
      edges: parsed.data.edges as DesignEdge[],
      trafficOverrides: (parsed.data.trafficOverrides ?? {}) as Record<string, ArrivalPattern>,
      groups: (parsed.data.groups ?? []) as DesignGroup[],
    }
  } catch {
    return null
  }
}

export function hasSavedDesign(problemId: string): boolean {
  try {
    return localStorage.getItem(KEY_PREFIX + problemId) !== null
  } catch {
    return false
  }
}

export function exportDesignJson(
  problemId: string,
  nodes: EditorNode[],
  edges: DesignEdge[],
  trafficOverrides: Record<string, ArrivalPattern> = {},
  groups: DesignGroup[] = [],
): string {
  return JSON.stringify({ schemaVersion: SCHEMA_VERSION, problemId, nodes, edges, trafficOverrides, groups }, null, 2)
}

export function importDesignJson(raw: string): { design?: SavedDesign; error?: string } {
  try {
    const parsed = designFileSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) {
      return { error: parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('\n') }
    }
    return {
      design: {
        problemId: parsed.data.problemId,
        nodes: parsed.data.nodes as unknown as EditorNode[],
        edges: parsed.data.edges as DesignEdge[],
        trafficOverrides: (parsed.data.trafficOverrides ?? {}) as Record<string, ArrivalPattern>,
        groups: (parsed.data.groups ?? []) as DesignGroup[],
      },
    }
  } catch (e) {
    return { error: `not valid JSON: ${(e as Error).message}` }
  }
}

// ---------------------------------------------------------------------------
// Run history: the last few completed runs per problem, for comparison.
// ---------------------------------------------------------------------------

const RUNS_KEY_PREFIX = 'sysdes.runs.'
const MAX_RUNS = 8
export const RUN_SERIES_POINTS = 200

const runRecordSchema = z.object({
  v: z.literal(1),
  id: z.string(),
  endedAtIso: z.string(),
  seed: z.number(),
  grade: z.enum(['A', 'B', 'C', 'D', 'F']),
  pass: z.boolean(),
  totalCostMo: z.number(),
  sloSummaries: z.array(
    z.object({ label: z.string(), pass: z.boolean(), measured: z.number(), target: z.number() }),
  ),
  designSnapshot: z.object({
    nodes: z.array(editorNode),
    edges: z.array(designEdge),
    trafficOverrides: z.record(z.string(), arrivalPattern),
    groups: z.array(designGroup),
  }),
  keySeries: z.array(z.object({ name: z.string(), label: z.string(), points: z.array(z.number()) })),
  changesSummary: z.array(z.string()),
})

export interface RunRecord {
  v: 1
  id: string
  endedAtIso: string
  seed: number
  grade: 'A' | 'B' | 'C' | 'D' | 'F'
  pass: boolean
  totalCostMo: number
  sloSummaries: { label: string; pass: boolean; measured: number; target: number }[]
  designSnapshot: {
    nodes: EditorNode[]
    edges: DesignEdge[]
    trafficOverrides: Record<string, ArrivalPattern>
    groups: DesignGroup[]
  }
  /** Downsampled metric traces (≤ RUN_SERIES_POINTS each) for overlay charts. */
  keySeries: { name: string; label: string; points: number[] }[]
  /** Human lines of "changed from defaults", for design diffing between runs. */
  changesSummary: string[]
}

/** Bucket-max downsample to at most `RUN_SERIES_POINTS` finite values. */
export function downsampleSeries(buf: ArrayLike<number>, length: number): number[] {
  const n = Math.min(length, buf.length)
  if (n <= 0) return []
  const step = Math.max(Math.ceil(n / RUN_SERIES_POINTS), 1)
  const out: number[] = []
  for (let i = 0; i < n; i += step) {
    let v = 0
    for (let j = i; j < Math.min(i + step, n); j++) {
      const x = buf[j] ?? 0
      if (Number.isFinite(x)) v = Math.max(v, x)
    }
    out.push(v)
  }
  return out
}

export function saveRunRecord(problemId: string, record: RunRecord): void {
  try {
    const key = RUNS_KEY_PREFIX + problemId
    const runs = [record, ...loadRunRecords(problemId)].slice(0, MAX_RUNS)
    localStorage.setItem(key, JSON.stringify(runs))
  } catch {
    // Quota/private-mode failures: losing run history is acceptable.
  }
}

export function loadRunRecords(problemId: string): RunRecord[] {
  try {
    const raw = localStorage.getItem(RUNS_KEY_PREFIX + problemId)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .map((r) => runRecordSchema.safeParse(r))
      .filter((r) => r.success)
      .map((r) => r.data as unknown as RunRecord)
  } catch {
    return []
  }
}

/** Best score per problem, for the home screen badges. */
export function saveBestGrade(problemId: string, grade: string): void {
  try {
    const key = `sysdes.grade.${problemId}`
    const order = ['F', 'D', 'C', 'B', 'A']
    const prev = localStorage.getItem(key)
    if (!prev || order.indexOf(grade) > order.indexOf(prev)) localStorage.setItem(key, grade)
  } catch {
    /* ignore */
  }
}

export function bestGrade(problemId: string): string | null {
  try {
    return localStorage.getItem(`sysdes.grade.${problemId}`)
  } catch {
    return null
  }
}
