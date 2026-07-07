import { create } from 'zustand'

export type Screen = 'home' | 'editor'

export interface SelectionChange {
  id: string
  selected: boolean
}

export interface UiState {
  screen: Screen
  /** Multi-selection (marquee / shift-click); singles derived below. */
  selectedNodeIds: string[]
  selectedEdgeIds: string[]
  /** Exactly-one-selected convenience values (null when 0 or many). */
  selectedNodeId: string | null
  selectedEdgeId: string | null
  /** Bounding-box selection (always single; boxes ignore multi-select). */
  selectedGroupId: string | null
  metricsDrawerOpen: boolean
  pinnedNodeId: string | null

  goHome: () => void
  openEditor: () => void
  /** Programmatic single-select (ticker, scorecard, palette). */
  selectNode: (id: string | null) => void
  selectEdge: (id: string | null) => void
  selectGroup: (id: string | null) => void
  /** Batched selection deltas from React Flow. */
  applyNodeSelection: (changes: SelectionChange[]) => void
  applyEdgeSelection: (changes: SelectionChange[]) => void
  applyGroupSelection: (changes: SelectionChange[]) => void
  clearSelection: () => void
  toggleMetricsDrawer: () => void
  pinNode: (id: string | null) => void
}

function withDerived(nodeIds: string[], edgeIds: string[]) {
  return {
    selectedNodeIds: nodeIds,
    selectedEdgeIds: edgeIds,
    selectedNodeId: nodeIds.length === 1 ? nodeIds[0]! : null,
    selectedEdgeId: edgeIds.length === 1 ? edgeIds[0]! : null,
  }
}

function applyChanges(current: string[], changes: SelectionChange[]): string[] {
  const set = new Set(current)
  for (const ch of changes) {
    if (ch.selected) set.add(ch.id)
    else set.delete(ch.id)
  }
  return [...set]
}

export const useUiStore = create<UiState>()((set) => ({
  screen: 'home',
  selectedNodeIds: [],
  selectedEdgeIds: [],
  selectedNodeId: null,
  selectedEdgeId: null,
  selectedGroupId: null,
  metricsDrawerOpen: false,
  pinnedNodeId: null,

  goHome: () => set({ screen: 'home' }),
  openEditor: () => set({ screen: 'editor' }),
  selectNode: (id) => set({ ...withDerived(id ? [id] : [], []), selectedGroupId: null }),
  selectEdge: (id) => set({ ...withDerived([], id ? [id] : []), selectedGroupId: null }),
  selectGroup: (id) => set({ ...withDerived([], []), selectedGroupId: id }),
  applyNodeSelection: (changes) =>
    set((s) => withDerived(applyChanges(s.selectedNodeIds, changes), s.selectedEdgeIds)),
  applyEdgeSelection: (changes) =>
    set((s) => withDerived(s.selectedNodeIds, applyChanges(s.selectedEdgeIds, changes))),
  applyGroupSelection: (changes) =>
    set((s) => {
      let id = s.selectedGroupId
      for (const ch of changes) {
        if (ch.selected) id = ch.id
        else if (id === ch.id) id = null
      }
      return { selectedGroupId: id }
    }),
  clearSelection: () => set({ ...withDerived([], []), selectedGroupId: null }),
  toggleMetricsDrawer: () => set((s) => ({ metricsDrawerOpen: !s.metricsDrawerOpen })),
  pinNode: (id) => set({ pinnedNodeId: id }),
}))
