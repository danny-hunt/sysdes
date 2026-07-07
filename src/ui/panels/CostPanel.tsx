import { useMemo } from 'react'
import { kindDef, nodeCostBreakdown, nodeCostMo } from '../../catalog'
import { useDesignStore } from '../../state/designStore'
import { useProblemStore } from '../../state/problemStore'
import { useUiStore } from '../../state/uiStore'

export function fmtUsd(v: number): string {
  return `$${Math.round(v).toLocaleString()}`
}

/**
 * Estimated monthly cost per node, itemized. Provisioned costs only — the
 * live simulation adds traffic-dependent costs (egress, per-request billing).
 */
export function CostPanel() {
  const nodes = useDesignStore((s) => s.nodes)
  const problem = useProblemStore((s) => s.current)
  const selectNode = useUiStore((s) => s.selectNode)

  const rows = useMemo(
    () =>
      nodes
        .map((n) => {
          const terms = nodeCostBreakdown(n.kind, n.params)
          const dominant = terms.reduce((a, b) => (b.usdMo > a.usdMo ? b : a), { label: '', usdMo: 0 })
          return { n, cost: nodeCostMo(n.kind, n.params), hint: dominant.label }
        })
        .filter((r) => r.cost > 0)
        .sort((a, b) => b.cost - a.cost),
    [nodes],
  )

  if (rows.length === 0) return null
  const total = rows.reduce((s, r) => s + r.cost, 0)
  const max = rows[0]?.cost ?? 1
  const budget = problem?.budgetUsdMo
  const over = budget !== undefined && total > budget

  return (
    <details className="corner-panel cost-panel">
      <summary className={over ? 'over-budget' : ''}>
        💰 {fmtUsd(total)}/mo est.
        {budget !== undefined && <span className="muted"> · budget {fmtUsd(budget)}</span>}
      </summary>
      <div className="cost-rows">
        {rows.map((r) => (
          <button key={r.n.id} className="cost-row" onClick={() => selectNode(r.n.id)}>
            <span className="cost-row-label">
              {kindDef(r.n.kind).icon} {r.n.label}
            </span>
            <span className="cost-row-hint">{r.hint}</span>
            <span className="cost-row-amount">{fmtUsd(r.cost)}</span>
            <span className="cost-bar" style={{ width: `${(r.cost / max) * 100}%` }} />
          </button>
        ))}
        <div className="cost-footnote">traffic costs (egress, per-request) appear during simulation</div>
      </div>
    </details>
  )
}
