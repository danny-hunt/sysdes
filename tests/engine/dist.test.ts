import { describe, expect, it } from 'vitest'
import { cdf, constantDist, exponentialDist, lognormalParams, maxDists, mixDists, percentile, probit, sumDists } from '../../src/engine/dist'
import { mulberry32 } from '../../src/engine/rng'

function sampleLognormal(mu: number, sigma: number, rng: () => number): number {
  let u = 0
  while (u === 0) u = rng()
  const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng())
  return Math.exp(mu + sigma * z)
}

describe('probit', () => {
  it('inverts known normal quantiles', () => {
    expect(probit(0.5)).toBeCloseTo(0, 6)
    expect(probit(0.975)).toBeCloseTo(1.95996, 4)
    expect(probit(0.99)).toBeCloseTo(2.32635, 4)
  })
})

describe('lognormal fit', () => {
  it('round-trips mean/variance through mu/sigma', () => {
    const d = { mean: 0.05, variance: 0.0004 }
    const { mu, sigma } = lognormalParams(d)
    const mean = Math.exp(mu + (sigma * sigma) / 2)
    const variance = (Math.exp(sigma * sigma) - 1) * mean * mean
    expect(mean).toBeCloseTo(d.mean, 8)
    expect(variance).toBeCloseTo(d.variance, 8)
  })

  it('percentile matches Monte Carlo of the fitted lognormal', () => {
    const d = exponentialDist(0.02) // mean 20ms, var = mean^2
    const { mu, sigma } = lognormalParams(d)
    const rng = mulberry32(99)
    const samples: number[] = []
    for (let i = 0; i < 50_000; i++) samples.push(sampleLognormal(mu, sigma, rng))
    samples.sort((a, b) => a - b)
    const mcP99 = samples[Math.floor(0.99 * samples.length)]!
    expect(percentile(d, 0.99)).toBeCloseTo(mcP99, 2)
  })

  it('cdf and percentile are inverses', () => {
    const d = { mean: 0.1, variance: 0.003 }
    for (const q of [0.1, 0.5, 0.9, 0.99]) {
      expect(cdf(d, percentile(d, q))).toBeCloseTo(q, 3)
    }
  })
})

describe('composition', () => {
  it('sumDists adds means and variances with weights', () => {
    const a = { mean: 0.01, variance: 1e-4 }
    const b = { mean: 0.02, variance: 4e-4 }
    const s = sumDists([
      { d: a, weight: 1 },
      { d: b, weight: 2 },
    ])
    expect(s.mean).toBeCloseTo(0.05)
    expect(s.variance).toBeCloseTo(9e-4)
  })

  it('sequential sum p99 matches Monte Carlo within tolerance', () => {
    const a = exponentialDist(0.01)
    const b = exponentialDist(0.03)
    const s = sumDists([
      { d: a, weight: 1 },
      { d: b, weight: 1 },
    ])
    const rng = mulberry32(7)
    const pa = lognormalParams(a)
    const pb = lognormalParams(b)
    const samples: number[] = []
    for (let i = 0; i < 50_000; i++)
      samples.push(sampleLognormal(pa.mu, pa.sigma, rng) + sampleLognormal(pb.mu, pb.sigma, rng))
    samples.sort((x, y) => x - y)
    const mcP99 = samples[Math.floor(0.99 * samples.length)]!
    const fitP99 = percentile(s, 0.99)
    // Moment-matched refit of a sum is an approximation; 15% on p99 is fine.
    expect(Math.abs(fitP99 - mcP99) / mcP99).toBeLessThan(0.15)
  })

  it('mixDists reproduces mixture moments (cache hit/miss)', () => {
    const hit = constantDist(0.001)
    const miss = constantDist(0.05)
    const mix = mixDists([
      { d: hit, prob: 0.9 },
      { d: miss, prob: 0.1 },
    ])
    expect(mix.mean).toBeCloseTo(0.9 * 0.001 + 0.1 * 0.05)
    // p99 of a 90/10 mixture must land near the slow branch.
    expect(percentile(mix, 0.99)).toBeGreaterThan(0.01)
  })

  it('maxDists p99 matches Monte Carlo max of independent branches', () => {
    const a = exponentialDist(0.02)
    const b = exponentialDist(0.025)
    const m = maxDists([a, b])
    const rng = mulberry32(21)
    const pa = lognormalParams(a)
    const pb = lognormalParams(b)
    const samples: number[] = []
    for (let i = 0; i < 50_000; i++)
      samples.push(Math.max(sampleLognormal(pa.mu, pa.sigma, rng), sampleLognormal(pb.mu, pb.sigma, rng)))
    samples.sort((x, y) => x - y)
    const mcP99 = samples[Math.floor(0.99 * samples.length)]!
    expect(Math.abs(percentile(m, 0.99) - mcP99) / mcP99).toBeLessThan(0.1)
    // Max must dominate each branch.
    expect(m.mean).toBeGreaterThan(a.mean)
    expect(m.mean).toBeGreaterThan(b.mean)
  })
})
