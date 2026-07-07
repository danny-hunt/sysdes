import { describe, expect, it } from 'vitest'
import { sakasegawaWaitS, stepBacklog, utilization } from '../../src/engine/queueing'

describe('sakasegawaWaitS', () => {
  it('matches exact M/M/1 wait W = S*rho/(1-rho) at c=1', () => {
    const S = 0.01 // 10ms
    for (const rho of [0.5, 0.8, 0.95]) {
      const lambda = rho / S
      const expected = (S * rho) / (1 - rho)
      const got = sakasegawaWaitS(lambda, 1, S)
      expect(Math.abs(got - expected) / expected).toBeLessThan(0.02)
    }
  })

  it('is monotonically increasing in rho', () => {
    const S = 0.02
    let prev = -1
    for (let rho = 0.1; rho < 0.99; rho += 0.05) {
      const w = sakasegawaWaitS((rho * 4) / S, 4, S)
      expect(w).toBeGreaterThan(prev)
      prev = w
    }
  })

  it('decreases as servers are added at fixed lambda', () => {
    const S = 0.02
    const lambda = 100
    const w4 = sakasegawaWaitS(lambda, 4, S)
    const w8 = sakasegawaWaitS(lambda, 8, S)
    expect(w8).toBeLessThan(w4)
  })

  it('is ~zero at negligible load', () => {
    expect(sakasegawaWaitS(0.001, 4, 0.01)).toBeLessThan(1e-6)
  })
})

describe('utilization', () => {
  it('computes lambda*S/c', () => {
    expect(utilization(100, 2, 0.01)).toBeCloseTo(0.5)
    expect(utilization(400, 2, 0.01)).toBeCloseTo(2)
  })
})

describe('stepBacklog', () => {
  const dt = 0.1

  it('serves everything under capacity with no backlog', () => {
    const s = stepBacklog(0, 100, 200, 1000, dt)
    expect(s.servedRps).toBeCloseTo(100)
    expect(s.droppedRps).toBe(0)
    expect(s.backlog).toBeCloseTo(0)
  })

  it('grows backlog at the overload rate', () => {
    // 300 rps into 200 rps capacity -> +10 requests per 0.1s tick
    const s = stepBacklog(0, 300, 200, 1e9, dt)
    expect(s.servedRps).toBeCloseTo(200)
    expect(s.backlog).toBeCloseTo(10)
  })

  it('drops the excess past the queue limit', () => {
    const s = stepBacklog(50, 300, 200, 50, dt)
    expect(s.backlog).toBe(50)
    expect(s.droppedRps).toBeCloseTo(100) // 10 requests over / 0.1s
  })

  it('drains standing backlog when load falls', () => {
    let backlog = 100
    for (let i = 0; i < 20; i++) backlog = stepBacklog(backlog, 100, 200, 1e9, dt).backlog
    expect(backlog).toBeLessThan(1)
  })

  it('conserves flow: in = served + dropped + d(backlog)/dt', () => {
    for (const [q0, lambda, cap, limit] of [
      [0, 100, 200, 1000],
      [30, 500, 200, 100],
      [80, 50, 200, 100],
    ] as const) {
      const s = stepBacklog(q0, lambda, cap, limit, dt)
      const dQdt = (s.backlog - q0) / dt
      expect(s.servedRps + s.droppedRps + dQdt).toBeCloseTo(lambda, 6)
    }
  })
})
