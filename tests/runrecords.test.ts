import { beforeEach, describe, expect, it } from 'vitest'
import { defaultParams } from '../src/catalog'
import type { EditorNode } from '../src/state/designStore'
import {
  downsampleSeries,
  loadRunRecords,
  RUN_SERIES_POINTS,
  saveRunRecord,
  type RunRecord,
} from '../src/persistence'
import { changeLines, deriveChanges } from '../src/ui/changesSummary'
import { edge } from './helpers'

// Node has no localStorage; a Map-backed stub is all persistence needs.
function stubLocalStorage(): void {
  const store = new Map<string, string>()
  globalThis.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size
    },
  } as Storage
}

function record(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    v: 1,
    id: `run-${Math.random().toString(36).slice(2)}`,
    endedAtIso: '2026-01-01T00:00:00.000Z',
    seed: 42,
    grade: 'B',
    pass: false,
    totalCostMo: 1234.5,
    sloSummaries: [{ label: 'p99 read < 100ms', pass: false, measured: 140, target: 100 }],
    designSnapshot: {
      nodes: [
        { id: 'app', kind: 'service', label: 'App', params: defaultParams('service'), x: 10, y: 20 },
      ] as EditorNode[],
      edges: [],
      trafficOverrides: {},
      groups: [{ id: 'r1', kind: 'region', label: 'us-east', color: '#5b8def', x: 0, y: 0, w: 400, h: 300, rttMs: 60 }],
    },
    keySeries: [{ name: 'c.read.p99ms', label: 'read p99 (ms)', points: [1, 2, 3] }],
    changesSummary: ['App · Instances: 4 → 8'],
    ...overrides,
  }
}

describe('run records', () => {
  beforeEach(stubLocalStorage)

  it('round-trips a record through localStorage', () => {
    saveRunRecord('url-shortener', record({ id: 'run-a' }))
    const loaded = loadRunRecords('url-shortener')
    expect(loaded).toHaveLength(1)
    expect(loaded[0]!.id).toBe('run-a')
    expect(loaded[0]!.grade).toBe('B')
    expect(loaded[0]!.designSnapshot.nodes[0]!.id).toBe('app')
    expect(loaded[0]!.designSnapshot.groups[0]!.rttMs).toBe(60)
    expect(loaded[0]!.keySeries[0]!.points).toEqual([1, 2, 3])
  })

  it('keeps only the newest 8, newest first', () => {
    for (let i = 0; i < 10; i++) saveRunRecord('p', record({ id: `run-${i}` }))
    const loaded = loadRunRecords('p')
    expect(loaded).toHaveLength(8)
    expect(loaded[0]!.id).toBe('run-9')
    expect(loaded[7]!.id).toBe('run-2')
  })

  it('drops invalid records silently and keeps the rest', () => {
    saveRunRecord('p', record({ id: 'good' }))
    const raw = JSON.parse(localStorage.getItem('sysdes.runs.p')!)
    raw.push({ v: 1, id: 'broken' }) // missing everything else
    raw.push('not even an object')
    localStorage.setItem('sysdes.runs.p', JSON.stringify(raw))
    const loaded = loadRunRecords('p')
    expect(loaded).toHaveLength(1)
    expect(loaded[0]!.id).toBe('good')
  })

  it('isolates histories per problem', () => {
    saveRunRecord('a', record({ id: 'run-a' }))
    saveRunRecord('b', record({ id: 'run-b' }))
    expect(loadRunRecords('a').map((r) => r.id)).toEqual(['run-a'])
    expect(loadRunRecords('b').map((r) => r.id)).toEqual(['run-b'])
  })
})

describe('downsampleSeries', () => {
  it('caps at RUN_SERIES_POINTS and keeps bucket maxima', () => {
    const buf = new Float32Array(6000)
    buf[3000] = 99 // a spike must survive downsampling
    const pts = downsampleSeries(buf, 6000)
    expect(pts.length).toBeLessThanOrEqual(RUN_SERIES_POINTS)
    expect(Math.max(...pts)).toBe(99)
  })

  it('passes short series through untouched', () => {
    expect(downsampleSeries([1, 2, 3], 3)).toEqual([1, 2, 3])
    expect(downsampleSeries([], 0)).toEqual([])
  })
})

describe('changes summary derivation', () => {
  it('reports node params changed from defaults, edge non-defaults and traffic overrides', () => {
    const params = defaultParams('service') as Record<string, unknown>
    const nodes = [
      { id: 'src', kind: 'source', label: 'Clients', params: defaultParams('source'), x: 0, y: 0 },
      { id: 'app', kind: 'service', label: 'App', params: { ...params, instances: 999 }, x: 0, y: 0 },
    ] as EditorNode[]
    const edges = [edge('src', 'app', { timeoutMs: 250 })]
    const lines = changeLines(
      deriveChanges(nodes, edges, { read: { points: [{ tS: 0, rps: 1 }] } }),
    )
    expect(lines.some((l) => l.includes('App') && l.includes('999'))).toBe(true)
    expect(lines.some((l) => l.includes('timeout 250ms'))).toBe(true)
    expect(lines.some((l) => l.includes('input traffic · read'))).toBe(true)
    // Untouched defaults produce no lines.
    expect(lines.some((l) => l.includes('Clients ·'))).toBe(false)
  })

  it('is empty for an all-defaults design', () => {
    const nodes = [
      { id: 'app', kind: 'service', label: 'App', params: defaultParams('service'), x: 0, y: 0 },
    ] as EditorNode[]
    expect(deriveChanges(nodes, [], {})).toEqual([])
  })

  it("reports the scheduler's rides-class pick (an inspector special case)", () => {
    const params = defaultParams('scheduler') as Record<string, unknown>
    const nodes = [
      { id: 'cron', kind: 'scheduler', label: 'Digest', params: { ...params, classId: 'push' }, x: 0, y: 0 },
      { id: 'cron2', kind: 'scheduler', label: 'Other', params: defaultParams('scheduler'), x: 0, y: 0 },
    ] as EditorNode[]
    const lines = changeLines(deriveChanges(nodes, [], {}))
    expect(lines.some((l) => l.includes('Digest · rides class') && l.includes('"push"'))).toBe(true)
    expect(lines.some((l) => l.includes('Other · rides class'))).toBe(false)
  })
})
