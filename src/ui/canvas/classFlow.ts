import type { NodeKind, SchedulerParams, SourceParams } from '../../engine/types'

interface FlowNode {
  id: string
  kind: NodeKind
  params: unknown
}

interface FlowEdge {
  id: string
  from: string
  to: string
  /** Empty = carries all classes reaching `from`. */
  classIds: string[]
}

/**
 * Which request classes flow over each edge, for rendering edges as colored
 * traffic-class lines. Mirrors the engine's routing rule (engine/graph.ts
 * edgesForClass): a class rides an edge when the edge's classIds is empty or
 * names it — reachability walked per class from the sources/schedulers that
 * emit it. Result lists follow `allClassIds` order; edges no class reaches
 * are absent.
 */
export function edgeClassIds(
  nodes: FlowNode[],
  edges: FlowEdge[],
  allClassIds: string[],
): Map<string, string[]> {
  const outEdges = new Map<string, FlowEdge[]>()
  for (const e of edges) {
    const list = outEdges.get(e.from)
    if (list) list.push(e)
    else outEdges.set(e.from, [e])
  }

  const carried = new Map<string, Set<string>>()
  for (const classId of allClassIds) {
    const queue: string[] = []
    for (const n of nodes) {
      if (n.kind === 'source') {
        const p = n.params as SourceParams
        if (p.classIds.length === 0 || p.classIds.includes(classId)) queue.push(n.id)
      } else if (n.kind === 'scheduler') {
        const p = n.params as SchedulerParams
        if ((p.classId || allClassIds[0]) === classId) queue.push(n.id)
      }
    }
    const seen = new Set<string>()
    while (queue.length > 0) {
      const id = queue.shift() as string
      if (seen.has(id)) continue
      seen.add(id)
      for (const e of outEdges.get(id) ?? []) {
        if (e.classIds.length > 0 && !e.classIds.includes(classId)) continue
        let set = carried.get(e.id)
        if (!set) carried.set(e.id, (set = new Set()))
        set.add(classId)
        if (!seen.has(e.to)) queue.push(e.to)
      }
    }
  }

  const result = new Map<string, string[]>()
  for (const [edgeId, set] of carried) {
    result.set(edgeId, allClassIds.filter((c) => set.has(c)))
  }
  return result
}
