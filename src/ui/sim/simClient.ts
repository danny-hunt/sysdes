import type { ProblemSpec, SimEvent } from '../../engine/types'
import { downsampleSeries, saveBestGrade, saveRunRecord, type RunRecord } from '../../persistence'
import { toDesignGraph, useDesignStore } from '../../state/designStore'
import { useProblemStore } from '../../state/problemStore'
import { resetSimData, simData, useSimStore } from '../../state/simStore'
import type { FromWorker, ToWorker } from '../../worker/protocol'
import { changeLines, deriveChanges } from '../changesSummary'

type RunSnapshot = RunRecord['designSnapshot']

/**
 * UI-side owner of the simulation worker. Chunks land in `simData` (outside
 * React); the store's tickVersion bump drives cheap re-renders.
 */

let worker: Worker | null = null
/** The design exactly as the current run started (for the run record). */
let runSnapshot: RunSnapshot | null = null

function send(msg: ToWorker): void {
  worker?.postMessage(msg)
}

/** The current problem with the user's arrival-curve overrides applied. */
export function problemWithOverrides(): ProblemSpec | null {
  const baseProblem = useProblemStore.getState().current
  if (!baseProblem) return null
  const overrides = useDesignStore.getState().trafficOverrides
  if (Object.keys(overrides).length === 0) return baseProblem
  return {
    ...baseProblem,
    requestClasses: baseProblem.requestClasses.map((c) =>
      overrides[c.id] ? { ...c, arrival: overrides[c.id]! } : c,
    ),
  }
}

export function startSimulation(seedOverride?: number): void {
  stopSimulation()
  const problem = problemWithOverrides()
  if (!problem) return
  const design = toDesignGraph(useDesignStore.getState())
  const sim = useSimStore.getState()

  const seed = seedOverride ?? problem.seed ?? 1
  const d = useDesignStore.getState()
  runSnapshot = JSON.parse(
    JSON.stringify({ nodes: d.nodes, edges: d.edges, trafficOverrides: d.trafficOverrides, groups: d.groups }),
  ) as RunSnapshot

  worker = new Worker(new URL('../../worker/sim.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (ev: MessageEvent<FromWorker>) => {
    const msg = ev.data
    switch (msg.t) {
      case 'ready':
        resetSimData(msg.seriesNames, msg.totalTicks, msg.dtS)
        useSimStore.getState().bumpTick()
        break
      case 'chunk': {
        const ticks = msg.toTick - msg.fromTick
        if (ticks > 0) {
          const data = new Float32Array(msg.buf)
          simData.seriesNames.forEach((name, s) => {
            simData.series.get(name)?.set(data.subarray(s * ticks, (s + 1) * ticks), msg.fromTick)
          })
          simData.ticksFilled = msg.toTick
        }
        useSimStore.getState().setSimTime(msg.simTimeS)
        useSimStore.getState().bumpTick()
        break
      }
      case 'scorecard': {
        useSimStore.getState().setScorecard(msg.scorecard, msg.final)
        if (msg.final) {
          useSimStore.getState().setRunning(false)
          const problemId = useProblemStore.getState().current?.id
          if (problemId && problemId !== 'sandbox') saveBestGrade(problemId, msg.scorecard.grade)
          if (problemId && runSnapshot) {
            saveRunRecord(problemId, buildRunRecord(seed, msg.scorecard, runSnapshot))
            useSimStore.getState().bumpRuns()
          }
        }
        break
      }
      case 'error':
        useSimStore.getState().setWorkerError(msg.message)
        useSimStore.getState().exitSim()
        break
    }
  }
  worker.onerror = (e) => {
    useSimStore.getState().setWorkerError(e.message)
    useSimStore.getState().exitSim()
  }

  useSimStore.getState().enterSim(problem.durationS)
  useSimStore.getState().setSeed(seed)
  send({ t: 'init', design, problem, seed, speed: sim.speed })
}

function buildRunRecord(
  seed: number,
  scorecard: { grade: RunRecord['grade']; pass: boolean; totalCostMo: number; results: { label: string; pass: boolean; measured: number; target: number }[] },
  snapshot: RunSnapshot,
): RunRecord {
  const classes = useProblemStore.getState().current?.requestClasses ?? []
  const keySeries: RunRecord['keySeries'] = []
  const pushSeries = (name: string, label: string) => {
    const buf = simData.series.get(name)
    if (buf) keySeries.push({ name, label, points: downsampleSeries(buf, simData.ticksFilled) })
  }
  for (const c of classes) {
    pushSeries(`c.${c.id}.p99ms`, `${c.id} p99 (ms)`)
    pushSeries(`c.${c.id}.failed`, `${c.id} failed (rps)`)
  }
  pushSeries('total.costMo', 'total cost ($/mo)')

  return {
    v: 1,
    id: `run-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
    endedAtIso: new Date(Date.now()).toISOString(),
    seed,
    grade: scorecard.grade,
    pass: scorecard.pass,
    totalCostMo: scorecard.totalCostMo,
    sloSummaries: scorecard.results.map((r) => ({
      label: r.label,
      pass: r.pass,
      measured: Number.isFinite(r.measured) ? r.measured : 0,
      target: Number.isFinite(r.target) ? r.target : 0,
    })),
    designSnapshot: snapshot,
    keySeries,
    changesSummary: changeLines(deriveChanges(snapshot.nodes, snapshot.edges, snapshot.trafficOverrides)),
  }
}

export function stopSimulation(): void {
  worker?.terminate()
  worker = null
  if (useSimStore.getState().mode === 'sim') useSimStore.getState().exitSim()
}

export function setSimRunning(running: boolean): void {
  send({ t: running ? 'play' : 'pause' })
  useSimStore.getState().setRunning(running)
}

export function setSimSpeed(x: number): void {
  send({ t: 'setSpeed', x })
  useSimStore.getState().setSpeed(x)
}

export function injectChaos(ev: SimEvent): void {
  send({ t: 'injectEvent', ev })
}
