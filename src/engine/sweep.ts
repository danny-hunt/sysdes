import { GraphValidationError, SimEngine } from './engine'
import { setPath } from './paramPath'
import { evaluateScorecard, type Scorecard } from './slo'
import type { DesignGraph, ProblemSpec } from './types'

/**
 * Parameter sweeps: run the full simulation once per combination of candidate
 * values and rank configs by cost among those that pass every SLO. Every combo
 * runs with the SAME seed — we are comparing configs, not luck.
 */

export interface SweepAxis {
  nodeId: string
  /** Dot path into the node's params (e.g. "instances", "autoscale.maxInstances"). */
  paramPath: string
  values: number[]
}

export interface SweepResult {
  /** One value per axis, in axis order. */
  values: number[]
  pass: boolean
  /** '—' = the combo produced an invalid design (never simulated). */
  grade: Scorecard['grade'] | '—'
  totalCostMo: number
  failedSlos: string[]
}

export const MAX_SWEEP_AXES = 3
export const MAX_SWEEP_COMBOS = 64

/** Total number of combinations a set of axes produces. */
export function sweepComboCount(axes: SweepAxis[]): number {
  return axes.reduce((n, a) => n * a.values.length, axes.length > 0 ? 1 : 0)
}

/** Cartesian product of axis values, in row-major axis order. */
export function sweepCombos(axes: SweepAxis[]): number[][] {
  validateAxes(axes)
  let combos: number[][] = [[]]
  for (const axis of axes) combos = combos.flatMap((c) => axis.values.map((v) => [...c, v]))
  return combos
}

function validateAxes(axes: SweepAxis[]): void {
  if (axes.length === 0) throw new Error('sweep needs at least one axis')
  if (axes.length > MAX_SWEEP_AXES) throw new Error(`sweep supports at most ${MAX_SWEEP_AXES} axes`)
  if (axes.some((a) => a.values.length === 0)) throw new Error('every sweep axis needs at least one value')
  const combos = sweepComboCount(axes)
  if (combos > MAX_SWEEP_COMBOS) throw new Error(`${combos} combinations exceeds the sweep cap of ${MAX_SWEEP_COMBOS}`)
}

/** Apply one combo's values to a design (immutably — the input is untouched). */
export function applyCombo(design: DesignGraph, axes: SweepAxis[], values: number[]): DesignGraph {
  return {
    ...design,
    nodes: design.nodes.map((n) => {
      let params = n.params
      for (let i = 0; i < axes.length; i++) {
        if (axes[i]!.nodeId === n.id) params = setPath(params, axes[i]!.paramPath, values[i])
      }
      return params === n.params ? n : { ...n, params }
    }),
  }
}

/** Run a single combo to completion and score it. */
export function runSweepCombo(
  design: DesignGraph,
  problem: ProblemSpec,
  axes: SweepAxis[],
  values: number[],
  seed: number,
): SweepResult {
  try {
    const engine = new SimEngine(applyCombo(design, axes, values), problem, seed)
    engine.run()
    const card = evaluateScorecard(engine)
    return {
      values,
      pass: card.pass,
      grade: card.grade,
      totalCostMo: card.totalCostMo,
      failedSlos: card.results.filter((r) => !r.pass).map((r) => r.label),
    }
  } catch (err) {
    if (err instanceof GraphValidationError) {
      return { values, pass: false, grade: '—', totalCostMo: 0, failedSlos: err.issues.map((i) => i.message) }
    }
    throw err
  }
}

export function runSweep(
  design: DesignGraph,
  problem: ProblemSpec,
  axes: SweepAxis[],
  seed: number,
  onProgress?: (done: number, total: number) => void,
): SweepResult[] {
  for (const axis of axes) {
    if (!design.nodes.some((n) => n.id === axis.nodeId)) throw new Error(`sweep axis targets unknown node "${axis.nodeId}"`)
  }
  const combos = sweepCombos(axes)
  const results: SweepResult[] = []
  for (const values of combos) {
    results.push(runSweepCombo(design, problem, axes, values, seed))
    onProgress?.(results.length, combos.length)
  }
  return results
}

/** Sort for display: passing configs by cost ascending, then failing ones. */
export function sortSweepResults(results: SweepResult[]): SweepResult[] {
  return [...results].sort((a, b) => {
    if (a.pass !== b.pass) return a.pass ? -1 : 1
    return a.totalCostMo - b.totalCostMo
  })
}
