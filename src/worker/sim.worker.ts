/// <reference lib="webworker" />
import { GraphValidationError, SimEngine } from '../engine/engine'
import { evaluateScorecard } from '../engine/slo'
import type { FromWorker, ToWorker } from './protocol'

/**
 * Simulation worker: owns a SimEngine and a wall-clock-paced tick loop.
 * Speed 1x = 10 ticks (1 sim-second) per wall second; high speeds run as many
 * ticks as fit an 8 ms budget per 16 ms interval.
 */

const ctx = self as unknown as DedicatedWorkerGlobalScope

let engine: SimEngine | null = null
let running = false
let speed = 10
let tickDebt = 0
let lastSentTick = 0
let lastLoopMs = 0
let lastChunkMs = 0
let lastScorecardMs = 0
let interval: ReturnType<typeof setInterval> | null = null

function post(msg: FromWorker, transfer?: Transferable[]): void {
  ctx.postMessage(msg, { transfer })
}

function sendChunk(effectiveSpeed: number): void {
  if (!engine || engine.tickIndex === lastSentTick) return
  const buf = engine.metrics.encodeChunk(lastSentTick, engine.tickIndex)
  post(
    { t: 'chunk', fromTick: lastSentTick, toTick: engine.tickIndex, buf, simTimeS: engine.simTimeS, effectiveSpeed },
    [buf],
  )
  lastSentTick = engine.tickIndex
}

function loop(): void {
  if (!engine || !running) return
  const now = performance.now()
  const wallDt = lastLoopMs > 0 ? Math.min((now - lastLoopMs) / 1000, 0.25) : 0.016
  lastLoopMs = now

  // Ticks owed by the speed setting (speed = sim-seconds per wall-second).
  tickDebt += (speed * wallDt) / engine.dtS
  const budgetEnd = now + 8
  let ran = 0
  while (tickDebt >= 1 && !engine.done && performance.now() < budgetEnd) {
    engine.tick()
    tickDebt -= 1
    ran++
  }
  if (tickDebt >= 1 && !engine.done) tickDebt = Math.min(tickDebt, 200) // don't hoard debt when budget-bound

  const effectiveSpeed = (ran * engine.dtS) / Math.max(wallDt, 1e-3)
  // ~15 Hz to the UI is plenty; posting every loop iteration just churns.
  if (now - lastChunkMs >= 66 || engine.done) {
    lastChunkMs = now
    sendChunk(effectiveSpeed)
  }

  if (now - lastScorecardMs > 500 && engine.problem.slos.length > 0) {
    lastScorecardMs = now
    post({ t: 'scorecard', scorecard: evaluateScorecard(engine), final: false })
  }

  if (engine.done) {
    running = false
    sendChunk(0)
    post({ t: 'scorecard', scorecard: evaluateScorecard(engine), final: true })
  }
}

ctx.onmessage = (ev: MessageEvent<ToWorker>) => {
  const msg = ev.data
  switch (msg.t) {
    case 'init':
      try {
        engine = new SimEngine(msg.design, msg.problem, msg.seed)
      } catch (e) {
        const message = e instanceof GraphValidationError ? e.issues.map((i) => i.message).join('\n') : String(e)
        post({ t: 'error', message })
        return
      }
      speed = msg.speed
      running = true
      tickDebt = 0
      lastSentTick = 0
      lastLoopMs = 0
      lastChunkMs = 0
      lastScorecardMs = 0
      post({ t: 'ready', seriesNames: engine.metrics.names(), totalTicks: engine.totalTicks, dtS: engine.dtS })
      if (interval === null) interval = setInterval(loop, 16)
      break
    case 'play':
      running = true
      lastLoopMs = 0
      break
    case 'pause':
      running = false
      break
    case 'setSpeed':
      speed = msg.x
      break
    case 'injectEvent':
      engine?.injectEvent(msg.ev)
      break
  }
}
