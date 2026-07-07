import { kindDef } from '../../catalog'
import { behaviors } from '../../engine/nodes'
import { useDesignStore } from '../../state/designStore'
import { useProblemStore } from '../../state/problemStore'
import { simSeriesAt, useSimStore, viewTick } from '../../state/simStore'
import { useUiStore } from '../../state/uiStore'
import { fmtUsd } from '../panels/CostPanel'
import { Chart } from './Chart'

/** Right-hand drawer with live charts during simulation. */
export function MetricsDrawer() {
  const problem = useProblemStore((s) => s.current)
  const selectedNodeId = useUiStore((s) => s.selectedNodeId)
  const selectedEdgeId = useUiStore((s) => s.selectedEdgeId)
  const nodes = useDesignStore((s) => s.nodes)
  const node = nodes.find((n) => n.id === selectedNodeId)
  const edge = useDesignStore((s) => s.edges.find((e) => e.id === selectedEdgeId))
  useSimStore((s) => s.tickVersion) // re-render on new data
  const marker = viewTick()

  // Live cost breakdown at the viewed tick (scrub-aware).
  const totalCost = simSeriesAt('total.costMo', marker)
  const budget = problem?.budgetUsdMo
  const costRows = nodes
    .map((n) => ({ n, cost: simSeriesAt(`n.${n.id}.costMo`, marker) }))
    .filter((r) => r.cost >= 1)
    .sort((a, b) => b.cost - a.cost)
    .slice(0, 5)
  const maxCost = costRows[0]?.cost ?? 1

  return (
    <aside className="metrics-drawer">
      <div className="drawer-section">
        <div className="drawer-title">End-to-end</div>
        {problem?.requestClasses.map((c) => {
          const latencySlos = problem.slos.filter(
            (s) => s.kind === 'latency' && s.classId === c.id && (s.pct === 99 || s.pct === 50),
          )
          const threshold = latencySlos.find((s) => s.kind === 'latency' && s.pct === 99) as
            | { maxMs: number }
            | undefined
          return (
            <div key={c.id} className="drawer-chart">
              <div className="drawer-chart-title">{c.id} latency</div>
              <Chart
                series={[`c.${c.id}.p50ms`, `c.${c.id}.p99ms`]}
                labels={['p50', 'p99']}
                threshold={threshold?.maxMs}
                marker={marker}
                unit="ms"
                logScale
              />
              <div className="drawer-chart-title">{c.id} traffic & success</div>
              <Chart series={[`c.${c.id}.offered`, `c.${c.id}.failed`]} labels={['offered', 'failed']} marker={marker} unit=" rps" />
            </div>
          )
        })}
      </div>

      <details className="drawer-section drawer-cost">
        <summary className="drawer-title">
          💰 {fmtUsd(totalCost)}/mo
          {budget !== undefined && (
            <span className={totalCost > budget ? 'cost-over' : 'muted'}> · budget {fmtUsd(budget)}</span>
          )}
        </summary>
        <div className="drawer-cost-rows">
          {costRows.map((r) => (
            <div key={r.n.id} className="cost-row">
              <span className="cost-row-label">
                {kindDef(r.n.kind).icon} {r.n.label}
              </span>
              <span className="cost-row-amount">{fmtUsd(r.cost)}</span>
              <span className="cost-bar" style={{ width: `${(r.cost / maxCost) * 88}%` }} />
            </div>
          ))}
        </div>
      </details>

      {node && (
        <div className="drawer-section">
          <div className="drawer-title">
            {kindDef(node.kind).icon} {node.label}
          </div>
          <div className="drawer-chart">
            <div className="drawer-chart-title">throughput</div>
            <Chart
              series={[`n.${node.id}.in`, `n.${node.id}.served`, `n.${node.id}.dropped`]}
              labels={['in', 'served', 'dropped']}
              marker={marker}
              unit=" rps"
            />
            <div className="drawer-chart-title">utilization / instances</div>
            <Chart series={[`n.${node.id}.util`, `n.${node.id}.instances`]} labels={['ρ', 'inst']} threshold={1} marker={marker} />
            <div className="drawer-chart-title">local p99</div>
            <Chart series={`n.${node.id}.p99ms`} labels={['p99']} marker={marker} unit="ms" logScale />
            {(behaviors[node.kind]?.extraSeries ?? []).map((extra) => (
              <div key={extra}>
                <div className="drawer-chart-title">{extra}</div>
                <Chart series={`n.${node.id}.${extra}`} labels={[extra]} marker={marker} />
              </div>
            ))}
          </div>
        </div>
      )}

      {edge && (
        <div className="drawer-section">
          <div className="drawer-title">
            → {edge.from} → {edge.to}
          </div>
          <div className="drawer-chart">
            <Chart
              series={[`e.${edge.id}.rps`, `e.${edge.id}.retries`, `e.${edge.id}.timeouts`]}
              labels={['rps', 'retries', 'timeouts']}
              marker={marker}
              unit=" rps"
            />
          </div>
        </div>
      )}

      {!node && !edge && <div className="drawer-hint">Click a node or edge to pin its charts.</div>}
    </aside>
  )
}
