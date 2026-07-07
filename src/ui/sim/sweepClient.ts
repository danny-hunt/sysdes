import { toDesignGraph, useDesignStore } from '../../state/designStore'
import { useSweepStore } from '../../state/sweepStore'
import type { FromSweepWorker, ToSweepWorker } from '../../worker/protocol'
import { problemWithOverrides } from './simClient'

/**
 * UI-side owner of the (short-lived) sweep worker. Separate from the sim
 * worker so a sweep can never disturb a live run.
 */

let worker: Worker | null = null

export function startSweep(): void {
  cancelSweep()
  const problem = problemWithOverrides()
  if (!problem) return
  const store = useSweepStore.getState()
  const design = toDesignGraph(useDesignStore.getState())
  const axes = store.axes
  if (axes.length === 0) return

  worker = new Worker(new URL('../../worker/sweep.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (ev: MessageEvent<FromSweepWorker>) => {
    const msg = ev.data
    switch (msg.t) {
      case 'sweepProgress':
        useSweepStore.getState().setProgress(msg.done, msg.total)
        break
      case 'sweepResult':
        useSweepStore.getState().setResults(msg.results)
        cancelSweep()
        break
      case 'error':
        useSweepStore.getState().setError(msg.message)
        cancelSweep()
        break
    }
  }
  worker.onerror = (e) => {
    useSweepStore.getState().setError(e.message)
    cancelSweep()
  }

  store.setRunning(true)
  store.setError(null)
  const msg: ToSweepWorker = { t: 'sweep', design, problem, axes, seed: problem.seed ?? 1 }
  worker.postMessage(msg)
}

export function cancelSweep(): void {
  worker?.terminate()
  worker = null
  if (useSweepStore.getState().running) useSweepStore.getState().setRunning(false)
}
