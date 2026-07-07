import { useMemo, useRef } from 'react'
import { nodeCostMo } from '../../catalog'
import { compileGraph } from '../../engine/graph'
import type { NodeParams } from '../../engine/types'
import { exportDesignJson, importDesignJson, saveDesign } from '../../persistence'
import { toDesignGraph, useDesignStore } from '../../state/designStore'
import { useProblemStore } from '../../state/problemStore'
import { useSimStore } from '../../state/simStore'
import { useUiStore } from '../../state/uiStore'
import { startSimulation, stopSimulation } from '../sim/simClient'

export function TopBar() {
  const problem = useProblemStore((s) => s.current)
  const nodes = useDesignStore((s) => s.nodes)
  const edges = useDesignStore((s) => s.edges)
  const trafficOverrides = useDesignStore((s) => s.trafficOverrides)
  const groups = useDesignStore((s) => s.groups)
  const loadDesignAction = useDesignStore((s) => s.loadDesign)
  const goHome = useUiStore((s) => s.goHome)
  const mode = useSimStore((s) => s.mode)
  const fileInput = useRef<HTMLInputElement>(null)

  const totalCost = useMemo(
    () => nodes.reduce((sum, n) => sum + nodeCostMo(n.kind, n.params as NodeParams), 0),
    [nodes],
  )

  const issues = useMemo(() => compileGraph(toDesignGraph({ nodes, edges })).issues, [nodes, edges])
  const errors = issues.filter((i) => i.severity === 'error')
  const overBudget = problem?.budgetUsdMo !== undefined && totalCost > problem.budgetUsdMo

  const undo = () => useDesignStore.temporal.getState().undo()
  const redo = () => useDesignStore.temporal.getState().redo()

  const exportJson = () => {
    if (!problem) return
    const blob = new Blob([exportDesignJson(problem.id, nodes, edges, trafficOverrides, groups)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${problem.id}-design.json`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const importJson = async (file: File) => {
    const { design, error } = importDesignJson(await file.text())
    if (!design) {
      alert(`Import failed:\n${error}`)
      return
    }
    loadDesignAction(design.nodes, design.edges, design.trafficOverrides, design.groups)
  }

  const run = (seed?: number) => {
    if (!problem) return
    if (errors.length > 0) {
      alert(`Fix design errors first:\n${errors.map((e) => `• ${e.message}`).join('\n')}`)
      return
    }
    saveDesign(problem.id, nodes, edges, trafficOverrides, groups)
    startSimulation(seed)
  }

  return (
    <header className="topbar">
      <button className="ghost" onClick={() => { stopSimulation(); goHome() }}>
        ← Problems
      </button>
      <span className="topbar-title">{problem?.title ?? 'sysdes'}</span>
      <span className={`topbar-cost ${overBudget ? 'over' : ''}`}>
        ${Math.round(totalCost).toLocaleString()}/mo
        {problem?.budgetUsdMo !== undefined && <span className="muted"> / ${problem.budgetUsdMo.toLocaleString()}</span>}
      </span>
      {errors.length > 0 ? (
        <span className="topbar-issues" title={errors.map((e) => e.message).join('\n')}>
          ⚠ {errors.length} error{errors.length > 1 ? 's' : ''}
        </span>
      ) : (
        <span className="topbar-issues ok">✓ valid</span>
      )}
      <div className="topbar-spacer" />
      {mode === 'edit' && (
        <>
          <button className="ghost" onClick={undo} title="Undo (⌘Z)">
            ↩
          </button>
          <button className="ghost" onClick={redo} title="Redo (⇧⌘Z)">
            ↪
          </button>
          <button className="ghost" onClick={exportJson}>
            Export
          </button>
          <button className="ghost" onClick={() => fileInput.current?.click()}>
            Import
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void importJson(f)
              e.target.value = ''
            }}
          />
          <button className="primary" onClick={() => run()} disabled={!problem}>
            ▶ Run simulation
          </button>
          <button
            className="ghost"
            onClick={() => run(Math.floor(Math.random() * 1_000_000_000) + 1)}
            disabled={!problem}
            title="Run with a random seed — check the design passes robustly, not by luck"
          >
            🎲
          </button>
        </>
      )}
      {mode === 'sim' && (
        <button className="ghost" onClick={stopSimulation}>
          ■ Back to editing
        </button>
      )}
    </header>
  )
}
