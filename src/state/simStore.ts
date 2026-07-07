import { create } from 'zustand'
import type { Scorecard } from '../engine/slo'

/**
 * Simulation UI state. Metric history lives OUTSIDE React in `simData` —
 * overlays and charts read it directly; the store only bumps `tickVersion`
 * a few times a second so subscribed components re-render cheaply.
 */

export interface SimData {
  /** Series name -> full-run buffer (filled up to ticksFilled). */
  series: Map<string, Float32Array>
  seriesNames: string[]
  ticksFilled: number
  totalTicks: number
  dtS: number
}

export const simData: SimData = {
  series: new Map(),
  seriesNames: [],
  ticksFilled: 0,
  totalTicks: 0,
  dtS: 0.1,
}

export function simSeriesAt(name: string, tick: number): number {
  const buf = simData.series.get(name)
  if (!buf) return 0
  const t = Math.min(Math.max(tick, 0), simData.ticksFilled - 1)
  return buf[t] ?? 0
}

export function resetSimData(seriesNames: string[], totalTicks: number, dtS: number): void {
  simData.series = new Map(seriesNames.map((n) => [n, new Float32Array(totalTicks)]))
  simData.seriesNames = seriesNames
  simData.ticksFilled = 0
  simData.totalTicks = totalTicks
  simData.dtS = dtS
}

export type SimMode = 'edit' | 'sim'

export interface SimUiState {
  mode: SimMode
  running: boolean
  speed: number
  /** Sim time of the newest computed tick (seconds). */
  simTimeS: number
  durationS: number
  /** When scrubbing, the viewed time; null = live head. */
  viewTimeS: number | null
  /** Bumped when new snapshot data arrives (charts subscribe to this). */
  tickVersion: number
  scorecard: Scorecard | null
  scorecardOpen: boolean
  workerError: string | null
  /** Seed the current/last run used (shown in the transport bar, recorded per run). */
  seed: number
  /** Bumped when a run record is persisted so the Runs panel re-reads storage. */
  runsVersion: number

  enterSim: (durationS: number) => void
  exitSim: () => void
  setRunning: (running: boolean) => void
  setSpeed: (speed: number) => void
  setSimTime: (t: number) => void
  setViewTime: (t: number | null) => void
  bumpTick: () => void
  setScorecard: (s: Scorecard | null, open?: boolean) => void
  setScorecardOpen: (open: boolean) => void
  setWorkerError: (e: string | null) => void
  setSeed: (seed: number) => void
  bumpRuns: () => void
}

export const useSimStore = create<SimUiState>()((set) => ({
  mode: 'edit',
  running: false,
  speed: 10,
  simTimeS: 0,
  durationS: 0,
  viewTimeS: null,
  tickVersion: 0,
  scorecard: null,
  scorecardOpen: false,
  workerError: null,
  seed: 1,
  runsVersion: 0,

  enterSim: (durationS) =>
    set({ mode: 'sim', running: true, simTimeS: 0, durationS, viewTimeS: null, scorecard: null, scorecardOpen: false, workerError: null }),
  exitSim: () => set({ mode: 'edit', running: false, viewTimeS: null, scorecardOpen: false }),
  setRunning: (running) => set({ running }),
  setSpeed: (speed) => set({ speed }),
  setSimTime: (t) => set({ simTimeS: t }),
  setViewTime: (t) => set({ viewTimeS: t }),
  bumpTick: () => set((s) => ({ tickVersion: s.tickVersion + 1 })),
  setScorecard: (scorecard, open = true) => set({ scorecard, scorecardOpen: open && scorecard !== null }),
  setScorecardOpen: (scorecardOpen) => set({ scorecardOpen }),
  setWorkerError: (workerError) => set({ workerError }),
  setSeed: (seed) => set({ seed }),
  bumpRuns: () => set((s) => ({ runsVersion: s.runsVersion + 1 })),
}))

/** The tick currently shown on canvas/charts (live head or scrub position). */
export function viewTick(): number {
  const s = useSimStore.getState()
  const t = s.viewTimeS ?? s.simTimeS
  return Math.max(Math.min(Math.round(t / simData.dtS), simData.ticksFilled - 1), 0)
}
