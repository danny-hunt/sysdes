import { useMemo, useState } from 'react'
import { loadRunRecords, type RunRecord } from '../../persistence'
import { useDesignStore } from '../../state/designStore'
import { useProblemStore } from '../../state/problemStore'
import { useSimStore } from '../../state/simStore'
import { fmtUsd } from './CostPanel'

function relTime(iso: string): string {
  const ms = Date.now() - Date.parse(iso)
  if (!Number.isFinite(ms) || ms < 0) return ''
  const m = Math.floor(ms / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}

/**
 * History of the last few completed runs: grade, seed, cost, per-SLO dots.
 * Check two rows to compare them; "load" restores a run's design snapshot.
 */
export function RunsPanel() {
  const problemId = useProblemStore((s) => s.current?.id)
  const runsVersion = useSimStore((s) => s.runsVersion)
  const loadDesign = useDesignStore((s) => s.loadDesign)
  const [compare, setCompare] = useState<string[]>([])
  const [compareOpen, setCompareOpen] = useState(false)

  const runs = useMemo(
    () => (problemId ? loadRunRecords(problemId) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [problemId, runsVersion],
  )

  if (runs.length === 0) return null

  const toggleCompare = (id: string) => {
    setCompare((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id].slice(-2)
      if (next.length === 2) setCompareOpen(true)
      return next
    })
  }

  const restore = (r: RunRecord) => {
    if (!window.confirm('Replace the current canvas with the design from this run?')) return
    const d = r.designSnapshot
    loadDesign(d.nodes, d.edges, d.trafficOverrides, d.groups)
  }

  const [a, b] = compare.map((id) => runs.find((r) => r.id === id)).filter(Boolean) as RunRecord[]

  return (
    <>
      <details className="corner-panel runs-panel">
        <summary>
          🕘 {runs.length} run{runs.length > 1 ? 's' : ''}
        </summary>
        <div className="runs-rows">
          {runs.map((r) => (
            <div key={r.id} className="run-row">
              <span className={`run-grade grade-${r.grade}`}>{r.grade}</span>
              <span className="run-when">{relTime(r.endedAtIso)}</span>
              <span className="run-meta">seed {r.seed}</span>
              <span className="run-meta">{fmtUsd(r.totalCostMo)}/mo</span>
              <span className="run-dots">
                {r.sloSummaries.map((s, i) => (
                  <span
                    key={i}
                    className={`run-dot ${s.pass ? 'ok' : 'fail'}`}
                    title={`${s.label}\nmeasured ${fmtNum(s.measured)} · target ${fmtNum(s.target)}`}
                  />
                ))}
              </span>
              <button className="ghost tiny" onClick={() => restore(r)} title="Restore this run's design onto the canvas">
                load
              </button>
              <label className="run-compare" title="Check two runs to compare them">
                <input
                  type="checkbox"
                  checked={compare.includes(r.id)}
                  onChange={() => toggleCompare(r.id)}
                />
                ⇄
              </label>
            </div>
          ))}
          {compare.length === 2 && (
            <button className="ghost tiny runs-compare-open" onClick={() => setCompareOpen(true)}>
              compare checked runs →
            </button>
          )}
        </div>
      </details>
      {compareOpen && a && b && <RunCompareModal a={a} b={b} onClose={() => setCompareOpen(false)} />}
    </>
  )
}

function fmtNum(v: number): string {
  if (v >= 10_000) return Math.round(v).toLocaleString()
  if (v >= 100) return String(Math.round(v))
  return v.toFixed(1)
}

// ---------------------------------------------------------------------------
// Comparison modal: side-by-side SLOs, overlaid charts, design diff.
// ---------------------------------------------------------------------------

const CHART_W = 280

/** Two downsampled traces on one axis: run A solid, run B dashed. */
function OverlayChart({ a, b, height = 56 }: { a: number[]; b: number[]; height?: number }) {
  const max = Math.max(1e-9, ...a, ...b)
  const path = (pts: number[]) =>
    pts.length === 0
      ? ''
      : pts
          .map(
            (v, i) =>
              `${i === 0 ? 'M' : 'L'}${(i / Math.max(pts.length - 1, 1)) * CHART_W},${
                height - (v / max) * (height - 4) - 2
              }`,
          )
          .join(' ')
  return (
    <svg width={CHART_W} height={height} className="chart-svg">
      <path d={path(a)} fill="none" stroke="#6fd0ff" strokeWidth={1.5} />
      <path d={path(b)} fill="none" stroke="#ffb84d" strokeWidth={1.5} strokeDasharray="5 3" />
    </svg>
  )
}

function RunCompareModal({ a, b, onClose }: { a: RunRecord; b: RunRecord; onClose: () => void }) {
  // Union of SLO labels, keeping A's order first.
  const labels = [...new Set([...a.sloSummaries.map((s) => s.label), ...b.sloSummaries.map((s) => s.label)])]
  const sloRows = labels.map((label) => {
    const ra = a.sloSummaries.find((s) => s.label === label)
    const rb = b.sloSummaries.find((s) => s.label === label)
    const cls = ra && rb ? (ra.pass === rb.pass ? '' : rb.pass ? 'better' : 'worse') : ''
    return { label, ra, rb, cls }
  })
  const charts = a.keySeries
    .map((sa) => ({ sa, sb: b.keySeries.find((s) => s.name === sa.name) }))
    .filter((x): x is { sa: RunRecord['keySeries'][number]; sb: RunRecord['keySeries'][number] } => !!x.sb)
  const aSet = new Set(a.changesSummary)
  const bSet = new Set(b.changesSummary)
  const added = b.changesSummary.filter((l) => !aSet.has(l))
  const removed = a.changesSummary.filter((l) => !bSet.has(l))

  const head = (r: RunRecord, tag: string) => (
    <div className="compare-run-head">
      <span className={`run-grade grade-${r.grade}`}>{r.grade}</span>
      <div>
        <div className="compare-run-tag">{tag}</div>
        <div className="muted">
          {relTime(r.endedAtIso)} · seed {r.seed} · {fmtUsd(r.totalCostMo)}/mo
        </div>
      </div>
    </div>
  )

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal scorecard compare-modal" onClick={(e) => e.stopPropagation()}>
        <div className="scorecard-head">
          {head(a, 'Run A — solid')}
          {head(b, 'Run B — dashed')}
          <button className="ghost modal-close" onClick={onClose}>
            ✕
          </button>
        </div>

        <table className="compare-table">
          <thead>
            <tr>
              <th>SLO</th>
              <th>run A</th>
              <th>run B</th>
              <th>Δ</th>
            </tr>
          </thead>
          <tbody>
            {sloRows.map((r) => (
              <tr key={r.label} className={r.cls}>
                <td>{r.label}</td>
                <td>{r.ra ? `${r.ra.pass ? '✅' : '❌'} ${fmtNum(r.ra.measured)}` : '—'}</td>
                <td>{r.rb ? `${r.rb.pass ? '✅' : '❌'} ${fmtNum(r.rb.measured)}` : '—'}</td>
                <td>{r.ra && r.rb ? fmtDelta(r.rb.measured - r.ra.measured) : '—'}</td>
              </tr>
            ))}
            <tr className={b.totalCostMo === a.totalCostMo ? '' : b.totalCostMo < a.totalCostMo ? 'better' : 'worse'}>
              <td>peak cost $/mo</td>
              <td>{fmtUsd(a.totalCostMo)}</td>
              <td>{fmtUsd(b.totalCostMo)}</td>
              <td>{fmtDelta(b.totalCostMo - a.totalCostMo)}</td>
            </tr>
          </tbody>
        </table>

        {charts.length > 0 && (
          <div className="compare-charts">
            {charts.map(({ sa, sb }) => (
              <div key={sa.name} className="compare-chart">
                <div className="muted">{sa.label}</div>
                <OverlayChart a={sa.points} b={sb.points} />
              </div>
            ))}
          </div>
        )}

        {(added.length > 0 || removed.length > 0) && (
          <div className="compare-diff">
            <div className="scorecard-cost-head">
              <span>Design changes (B vs A)</span>
            </div>
            {removed.map((l) => (
              <div key={`-${l}`} className="compare-diff-line worse">
                − {l}
              </div>
            ))}
            {added.map((l) => (
              <div key={`+${l}`} className="compare-diff-line better">
                + {l}
              </div>
            ))}
          </div>
        )}
        {added.length === 0 && removed.length === 0 && (
          <div className="muted compare-diff">identical design changes — differing results come from the seed</div>
        )}
      </div>
    </div>
  )
}

function fmtDelta(v: number): string {
  const s = Math.abs(v) >= 100 ? String(Math.round(Math.abs(v))) : Math.abs(v).toFixed(1)
  return v === 0 ? '±0' : v > 0 ? `+${s}` : `−${s}`
}
