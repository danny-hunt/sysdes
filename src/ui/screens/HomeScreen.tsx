import { useRef } from 'react'
import { builtinProblems } from '../../problems'
import type { ProblemSpec } from '../../engine/types'
import { bestGrade, hasSavedDesign, loadDesign } from '../../persistence'
import { useDesignStore } from '../../state/designStore'
import { allProblems, sandboxProblem, useProblemStore } from '../../state/problemStore'
import { useUiStore } from '../../state/uiStore'

export function HomeScreen() {
  const problemState = useProblemStore()
  const setCurrent = useProblemStore((s) => s.setCurrent)
  const importProblem = useProblemStore((s) => s.importProblem)
  const removeCustom = useProblemStore((s) => s.removeCustom)
  const setProblem = useDesignStore((s) => s.setProblem)
  const loadDesignAction = useDesignStore((s) => s.loadDesign)
  const clear = useDesignStore((s) => s.clear)
  const addNode = useDesignStore((s) => s.addNode)
  const openEditor = useUiStore((s) => s.openEditor)
  const fileInput = useRef<HTMLInputElement>(null)

  const open = (p: ProblemSpec, fresh = false) => {
    setCurrent(p)
    setProblem(p.id)
    const saved = fresh ? null : loadDesign(p.id)
    if (saved && saved.nodes.length > 0) {
      loadDesignAction(saved.nodes, saved.edges, saved.trafficOverrides, saved.groups)
    } else {
      clear()
      addNode('source', 60, 200)
    }
    useDesignStore.temporal.getState().clear()
    openEditor()
  }

  const importFile = async (file: File) => {
    try {
      const { ok, error } = importProblem(JSON.parse(await file.text()))
      if (!ok) alert(`Import failed:\n${error}`)
    } catch (e) {
      alert(`Import failed: ${(e as Error).message}`)
    }
  }

  return (
    <div className="home">
      <header className="home-head">
        <h1>sysdes</h1>
        <p className="muted">
          Design the system, then watch it survive the traffic — or not. Pick a problem, wire up components, run the
          simulation, get graded against the SLOs.
        </p>
      </header>
      <div className="home-grid">
        {allProblems(problemState).map((p) => {
          const grade = bestGrade(p.id)
          const custom = !builtinProblems.some((b) => b.id === p.id)
          return (
            <div key={p.id} className="problem-card" onClick={() => open(p)}>
              <div className="problem-card-head">
                <span className="problem-title">{p.title}</span>
                <span className="problem-difficulty">{'●'.repeat(p.difficulty)}{'○'.repeat(5 - p.difficulty)}</span>
              </div>
              <p className="problem-narrative">{p.narrative.slice(0, 140)}…</p>
              <div className="problem-chips">
                {p.slos.slice(0, 3).map((s, i) => (
                  <span key={i} className="chip">
                    {s.kind === 'latency' && `p${s.pct} < ${s.maxMs}ms`}
                    {s.kind === 'availability' && `≥ ${s.minPct}%`}
                    {s.kind === 'queueLag' && `lag ≤ ${s.maxS}s`}
                    {s.kind === 'cost' && `≤ $${(s.maxUsdMo / 1000).toFixed(0)}k/mo`}
                    {s.kind === 'staleness' && `stale ≤ ${s.maxS}s`}
                    {s.kind === 'durability' && `${s.minCopies}+ copies`}
                    {s.kind === 'correctness' && `dupes ≤ ${s.maxDuplicatePct}%`}
                  </span>
                ))}
                {grade && <span className={`chip grade grade-${grade}`}>best: {grade}</span>}
              </div>
              <div className="problem-actions">
                {hasSavedDesign(p.id) && (
                  <button
                    className="ghost tiny"
                    onClick={(e) => {
                      e.stopPropagation()
                      open(p, true)
                    }}
                  >
                    start fresh
                  </button>
                )}
                {custom && (
                  <button
                    className="ghost tiny danger-text"
                    onClick={(e) => {
                      e.stopPropagation()
                      removeCustom(p.id)
                    }}
                  >
                    delete
                  </button>
                )}
              </div>
            </div>
          )
        })}
        <div className="problem-card sandbox" onClick={() => open(sandboxProblem())}>
          <div className="problem-card-head">
            <span className="problem-title">🧪 Sandbox</span>
          </div>
          <p className="problem-narrative">Free play. Build anything, throw steady load at it, no grades.</p>
        </div>
        <div className="problem-card import-card" onClick={() => fileInput.current?.click()}>
          <div className="problem-card-head">
            <span className="problem-title">＋ Import problem…</span>
          </div>
          <p className="problem-narrative">Load a problem spec JSON (see the docs for the format).</p>
          <input
            ref={fileInput}
            type="file"
            accept=".json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void importFile(f)
              e.target.value = ''
            }}
          />
        </div>
      </div>
    </div>
  )
}
