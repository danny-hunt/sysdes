import { kindDef } from '../catalog'
import type { ArrivalPattern, DesignEdge } from '../engine/types'
import type { EditorNode } from '../state/designStore'
import { getPath } from './paramPath'

/**
 * Derives "everything changed away from catalog defaults" for a design.
 * Shared by the ChangesLog panel (live view) and run records (persisted
 * summary of the design as it was run).
 */

export interface ChangeRow {
  key: string
  target: { nodeId?: string; edgeId?: string }
  label: string
  detail: string
}

function fmtVal(v: unknown): string {
  if (v === undefined) return 'off'
  if (typeof v === 'boolean') return v ? 'on' : 'off'
  if (typeof v === 'number') return v >= 10_000 ? v.toLocaleString() : String(v)
  if (typeof v === 'object') return 'custom'
  return String(v)
}

export function deriveChanges(
  nodes: EditorNode[],
  edges: DesignEdge[],
  trafficOverrides: Record<string, ArrivalPattern>,
): ChangeRow[] {
  const out: ChangeRow[] = []
  for (const n of nodes) {
    const def = kindDef(n.kind)
    if (n.role) {
      out.push({ key: `${n.id}:role`, target: { nodeId: n.id }, label: `${n.label} · role`, detail: `"${n.role}"` })
    }
    // Groups gated by an off-by-default toggle (autoscaling): the toggle row
    // records the change; per-field rows would just be noise.
    const gatedGroups = new Set(
      def.fields
        .filter((t) => t.togglesGroup && getPath(def.defaults, t.key) === undefined)
        .map((t) => t.togglesGroup!),
    )
    // Scheduler's "rides class" picker is an Inspector special case (dynamic
    // options), so it has no catalog field to diff against.
    if (n.kind === 'scheduler') {
      const classId = (n.params as { classId?: string }).classId
      if (classId) {
        out.push({ key: `${n.id}:classId`, target: { nodeId: n.id }, label: `${n.label} · rides class`, detail: `"${classId}"` })
      }
    }
    for (const f of def.fields) {
      if (f.group && gatedGroups.has(f.group)) continue
      const cur = getPath(n.params, f.key)
      const dft = getPath(def.defaults, f.key)
      const bothNumbers = typeof cur === 'number' && typeof dft === 'number'
      const changed = f.togglesGroup
        ? (cur !== undefined) !== (dft !== undefined)
        : bothNumbers
          ? Math.abs(cur - dft) > 1e-9
          : JSON.stringify(cur) !== JSON.stringify(dft)
      if (!changed) continue
      out.push({
        key: `${n.id}:${f.key}`,
        target: { nodeId: n.id },
        label: `${n.label} · ${f.label}`,
        detail: `${fmtVal(dft)} → ${fmtVal(cur)}${f.unit ? ` ${f.unit}` : ''}`,
      })
    }
  }
  for (const [classId] of Object.entries(trafficOverrides)) {
    out.push({
      key: `traffic:${classId}`,
      target: { nodeId: nodes.find((n) => n.kind === 'source')?.id },
      label: `input traffic · ${classId}`,
      detail: 'custom arrival curve',
    })
  }
  for (const e of edges) {
    const parts: string[] = []
    if (e.classIds.length > 0) parts.push(`classes: ${e.classIds.join(', ')}`)
    if (e.callsPerRequest !== 1) parts.push(`${e.callsPerRequest} calls/req`)
    if (e.probability !== undefined && e.probability < 1) parts.push(`${Math.round(e.probability * 100)}% traversal`)
    if (e.fanout === 'parallel') parts.push('parallel')
    if (e.timeoutMs) parts.push(`timeout ${e.timeoutMs}ms`)
    if (e.retry) parts.push(`retry ×${e.retry.maxAttempts}`)
    if (e.breaker) parts.push('breaker')
    if (parts.length === 0) continue
    out.push({
      key: `edge:${e.id}`,
      target: { edgeId: e.id },
      label: `${e.from} → ${e.to}`,
      detail: parts.join(' · '),
    })
  }
  return out
}

/** One-line-per-change form used by run records. */
export function changeLines(rows: ChangeRow[]): string[] {
  return rows.map((r) => `${r.label}: ${r.detail}`)
}
