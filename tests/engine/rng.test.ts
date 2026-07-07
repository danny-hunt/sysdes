import { describe, expect, it } from 'vitest'
import { gaussian, mulberry32 } from '../../src/engine/rng'

describe('mulberry32', () => {
  it('is deterministic for the same seed', () => {
    const a = mulberry32(42)
    const b = mulberry32(42)
    for (let i = 0; i < 1000; i++) expect(a()).toBe(b())
  })

  it('differs across seeds', () => {
    const a = mulberry32(1)()
    const b = mulberry32(2)()
    expect(a).not.toBe(b)
  })

  it('stays in [0, 1) with plausible mean', () => {
    const rng = mulberry32(7)
    let sum = 0
    for (let i = 0; i < 10_000; i++) {
      const x = rng()
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThan(1)
      sum += x
    }
    expect(sum / 10_000).toBeCloseTo(0.5, 1)
  })
})

describe('gaussian', () => {
  it('has ~zero mean and ~unit variance', () => {
    const rng = mulberry32(123)
    const n = 20_000
    let sum = 0
    let sumSq = 0
    for (let i = 0; i < n; i++) {
      const x = gaussian(rng)
      sum += x
      sumSq += x * x
    }
    const mean = sum / n
    const variance = sumSq / n - mean * mean
    expect(mean).toBeCloseTo(0, 1)
    expect(variance).toBeCloseTo(1, 1)
  })
})
