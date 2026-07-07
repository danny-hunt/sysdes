import { create } from 'zustand'
import type { SweepAxis, SweepResult } from '../engine/sweep'
import { MAX_SWEEP_AXES } from '../engine/sweep'

export interface SweepState {
  axes: SweepAxis[]
  running: boolean
  progress: { done: number; total: number } | null
  results: SweepResult[] | null
  error: string | null

  /** Add an axis (no-op when the param is already an axis or the cap is hit). */
  addAxis: (axis: SweepAxis) => void
  setAxisValues: (index: number, values: number[]) => void
  removeAxis: (index: number) => void
  clearResults: () => void
  setRunning: (running: boolean) => void
  setProgress: (done: number, total: number) => void
  setResults: (results: SweepResult[]) => void
  setError: (message: string | null) => void
}

/**
 * Default candidate values for a new axis: half / current / double / quadruple,
 * rounded to the field's step and clamped to its min/max.
 */
export function suggestSweepValues(current: number, spec: { min?: number; max?: number; step?: number }): number[] {
  const step = spec.step ?? 1
  const round = (v: number) => {
    let x = Math.round(v / step) * step
    if (spec.min !== undefined) x = Math.max(spec.min, x)
    if (spec.max !== undefined) x = Math.min(spec.max, x)
    return Number(x.toFixed(6))
  }
  const candidates = [current / 2, current, current * 2, current * 4].map(round).filter((v) => Number.isFinite(v))
  return [...new Set(candidates)].sort((a, b) => a - b)
}

export const useSweepStore = create<SweepState>()((set) => ({
  axes: [],
  running: false,
  progress: null,
  results: null,
  error: null,

  addAxis: (axis) =>
    set((s) => {
      if (s.axes.length >= MAX_SWEEP_AXES) return s
      if (s.axes.some((a) => a.nodeId === axis.nodeId && a.paramPath === axis.paramPath)) return s
      return { axes: [...s.axes, axis], results: null, error: null }
    }),
  setAxisValues: (index, values) =>
    set((s) => ({ axes: s.axes.map((a, i) => (i === index ? { ...a, values } : a)), results: null })),
  removeAxis: (index) =>
    set((s) => ({ axes: s.axes.filter((_, i) => i !== index), results: null, error: null })),
  clearResults: () => set({ results: null, progress: null, error: null }),
  setRunning: (running) => set({ running }),
  setProgress: (done, total) => set({ progress: { done, total } }),
  setResults: (results) => set({ results, running: false, progress: null }),
  setError: (message) => set({ error: message, running: false, progress: null }),
}))
