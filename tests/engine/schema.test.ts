import { describe, expect, it } from 'vitest'
import { builtinProblems, parseProblem } from '../../src/problems'

describe('problem schema', () => {
  it('accepts every built-in problem (round-trip through JSON)', () => {
    for (const p of builtinProblems) {
      const { problem, error } = parseProblem(JSON.parse(JSON.stringify(p)))
      expect(error, `${p.id}: ${error}`).toBeUndefined()
      expect(problem?.id).toBe(p.id)
    }
  })

  it('rejects malformed problems with readable errors', () => {
    const { error } = parseProblem({ id: 'x', title: 'X' })
    expect(error).toBeTruthy()
    const bad = JSON.parse(JSON.stringify(builtinProblems[0]))
    bad.slos[0].maxMs = -5
    const r2 = parseProblem(bad)
    expect(r2.error).toContain('maxMs')
  })
})
