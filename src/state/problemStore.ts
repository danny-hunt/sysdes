import { create } from 'zustand'
import type { ProblemSpec } from '../engine/types'
import { builtinProblems, parseProblem } from '../problems'

const CUSTOM_KEY = 'sysdes.problems.custom'

function loadCustom(): ProblemSpec[] {
  try {
    const raw = localStorage.getItem(CUSTOM_KEY)
    if (!raw) return []
    const arr = JSON.parse(raw) as unknown[]
    return arr
      .map((p) => parseProblem(p).problem)
      .filter((p): p is ProblemSpec => p !== undefined)
  } catch {
    return []
  }
}

export interface ProblemState {
  current: ProblemSpec | null
  customProblems: ProblemSpec[]
  setCurrent: (p: ProblemSpec | null) => void
  importProblem: (json: unknown) => { ok: boolean; error?: string }
  removeCustom: (id: string) => void
}

export const useProblemStore = create<ProblemState>()((set, get) => ({
  current: null,
  customProblems: loadCustom(),

  setCurrent: (current) => set({ current }),

  importProblem: (json) => {
    const { problem, error } = parseProblem(json)
    if (!problem) return { ok: false, error }
    if (builtinProblems.some((b) => b.id === problem.id)) {
      return { ok: false, error: `problem id "${problem.id}" collides with a built-in` }
    }
    const rest = get().customProblems.filter((p) => p.id !== problem.id)
    const customProblems = [...rest, problem]
    set({ customProblems })
    try {
      localStorage.setItem(CUSTOM_KEY, JSON.stringify(customProblems))
    } catch {
      /* ignore */
    }
    return { ok: true }
  },

  removeCustom: (id) => {
    const customProblems = get().customProblems.filter((p) => p.id !== id)
    set({ customProblems })
    try {
      localStorage.setItem(CUSTOM_KEY, JSON.stringify(customProblems))
    } catch {
      /* ignore */
    }
  },
}))

export function allProblems(state: ProblemState): ProblemSpec[] {
  return [...builtinProblems, ...state.customProblems]
}

/** Sandbox: free play with steady default traffic and no SLOs. */
export function sandboxProblem(): ProblemSpec {
  return {
    id: 'sandbox',
    title: 'Sandbox',
    narrative: 'Free play: build anything and throw load at it. No SLOs, no grades — just the simulator.',
    difficulty: 1,
    durationS: 600,
    budgetUsdMo: undefined,
    requestClasses: [
      { id: 'read', kind: 'read', payloadKB: 2, arrival: { points: [{ tS: 0, rps: 5000 }], jitterPct: 0.05 } },
      { id: 'write', kind: 'write', payloadKB: 2, arrival: { points: [{ tS: 0, rps: 500 }], jitterPct: 0.05 } },
    ],
    slos: [],
  }
}
