import { ReactFlowProvider } from '@xyflow/react'
import { useEffect } from 'react'
import { saveDesign } from '../../persistence'
import { useDesignStore } from '../../state/designStore'
import { useProblemStore } from '../../state/problemStore'
import { useSimStore } from '../../state/simStore'
import { DesignCanvas } from '../canvas/DesignCanvas'
import { ChangesLog } from '../panels/ChangesLog'
import { CostPanel } from '../panels/CostPanel'
import { RunsPanel } from '../panels/RunsPanel'
import { Inspector } from '../panels/Inspector'
import { Palette } from '../panels/Palette'
import { SweepPanel } from '../panels/SweepPanel'
import { TopBar } from '../panels/TopBar'
import { MetricsDrawer } from '../sim/MetricsDrawer'
import { ScorecardModal } from '../sim/ScorecardModal'
import { setSimRunning, stopSimulation } from '../sim/simClient'
import { SloTicker } from '../sim/SloTicker'
import { TransportBar } from '../sim/TransportBar'

export function EditorScreen() {
  const mode = useSimStore((s) => s.mode)
  const workerError = useSimStore((s) => s.workerError)

  // Autosave on design changes (debounced).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const unsub = useDesignStore.subscribe((s) => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        const problemId = useProblemStore.getState().current?.id
        if (problemId) saveDesign(problemId, s.nodes, s.edges, s.trafficOverrides, s.groups)
      }, 800)
    })
    return () => {
      unsub()
      if (timer) clearTimeout(timer)
    }
  }, [])

  // Keyboard: undo/redo, space = play/pause in sim, escape = exit sim.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      if (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA') return
      const sim = useSimStore.getState()
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) useDesignStore.temporal.getState().redo()
        else useDesignStore.temporal.getState().undo()
      }
      if (e.key === ' ' && sim.mode === 'sim') {
        e.preventDefault()
        setSimRunning(!sim.running)
      }
      if (e.key === 'Escape' && sim.mode === 'sim') stopSimulation()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="editor-screen">
      <TopBar />
      {workerError && <div className="worker-error">simulation failed: {workerError}</div>}
      <div className="editor-body">
        {mode === 'edit' ? <Palette /> : null}
        <div className="editor-center">
          {mode === 'sim' && <SloTicker />}
          <ReactFlowProvider>
            <DesignCanvas />
          </ReactFlowProvider>
          {mode === 'edit' && (
            <div className="corner-panels">
              <SweepPanel />
              <CostPanel />
              <ChangesLog />
              <RunsPanel />
            </div>
          )}
          {mode === 'sim' && <TransportBar />}
        </div>
        {mode === 'edit' ? <Inspector /> : <MetricsDrawer />}
      </div>
      <ScorecardModal />
    </div>
  )
}
