import type { DesignEdge, DesignGraph, DesignNode } from './types'

export interface GraphIssue {
  severity: 'error' | 'warning'
  message: string
  nodeId?: string
  edgeId?: string
}

export interface CompiledGraph {
  nodes: DesignNode[]
  edges: DesignEdge[]
  nodeById: Map<string, DesignNode>
  edgeById: Map<string, DesignEdge>
  outEdges: Map<string, DesignEdge[]>
  inEdges: Map<string, DesignEdge[]>
  /** Node ids in topological order (sources first). */
  topoOrder: string[]
}

/**
 * Validate and index a design graph. The structural graph must be a DAG —
 * retries are temporal feedback inside the engine, never structural edges.
 */
export function compileGraph(graph: DesignGraph): { compiled?: CompiledGraph; issues: GraphIssue[] } {
  const issues: GraphIssue[] = []
  const nodeById = new Map<string, DesignNode>()
  for (const n of graph.nodes) {
    if (nodeById.has(n.id)) issues.push({ severity: 'error', message: `duplicate node id "${n.id}"`, nodeId: n.id })
    nodeById.set(n.id, n)
  }

  const edgeById = new Map<string, DesignEdge>()
  const outEdges = new Map<string, DesignEdge[]>()
  const inEdges = new Map<string, DesignEdge[]>()
  for (const n of graph.nodes) {
    outEdges.set(n.id, [])
    inEdges.set(n.id, [])
  }
  for (const e of graph.edges) {
    if (edgeById.has(e.id)) issues.push({ severity: 'error', message: `duplicate edge id "${e.id}"`, edgeId: e.id })
    edgeById.set(e.id, e)
    if (!nodeById.has(e.from)) issues.push({ severity: 'error', message: `edge "${e.id}" references missing node "${e.from}"`, edgeId: e.id })
    if (!nodeById.has(e.to)) issues.push({ severity: 'error', message: `edge "${e.id}" references missing node "${e.to}"`, edgeId: e.id })
    if (e.from === e.to) issues.push({ severity: 'error', message: `edge "${e.id}" is a self-loop`, edgeId: e.id })
    outEdges.get(e.from)?.push(e)
    inEdges.get(e.to)?.push(e)
  }

  for (const n of graph.nodes) {
    const emitter = n.kind === 'source' || n.kind === 'scheduler'
    if (emitter && (inEdges.get(n.id)?.length ?? 0) > 0) {
      issues.push({ severity: 'error', message: `traffic source "${n.label}" cannot have incoming edges`, nodeId: n.id })
    }
    if (!emitter && (inEdges.get(n.id)?.length ?? 0) === 0) {
      issues.push({ severity: 'warning', message: `"${n.label}" receives no traffic (orphan)`, nodeId: n.id })
    }
    if (n.kind === 'scheduler' && (outEdges.get(n.id)?.length ?? 0) === 0) {
      issues.push({ severity: 'error', message: `scheduler "${n.label}" has no out-edge to send its batch traffic to`, nodeId: n.id })
    }
    if (n.kind === 'nosql') {
      const p = n.params as { replicationFactor: number; readQuorum?: number; writeQuorum?: number }
      if ((p.readQuorum ?? 1) > p.replicationFactor)
        issues.push({ severity: 'error', message: `"${n.label}" read quorum (${p.readQuorum}) exceeds its replication factor (${p.replicationFactor})`, nodeId: n.id })
      if ((p.writeQuorum ?? 1) > p.replicationFactor)
        issues.push({ severity: 'error', message: `"${n.label}" write quorum (${p.writeQuorum}) exceeds its replication factor (${p.replicationFactor})`, nodeId: n.id })
    }
  }

  if (issues.some((i) => i.severity === 'error')) return { issues }

  // Kahn's algorithm for topo order + cycle detection.
  const indegree = new Map<string, number>()
  for (const n of graph.nodes) indegree.set(n.id, inEdges.get(n.id)?.length ?? 0)
  const ready = graph.nodes.filter((n) => indegree.get(n.id) === 0).map((n) => n.id)
  const topoOrder: string[] = []
  while (ready.length > 0) {
    const id = ready.shift()!
    topoOrder.push(id)
    for (const e of outEdges.get(id) ?? []) {
      const d = (indegree.get(e.to) ?? 0) - 1
      indegree.set(e.to, d)
      if (d === 0) ready.push(e.to)
    }
  }
  if (topoOrder.length !== graph.nodes.length) {
    const inCycle = graph.nodes.filter((n) => !topoOrder.includes(n.id))
    issues.push({
      severity: 'error',
      message: `cycle detected involving: ${inCycle.map((n) => n.label).join(', ')}. Retries are configured on edges, not modeled as back-edges.`,
      nodeId: inCycle[0]?.id,
    })
    return { issues }
  }

  return {
    compiled: { nodes: graph.nodes, edges: graph.edges, nodeById, edgeById, outEdges, inEdges, topoOrder },
    issues,
  }
}

/** Out-edges of `from` that carry `classId` (empty classIds = carries all). */
export function edgesForClass(compiled: CompiledGraph, from: string, classId: string): DesignEdge[] {
  return (compiled.outEdges.get(from) ?? []).filter(
    (e) => e.classIds.length === 0 || e.classIds.includes(classId),
  )
}
