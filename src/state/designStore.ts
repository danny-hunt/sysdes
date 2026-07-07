import { temporal } from 'zundo'
import { create } from 'zustand'
import { defaultParams, kindDef } from '../catalog'
import type { ArrivalPattern, DesignEdge, DesignGraph, NodeKind, NodeParams } from '../engine/types'

export interface EditorNode {
  id: string
  kind: NodeKind
  label: string
  role?: string
  params: NodeParams
  x: number
  y: number
  /** Freetext "why this choice" annotation — exported, never simulated. */
  rationale?: string
}

export type GroupKind = 'region' | 'zone' | 'boundary' | 'note'

/**
 * A labelled bounding box on the canvas. 'region' and 'zone' boxes stamp
 * membership onto the nodes they geometrically contain (by node center);
 * 'boundary' and 'note' are purely visual.
 */
export interface DesignGroup {
  id: string
  kind: GroupKind
  label: string
  color: string
  x: number
  y: number
  w: number
  h: number
  /** Regions only: round-trip time to other regions (ms). */
  rttMs?: number
  /** Notes only: the sticky-note body. */
  text?: string
}

export const GROUP_PRESETS: Record<GroupKind, { label: string; color: string; w: number; h: number; icon: string }> = {
  region: { label: 'Region', color: '#5b8def', w: 460, h: 320, icon: '🌐' },
  zone: { label: 'Zone', color: '#8b5cf6', w: 340, h: 240, icon: '▦' },
  boundary: { label: 'Boundary', color: '#64748b', w: 380, h: 260, icon: '🛡' },
  note: { label: 'Note', color: '#eab308', w: 200, h: 120, icon: '📝' },
}

export const GROUP_COLORS = ['#5b8def', '#8b5cf6', '#64748b', '#0ea5a3', '#d97706', '#dc2626']

/** Node card footprint used for geometric containment (matches onDrop offsets). */
const NODE_W = 140
const NODE_H = 60

export interface DesignState {
  problemId: string
  nodes: EditorNode[]
  edges: DesignEdge[]
  groups: DesignGroup[]
  /** Per-class arrival-pattern overrides ("what if traffic looked like…"). */
  trafficOverrides: Record<string, ArrivalPattern>

  setProblem: (problemId: string) => void
  setTrafficOverride: (classId: string, pattern: ArrivalPattern | undefined) => void
  addNode: (kind: NodeKind, x: number, y: number) => string
  moveNode: (id: string, x: number, y: number) => void
  updateNode: (id: string, patch: Partial<Pick<EditorNode, 'label' | 'role' | 'rationale'>>) => void
  setParams: (id: string, params: NodeParams) => void
  addEdge: (from: string, to: string) => void
  updateEdge: (id: string, patch: Partial<DesignEdge>) => void
  removeNodes: (ids: string[]) => void
  removeEdges: (ids: string[]) => void
  addGroup: (kind: GroupKind, x?: number, y?: number) => string
  updateGroup: (id: string, patch: Partial<Omit<DesignGroup, 'id'>>) => void
  moveGroup: (id: string, x: number, y: number) => void
  resizeGroup: (id: string, w: number, h: number) => void
  removeGroups: (ids: string[]) => void
  loadDesign: (
    nodes: EditorNode[],
    edges: DesignEdge[],
    trafficOverrides?: Record<string, ArrivalPattern>,
    groups?: DesignGroup[],
  ) => void
  clear: () => void
}

let counter = 0
function freshId(kind: string, existing: { id: string }[]): string {
  for (;;) {
    const id = `${kind}-${++counter}`
    if (!existing.some((n) => n.id === id)) return id
  }
}

export const useDesignStore = create<DesignState>()(
  temporal(
    (set, get) => ({
      problemId: '',
      nodes: [],
      edges: [],
      groups: [],
      trafficOverrides: {},

      setProblem: (problemId) => set({ problemId }),

      setTrafficOverride: (classId, pattern) => {
        const overrides = { ...get().trafficOverrides }
        if (pattern) overrides[classId] = pattern
        else delete overrides[classId]
        set({ trafficOverrides: overrides })
      },

      addNode: (kind, x, y) => {
        const id = freshId(kind, get().nodes)
        const def = kindDef(kind)
        const count = get().nodes.filter((n) => n.kind === kind).length
        const node: EditorNode = {
          id,
          kind,
          label: count > 0 ? `${def.label} ${count + 1}` : def.label,
          params: defaultParams(kind),
          x,
          y,
        }
        set({ nodes: [...get().nodes, node] })
        return id
      },

      moveNode: (id, x, y) =>
        set({ nodes: get().nodes.map((n) => (n.id === id ? { ...n, x, y } : n)) }),

      updateNode: (id, patch) =>
        set({ nodes: get().nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) }),

      setParams: (id, params) =>
        set({ nodes: get().nodes.map((n) => (n.id === id ? { ...n, params } : n)) }),

      addEdge: (from, to) => {
        if (from === to) return
        if (get().edges.some((e) => e.from === from && e.to === to)) return
        const edge: DesignEdge = {
          id: freshId('edge', get().edges),
          from,
          to,
          classIds: [],
          callsPerRequest: 1,
          fanout: 'sequential',
        }
        set({ edges: [...get().edges, edge] })
      },

      updateEdge: (id, patch) =>
        set({ edges: get().edges.map((e) => (e.id === id ? { ...e, ...patch } : e)) }),

      removeNodes: (ids) => {
        const gone = new Set(ids)
        set({
          nodes: get().nodes.filter((n) => !gone.has(n.id)),
          edges: get().edges.filter((e) => !gone.has(e.from) && !gone.has(e.to)),
        })
      },

      removeEdges: (ids) => {
        const gone = new Set(ids)
        set({ edges: get().edges.filter((e) => !gone.has(e.id)) })
      },

      addGroup: (kind, x, y) => {
        const id = freshId(kind, get().groups)
        const preset = GROUP_PRESETS[kind]
        const count = get().groups.filter((g) => g.kind === kind).length
        const group: DesignGroup = {
          id,
          kind,
          label: count > 0 ? `${preset.label} ${count + 1}` : preset.label,
          color: preset.color,
          x: x ?? 80 + count * 40,
          y: y ?? 60 + count * 40,
          w: preset.w,
          h: preset.h,
          ...(kind === 'region' ? { rttMs: 60 } : {}),
          ...(kind === 'note' ? { text: 'Double-click label to edit in the inspector.' } : {}),
        }
        set({ groups: [...get().groups, group] })
        return id
      },

      updateGroup: (id, patch) =>
        set({ groups: get().groups.map((g) => (g.id === id ? { ...g, ...patch } : g)) }),

      moveGroup: (id, x, y) =>
        set({ groups: get().groups.map((g) => (g.id === id ? { ...g, x, y } : g)) }),

      resizeGroup: (id, w, h) =>
        set({ groups: get().groups.map((g) => (g.id === id ? { ...g, w, h } : g)) }),

      removeGroups: (ids) => {
        const gone = new Set(ids)
        set({ groups: get().groups.filter((g) => !gone.has(g.id)) })
      },

      loadDesign: (nodes, edges, trafficOverrides = {}, groups = []) =>
        set({
          // Backfill catalog defaults so params added in newer versions exist.
          nodes: nodes.map((n) => ({ ...n, params: { ...(defaultParams(n.kind) as object), ...(n.params as object) } as NodeParams })),
          edges,
          trafficOverrides,
          groups,
        }),
      clear: () => set({ nodes: [], edges: [], groups: [], trafficOverrides: {} }),
    }),
    { limit: 200, partialize: (s) => ({ nodes: s.nodes, edges: s.edges, groups: s.groups }) },
  ),
)

/** Innermost (smallest-area) group of `kind` containing the node's center. */
function containingGroup(groups: DesignGroup[], kind: GroupKind, cx: number, cy: number): DesignGroup | undefined {
  let best: DesignGroup | undefined
  for (const g of groups) {
    if (g.kind !== kind) continue
    if (cx < g.x || cx > g.x + g.w || cy < g.y || cy > g.y + g.h) continue
    if (!best || g.w * g.h < best.w * best.h) best = g
  }
  return best
}

/** Region/zone membership for one editor node (geometric, by card center). */
export function nodeMembership(
  groups: DesignGroup[],
  node: Pick<EditorNode, 'x' | 'y'>,
): { region?: string; zone?: string } {
  const cx = node.x + NODE_W / 2
  const cy = node.y + NODE_H / 2
  const region = containingGroup(groups, 'region', cx, cy)
  const zone = containingGroup(groups, 'zone', cx, cy)
  // Membership is keyed by the box LABEL: labels are what users control and
  // what problem-scripted events (killRegion/killZone) reference; two boxes
  // with the same label are the same region/zone drawn twice.
  return { ...(region ? { region: region.label } : {}), ...(zone ? { zone: zone.label } : {}) }
}

/** Engine-facing graph (strips editor positions, stamps region/zone membership). */
export function toDesignGraph(
  state: Pick<DesignState, 'nodes' | 'edges'> & { groups?: DesignGroup[] },
): DesignGraph {
  const groups = state.groups ?? []
  const regions: { id: string; label: string; rttMs: number }[] = []
  for (const g of groups) {
    if (g.kind !== 'region') continue
    if (!regions.some((r) => r.id === g.label)) regions.push({ id: g.label, label: g.label, rttMs: g.rttMs ?? 60 })
  }
  return {
    nodes: state.nodes.map((n) => {
      const { id, kind, label, role, params } = n
      return {
        id,
        kind,
        label,
        ...(role ? { role } : {}),
        ...nodeMembership(groups, n),
        params,
      }
    }),
    edges: state.edges,
    ...(regions.length > 0 ? { regions } : {}),
  }
}
