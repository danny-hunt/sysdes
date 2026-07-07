import { kindDef } from '../../catalog'
import { useDesignStore } from '../../state/designStore'
import { useProblemStore } from '../../state/problemStore'
import { simData, useSimStore } from '../../state/simStore'
import { useUiStore } from '../../state/uiStore'
import { fmtUsd } from '../panels/CostPanel'
import { Chart } from './Chart'

/** Time-averaged value of a series over the filled portion of the run. */
function seriesAvg(name: string): number {
  const buf = simData.series.get(name)
  const n = simData.ticksFilled
  if (!buf || n === 0) return 0
  let sum = 0
  for (let i = 0; i < n; i++) sum += buf[i] ?? 0
  return sum / n
}

export function ScorecardModal() {
  const scorecard = useSimStore((s) => s.scorecard)
  const open = useSimStore((s) => s.scorecardOpen)
  const setOpen = useSimStore((s) => s.setScorecardOpen)
  const setViewTime = useSimStore((s) => s.setViewTime)
  const selectNode = useUiStore((s) => s.selectNode)
  const nodes = useDesignStore((s) => s.nodes)
  const budget = useProblemStore((s) => s.current?.budgetUsdMo)
  if (!open || !scorecard) return null

  // Per-node time-averaged bill (autoscaled fleets bill what they actually ran).
  const costRows = nodes
    .map((n) => ({ n, avg: seriesAvg(`n.${n.id}.costMo`) }))
    .filter((r) => r.avg >= 1)
    .sort((a, b) => b.avg - a.avg)
  const avgTotal = costRows.reduce((s, r) => s + r.avg, 0)
  const maxAvg = costRows[0]?.avg ?? 1

  const showMe = (fromTick: number, culpritId?: string) => {
    setViewTime(fromTick * simData.dtS)
    if (culpritId) selectNode(culpritId)
    setOpen(false)
  }

  return (
    <div className="modal-backdrop" onClick={() => setOpen(false)}>
      <div className="modal scorecard" onClick={(e) => e.stopPropagation()}>
        <div className="scorecard-head">
          <span className={`scorecard-grade grade-${scorecard.grade}`}>{scorecard.grade}</span>
          <div>
            <h2>{scorecard.pass ? 'All SLOs met' : 'SLOs breached'}</h2>
            <div className="muted">peak cost ${Math.round(scorecard.totalCostMo).toLocaleString()}/mo</div>
          </div>
          <button className="ghost modal-close" onClick={() => setOpen(false)}>
            ✕
          </button>
        </div>
        <div className="scorecard-rows">
          {scorecard.results.map((r, i) => (
            <div key={i} className={`scorecard-row ${r.pass ? 'ok' : 'fail'}`}>
              <div className="scorecard-row-main">
                <span className="scorecard-status">{r.pass ? '✅' : '❌'}</span>
                <div className="scorecard-row-text">
                  <div className="scorecard-label">{r.label}</div>
                  <div className="muted">
                    measured {fmtMeasured(r.measured)} · target {fmtMeasured(r.target)}
                  </div>
                  {r.attribution && <div className="scorecard-attribution">{r.attribution}</div>}
                </div>
                <div className="scorecard-row-chart">
                  {r.slo.kind !== 'durability' && (
                    <Chart series={r.seriesName} height={40} threshold={r.slo.kind === 'latency' ? r.target : undefined} shade={r.breach} logScale={r.slo.kind === 'latency'} />
                  )}
                  {r.breach && (
                    <button className="ghost tiny" onClick={() => showMe(r.breach!.fromTick, r.culpritNodeId)}>
                      Show me →
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
        {costRows.length > 0 && (
          <div className="scorecard-cost">
            <div className="scorecard-cost-head">
              <span>Cost breakdown</span>
              <span className="muted">
                avg {fmtUsd(avgTotal)}/mo · peak {fmtUsd(scorecard.totalCostMo)}/mo
                {budget !== undefined && ` · budget ${fmtUsd(budget)}`}
              </span>
            </div>
            {costRows.map((r) => (
              <div key={r.n.id} className="cost-row">
                <span className="cost-row-label">
                  {kindDef(r.n.kind).icon} {r.n.label}
                </span>
                <span className="cost-row-hint">{Math.round((r.avg / avgTotal) * 100)}%</span>
                <span className="cost-row-amount">{fmtUsd(r.avg)}</span>
                <span className="cost-bar" style={{ width: `${(r.avg / maxAvg) * 88}%` }} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function fmtMeasured(v: number): string {
  if (!Number.isFinite(v)) return '∞'
  if (v >= 10_000) return Math.round(v).toLocaleString()
  if (v >= 100) return String(Math.round(v))
  return v.toFixed(1)
}
