import { describe, expect, it } from 'vitest'
import { baseRpsAt } from '../../src/engine/arrival'
import type { ArrivalPattern } from '../../src/engine/types'

describe('diurnal arrival modulation', () => {
  const flat = (diurnal?: ArrivalPattern['diurnal']): ArrivalPattern => ({
    points: [{ tS: 0, rps: 1000 }],
    ...(diurnal ? { diurnal } : {}),
  })

  it('peaks at a quarter period and troughs at three quarters', () => {
    const p = flat({ amplitude: 0.4, periodS: 600 })
    expect(baseRpsAt(p, 150)).toBeCloseTo(1400, 6) // sin = +1
    expect(baseRpsAt(p, 450)).toBeCloseTo(600, 6) // sin = -1
    expect(baseRpsAt(p, 0)).toBeCloseTo(1000, 6)
    expect(baseRpsAt(p, 300)).toBeCloseTo(1000, 6)
  })

  it('clamps at zero for full amplitude and respects phase', () => {
    expect(baseRpsAt(flat({ amplitude: 1, periodS: 600 }), 450)).toBe(0)
    // Phase shifts the peak: with phaseS = 150 the sine peaks at t = 0.
    expect(baseRpsAt(flat({ amplitude: 0.5, periodS: 600, phaseS: 150 }), 0)).toBeCloseTo(1500, 6)
  })

  it('composes with the piecewise-linear base and leaves plain patterns unchanged', () => {
    const ramp: ArrivalPattern = {
      points: [
        { tS: 0, rps: 0 },
        { tS: 600, rps: 1200 },
      ],
      diurnal: { amplitude: 0.4, periodS: 600 },
    }
    expect(baseRpsAt(ramp, 150)).toBeCloseTo(300 * 1.4, 6)
    const plain: ArrivalPattern = { points: [{ tS: 0, rps: 500 }, { tS: 100, rps: 700 }] }
    expect(baseRpsAt(plain, 50)).toBeCloseTo(600, 6)
    expect(baseRpsAt(plain, 200)).toBe(700)
  })
})
