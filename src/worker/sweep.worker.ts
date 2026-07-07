/// <reference lib="webworker" />
import { runSweepCombo, sweepCombos, type SweepResult } from '../engine/sweep'
import type { FromSweepWorker, ToSweepWorker } from './protocol'

/**
 * Sweep worker: short-lived, spawned per sweep so a running live sim (which
 * has its own worker) is never disturbed. Combos are time-sliced with a
 * macrotask between runs so progress messages actually flush.
 */

const ctx = self as unknown as DedicatedWorkerGlobalScope

function post(msg: FromSweepWorker): void {
  ctx.postMessage(msg)
}

ctx.onmessage = (ev: MessageEvent<ToSweepWorker>) => {
  const msg = ev.data
  if (msg.t !== 'sweep') return
  try {
    const combos = sweepCombos(msg.axes)
    const results: SweepResult[] = []
    const runNext = () => {
      const values = combos[results.length]
      if (!values) {
        post({ t: 'sweepResult', results })
        return
      }
      results.push(runSweepCombo(msg.design, msg.problem, msg.axes, values, msg.seed))
      post({ t: 'sweepProgress', done: results.length, total: combos.length })
      setTimeout(runNext, 0)
    }
    runNext()
  } catch (err) {
    post({ t: 'error', message: err instanceof Error ? err.message : String(err) })
  }
}
