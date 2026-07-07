import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  SelectionMode,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type NodeChange,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { useCallback, useMemo } from 'react'
import { compileGraph } from '../../engine/graph'
import type { NodeKind } from '../../engine/types'
import { nodeMembership, toDesignGraph, useDesignStore } from '../../state/designStore'
import { useProblemStore } from '../../state/problemStore'
import { simData, simSeriesAt, useSimStore, viewTick } from '../../state/simStore'
import { useUiStore } from '../../state/uiStore'
import { classColor } from '../classColors'
import { ClassLegend, TitleBlock } from './CanvasOverlays'
import { ClassEdge, type ClassEdgeType, type EdgeLabelPart } from './ClassEdge'
import { edgeClassIds } from './classFlow'
import { GroupNode, type GroupNodeType } from './GroupNode'
import { statLine, SysNode, type SysNodeData, type SysNodeType } from './SysNode'

const nodeTypes = { sys: SysNode, groupBox: GroupNode }
const edgeTypes = { class: ClassEdge }

type CanvasNode = SysNodeType | GroupNodeType

export function DesignCanvas() {
  const nodes = useDesignStore((s) => s.nodes)
  const edges = useDesignStore((s) => s.edges)
  const groups = useDesignStore((s) => s.groups)
  const moveNode = useDesignStore((s) => s.moveNode)
  const removeNodes = useDesignStore((s) => s.removeNodes)
  const removeEdges = useDesignStore((s) => s.removeEdges)
  const addEdgeAction = useDesignStore((s) => s.addEdge)
  const addNode = useDesignStore((s) => s.addNode)
  const moveGroup = useDesignStore((s) => s.moveGroup)
  const resizeGroup = useDesignStore((s) => s.resizeGroup)
  const removeGroups = useDesignStore((s) => s.removeGroups)
  const selectNode = useUiStore((s) => s.selectNode)
  const clearSelection = useUiStore((s) => s.clearSelection)
  const applyNodeSelection = useUiStore((s) => s.applyNodeSelection)
  const applyEdgeSelection = useUiStore((s) => s.applyEdgeSelection)
  const applyGroupSelection = useUiStore((s) => s.applyGroupSelection)
  const selectedNodeIds = useUiStore((s) => s.selectedNodeIds)
  const selectedEdgeIds = useUiStore((s) => s.selectedEdgeIds)
  const selectedGroupId = useUiStore((s) => s.selectedGroupId)
  const mode = useSimStore((s) => s.mode)
  const tickVersion = useSimStore((s) => s.tickVersion)
  const viewTimeS = useSimStore((s) => s.viewTimeS)
  const problem = useProblemStore((s) => s.current)
  const { screenToFlowPosition } = useReactFlow()

  const allClassIds = useMemo(() => (problem?.requestClasses ?? []).map((c) => c.id), [problem])
  // Which classes flow over each edge -> the edge's line color(s).
  const edgeClasses = useMemo(() => edgeClassIds(nodes, edges, allClassIds), [nodes, edges, allClassIds])

  const issues = useMemo(() => {
    const map = new Map<string, string>()
    const { issues } = compileGraph(toDesignGraph({ nodes, edges }))
    for (const i of issues) {
      if (i.nodeId) map.set(i.nodeId, i.message)
      if (i.edgeId) map.set(`e:${i.edgeId}`, i.message)
    }
    return map
  }, [nodes, edges])

  const simMode = mode === 'sim'

  const rfGroupNodes: GroupNodeType[] = useMemo(
    () =>
      groups.map((g) => ({
        id: g.id,
        type: 'groupBox' as const,
        position: { x: g.x, y: g.y },
        width: g.w,
        height: g.h,
        zIndex: g.kind === 'note' ? -5 : -10,
        className: 'group-node',
        dragHandle: g.kind === 'note' ? undefined : '.group-box-label',
        data: {
          kind: g.kind,
          label: g.label,
          color: g.color,
          text: g.text,
          rttMs: g.kind === 'region' ? g.rttMs ?? 60 : undefined,
          editable: !simMode,
        },
        selected: selectedGroupId === g.id,
      })),
    [groups, selectedGroupId, simMode],
  )

  const rfNodes: CanvasNode[] = useMemo(() => {
    const tick = simMode ? viewTick() : 0
    return nodes.map((n) => {
      const data: SysNodeData = {
        kind: n.kind,
        label: n.label,
        statLine: statLine(n.kind, n.params),
        issue: issues.get(n.id),
        rationale: n.rationale,
        regionColor: groupColorFor(groups, n),
      }
      if (simMode && simData.ticksFilled > 0) {
        data.heat = simSeriesAt(`n.${n.id}.util`, tick)
        data.dead = simSeriesAt(`n.${n.id}.instances`, tick) === 0 && n.kind !== 'source'
        data.dropping = simSeriesAt(`n.${n.id}.dropped`, tick) > 0.5
        data.gray = simSeriesAt(`n.${n.id}.gray`, tick) > 0.01
        const inst = simSeriesAt(`n.${n.id}.instances`, tick)
        const p99 = simSeriesAt(`n.${n.id}.p99ms`, tick)
        data.extraLine =
          n.kind === 'source' || n.kind === 'scheduler'
            ? `${fmtRps(simSeriesAt(`n.${n.id}.served`, tick))} out`
            : `${fmtRps(simSeriesAt(`n.${n.id}.in`, tick))} · ${inst ? `${Math.round(inst)}× · ` : ''}p99 ${fmtMs(p99)}`
        if (n.kind === 'sql' || n.kind === 'nosql' || n.kind === 'objectstore') {
          const dataGB = simSeriesAt(`n.${n.id}.dataGB`, tick)
          if (dataGB > 0.01) data.extraLine += ` · ${fmtGB(dataGB)}`
        }
      }
      return {
        id: n.id,
        type: 'sys' as const,
        position: { x: n.x, y: n.y },
        data,
        selected: selectedNodeIds.includes(n.id),
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, groups, issues, selectedNodeIds, simMode, tickVersion, viewTimeS])

  const rfEdges: ClassEdgeType[] = useMemo(() => {
    const tick = simMode ? viewTick() : 0
    // Per-source totals so each edge can show its share of the node's fan-out.
    const outTotals = new Map<string, number>()
    const outCounts = new Map<string, number>()
    if (simMode && simData.ticksFilled > 0) {
      for (const e of edges) {
        outTotals.set(e.from, (outTotals.get(e.from) ?? 0) + simSeriesAt(`e.${e.id}.rps`, tick))
        outCounts.set(e.from, (outCounts.get(e.from) ?? 0) + 1)
      }
    }
    return edges.map((e) => {
      // Traffic-class line colors: 1-2 classes get their own lines; 3+ (or
      // none) collapse to neutral ink so the drawing stays readable.
      const carried = edgeClasses.get(e.id) ?? []
      let colors = carried.length >= 1 && carried.length <= 2 ? carried.map((c) => classColor(c, allClassIds)) : []
      let width = 1.5
      let animated = false
      const labelParts: EdgeLabelPart[] = []
      if (simMode && simData.ticksFilled > 0) {
        const rps = simSeriesAt(`e.${e.id}.rps`, tick)
        width = rps > 0 ? Math.min(1 + Math.log10(1 + rps) * 2.2, 10) : 1
        animated = rps > 0
        let label = rps >= 1 ? fmtRps(rps) : undefined
        // Share of the upstream node's outgoing traffic.
        const total = outTotals.get(e.from) ?? 0
        if (label && total > 0 && (outCounts.get(e.from) ?? 0) > 1) {
          label = `${label} · ${Math.round((rps / total) * 100)}%`
        }
        // Fault states trump class colors for the whole edge.
        const partition = simSeriesAt(`e.${e.id}.partition`, tick)
        const breaker = simSeriesAt(`e.${e.id}.breaker`, tick)
        if (partition === 1) {
          colors = ['var(--red)']
          label = '✂ partition'
          animated = false
        } else if (breaker === 1) {
          colors = ['var(--red)']
          label = '⛔ open'
          animated = false
        } else if (breaker === 0.5) {
          colors = ['var(--amber)']
          label = `probe ${label ?? ''}`
        } else if (simSeriesAt(`e.${e.id}.retries`, tick) > 0.5) {
          colors = ['var(--amber)']
        }
        if (label) labelParts.push({ text: label, color: colors.length === 1 && colors[0]?.startsWith('var') ? colors[0] : undefined })
      } else {
        // Edit mode: make the intended routing visible before running.
        for (const cid of e.classIds) labelParts.push({ text: cid, color: classColor(cid, allClassIds) })
        if (e.probability !== undefined && e.probability < 1) labelParts.push({ text: `${Math.round(e.probability * 100)}%` })
        if (e.retry) labelParts.push({ text: '↻' })
        if (e.breaker) labelParts.push({ text: '⛉' })
      }
      return {
        id: e.id,
        type: 'class' as const,
        source: e.from,
        target: e.to,
        animated,
        selected: selectedEdgeIds.includes(e.id),
        data: { colors, width, labelParts },
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edges, edgeClasses, allClassIds, selectedEdgeIds, simMode, tickVersion, viewTimeS])

  // Selection must keep working during simulation (it's how chaos targets and
  // metric pins are chosen); only structural edits are blocked in sim mode.
  const onNodesChange = useCallback(
    (changes: NodeChange<CanvasNode>[]) => {
      const groupIds = new Set(useDesignStore.getState().groups.map((g) => g.id))
      const removed: string[] = []
      const removedGroups: string[] = []
      const selection: { id: string; selected: boolean }[] = []
      const groupSelection: { id: string; selected: boolean }[] = []
      for (const ch of changes) {
        const isGroup = 'id' in ch && groupIds.has(ch.id)
        if (ch.type === 'position' && ch.position && !simMode) {
          if (isGroup) moveGroup(ch.id, ch.position.x, ch.position.y)
          else moveNode(ch.id, ch.position.x, ch.position.y)
        }
        if (ch.type === 'dimensions' && ch.dimensions && isGroup && !simMode) {
          const g = useDesignStore.getState().groups.find((x) => x.id === ch.id)
          if (g && (Math.abs(g.w - ch.dimensions.width) > 0.5 || Math.abs(g.h - ch.dimensions.height) > 0.5)) {
            resizeGroup(ch.id, ch.dimensions.width, ch.dimensions.height)
          }
        }
        if (ch.type === 'remove' && !simMode) (isGroup ? removedGroups : removed).push(ch.id)
        if (ch.type === 'select') (isGroup ? groupSelection : selection).push({ id: ch.id, selected: ch.selected })
      }
      // Marquee sweeps ignore boxes: if real nodes got selected in the same
      // batch, only group DEselects go through.
      const marquee = selection.some((s) => s.selected)
      const groupChanges = marquee ? groupSelection.filter((s) => !s.selected) : groupSelection
      if (selection.length > 0) applyNodeSelection(selection)
      if (groupChanges.length > 0) applyGroupSelection(groupChanges)
      if (removed.length > 0) removeNodes(removed)
      if (removedGroups.length > 0) removeGroups(removedGroups)
    },
    [simMode, moveNode, removeNodes, applyNodeSelection, moveGroup, resizeGroup, removeGroups, applyGroupSelection],
  )

  const onEdgesChange = useCallback(
    (changes: EdgeChange<Edge>[]) => {
      const removed: string[] = []
      const selection: { id: string; selected: boolean }[] = []
      for (const ch of changes) {
        if (ch.type === 'remove' && !simMode) removed.push(ch.id)
        if (ch.type === 'select') selection.push({ id: ch.id, selected: ch.selected })
      }
      if (selection.length > 0) applyEdgeSelection(selection)
      if (removed.length > 0) removeEdges(removed)
    },
    [simMode, removeEdges, applyEdgeSelection],
  )

  const onConnect = useCallback(
    (conn: Connection) => {
      if (simMode) return
      if (conn.source && conn.target) addEdgeAction(conn.source, conn.target)
    },
    [simMode, addEdgeAction],
  )

  const onDrop = useCallback(
    (ev: React.DragEvent) => {
      if (simMode) return
      const kind = ev.dataTransfer.getData('application/sysdes-kind') as NodeKind
      if (!kind) return
      ev.preventDefault()
      const pos = screenToFlowPosition({ x: ev.clientX, y: ev.clientY })
      const id = addNode(kind, pos.x - 70, pos.y - 30)
      selectNode(id)
    },
    [simMode, addNode, screenToFlowPosition, selectNode],
  )

  return (
    <div className="canvas-wrap" onDrop={onDrop} onDragOver={(e) => e.preventDefault()}>
      <ReactFlow
        nodes={[...rfGroupNodes, ...rfNodes]}
        edges={rfEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onPaneClick={() => {
          clearSelection()
        }}
        nodesDraggable={!simMode}
        nodesConnectable={!simMode}
        elementsSelectable
        deleteKeyCode={simMode ? null : ['Backspace', 'Delete']}
        selectionOnDrag
        selectionMode={SelectionMode.Partial}
        multiSelectionKeyCode={['Shift', 'Meta']}
        panOnDrag={[1, 2]}
        panOnScroll
        fitView
        proOptions={{ hideAttribution: true }}
        colorMode="dark"
      >
        {/* Drafting grid: fine 12px minor lines under a 60px major grid. */}
        <Background id="grid-minor" variant={BackgroundVariant.Lines} gap={12} color="rgba(216, 233, 244, 0.05)" />
        <Background id="grid-major" variant={BackgroundVariant.Lines} gap={60} color="rgba(216, 233, 244, 0.09)" />
        <Controls showInteractive={false} />
        <ClassLegend />
        <TitleBlock />
      </ReactFlow>
    </div>
  )
}

/** Region tint for a node card (visual confirmation of box membership). */
function groupColorFor(
  groups: ReturnType<typeof useDesignStore.getState>['groups'],
  node: { x: number; y: number },
): string | undefined {
  const { region } = nodeMembership(groups, node)
  return region ? groups.find((g) => g.label === region)?.color : undefined
}

export function fmtRps(x: number): string {
  if (x >= 1_000_000) return `${(x / 1_000_000).toFixed(1)}M rps`
  if (x >= 10_000) return `${Math.round(x / 1000)}k rps`
  if (x >= 1_000) return `${(x / 1000).toFixed(1)}k rps`
  return `${Math.round(x)} rps`
}

export function fmtGB(x: number): string {
  if (x >= 1000) return `${(x / 1000).toFixed(1)}TB`
  if (x >= 10) return `${Math.round(x)}GB`
  return `${x.toFixed(1)}GB`
}

export function fmtMs(x: number): string {
  if (x >= 10_000) return `${(x / 1000).toFixed(0)}s`
  if (x >= 1_000) return `${(x / 1000).toFixed(1)}s`
  if (x >= 100) return `${Math.round(x)}ms`
  return `${x.toFixed(1)}ms`
}
