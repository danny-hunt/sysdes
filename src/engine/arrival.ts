import { gaussian, type Rng } from './rng'
import type { ArrivalPattern } from './types'

/** Piecewise-linear interpolation of the pattern at time t, clamped at ends. */
export function baseRpsAt(pattern: ArrivalPattern, tS: number): number {
  const pts = pattern.points
  if (pts.length === 0) return 0
  let base = pts[pts.length - 1]!.rps
  const first = pts[0]!
  if (tS <= first.tS) base = first.rps
  else {
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!
      const b = pts[i]!
      if (tS <= b.tS) {
        const span = b.tS - a.tS
        const f = span <= 0 ? 1 : (tS - a.tS) / span
        base = a.rps + f * (b.rps - a.rps)
        break
      }
    }
  }
  const d = pattern.diurnal
  if (d && d.amplitude > 0) {
    const periodS = d.periodS ?? 86_400
    base *= Math.max(1 + d.amplitude * Math.sin((2 * Math.PI * (tS + (d.phaseS ?? 0))) / periodS), 0)
  }
  return base
}

/** Rate at t with per-tick gaussian jitter applied (never negative). */
export function rpsAt(pattern: ArrivalPattern, tS: number, rng: Rng): number {
  const base = baseRpsAt(pattern, tS)
  const jitter = pattern.jitterPct ?? 0
  if (jitter <= 0 || base <= 0) return base
  return Math.max(base * (1 + gaussian(rng) * jitter), 0)
}
