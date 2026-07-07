import type { Scorecard } from '../engine/slo'
import type { SweepAxis, SweepResult } from '../engine/sweep'
import type { DesignGraph, ProblemSpec, SimEvent } from '../engine/types'

/** Typed message protocol between the UI and the simulation worker. */

export type ToWorker =
  | { t: 'init'; design: DesignGraph; problem: ProblemSpec; seed?: number; speed: number }
  | { t: 'play' }
  | { t: 'pause' }
  | { t: 'setSpeed'; x: number }
  | { t: 'injectEvent'; ev: SimEvent }

/** Sweeps run in their own short-lived worker (see sweep.worker.ts). */
export type ToSweepWorker = { t: 'sweep'; design: DesignGraph; problem: ProblemSpec; axes: SweepAxis[]; seed: number }

export type FromSweepWorker =
  | { t: 'sweepProgress'; done: number; total: number }
  | { t: 'sweepResult'; results: SweepResult[] }
  | { t: 'error'; message: string }

export type FromWorker =
  | { t: 'ready'; seriesNames: string[]; totalTicks: number; dtS: number }
  | {
      /**
       * Incremental metrics: ticks [fromTick, toTick) for every series,
       * series-major float32 in registration order. ~15 Hz, transferable.
       */
      t: 'chunk'
      fromTick: number
      toTick: number
      buf: ArrayBuffer
      simTimeS: number
      effectiveSpeed: number
    }
  | { t: 'scorecard'; scorecard: Scorecard; final: boolean }
  | { t: 'error'; message: string }
