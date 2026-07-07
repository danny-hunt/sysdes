import { useState } from 'react'
import { kindDef, nodeCostMo } from '../../catalog'
import { setPath } from '../../engine/paramPath'
import { MAX_SWEEP_COMBOS, sortSweepResults, sweepComboCount, type SweepAxis } from '../../engine/sweep'
import { useDesignStore } from '../../state/designStore'
import { useSweepStore } from '../../state/sweepStore'
import { startSweep } from '../sim/sweepClient'
import { fmtUsd } from './CostPanel'

/**
 * Corner panel managing parameter-sweep axes (added via the ⇅ button next to
 * any number field in the inspector) and showing headless sweep results
 * ranked cheapest-passing-first.
 */
export function SweepPanel() {
  const axes = useSweepStore((s) => s.axes)
  const running = useSweepStore((s) => s.running)
  const progress = useSweepStore((s) => s.progress)
  const results = useSweepStore((s) => s.results)
  const error = useSweepStore((s) => s.error)
  const removeAxis = useSweepStore((s) => s.removeAxis)
  const nodes = useDesignStore((s) => s.nodes)

  if (axes.length === 0) return null

  const combos = sweepComboCount(axes)
  const missingNode = axes.some((a) => !nodes.some((n) => n.id === a.nodeId))
  const disabled = running || combos === 0 || combos > MAX_SWEEP_COMBOS || missingNode

  return (
    <details className="corner-panel sweep-panel" open>
      <summary>
        ⇅ Sweep ({axes.length} ax{axes.length === 1 ? 'is' : 'es'} · {combos} runs)
      </summary>
      <div className="sweep-body">
        {axes.map((a, i) => (
          <AxisRow key={`${a.nodeId}:${a.paramPath}`} axis={a} index={i} onRemove={() => removeAxis(i)} />
        ))}
        {combos > MAX_SWEEP_COMBOS && <div className="sweep-warn">max {MAX_SWEEP_COMBOS} combinations — trim some values</div>}
        {missingNode && <div className="sweep-warn">an axis targets a deleted node — remove it</div>}
        {error && <div className="sweep-warn">{error}</div>}
        <button className="primary sweep-run" disabled={disabled} onClick={startSweep}>
          {running && progress ? `Sweeping ${progress.done}/${progress.total}…` : `Run ${combos} combos`}
        </button>
        {running && progress && (
          <div className="sweep-progress">
            <div className="sweep-progress-fill" style={{ width: `${(progress.done / progress.total) * 100}%` }} />
          </div>
        )}
        {results && <SweepResults />}
      </div>
    </details>
  )
}

function AxisRow({ axis, index, onRemove }: { axis: SweepAxis; index: number; onRemove: () => void }) {
  const node = useDesignStore((s) => s.nodes.find((n) => n.id === axis.nodeId))
  const setAxisValues = useSweepStore((s) => s.setAxisValues)
  const [raw, setRaw] = useState(axis.values.join(', '))

  const commit = () => {
    const values = [...new Set(raw.split(',').map((v) => Number(v.trim())).filter((v) => Number.isFinite(v)))]
    if (values.length > 0) setAxisValues(index, values)
    setRaw((values.length > 0 ? values : axis.values).join(', '))
  }

  const label = node ? kindDef(node.kind).fields.find((f) => f.key === axis.paramPath)?.label ?? axis.paramPath : axis.paramPath
  return (
    <div className={`sweep-axis ${node ? '' : 'sweep-axis-missing'}`}>
      <span className="sweep-axis-label" title={`${axis.nodeId} · ${axis.paramPath}`}>
        {node ? `${kindDef(node.kind).icon} ${node.label}` : '⚠ deleted node'} · {label}
      </span>
      <input
        className="sweep-axis-values"
        value={raw}
        onChange={(e) => setRaw(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
      <button className="ghost sweep-axis-remove" title="Remove axis" onClick={onRemove}>
        ✕
      </button>
    </div>
  )
}

function SweepResults() {
  const axes = useSweepStore((s) => s.axes)
  const results = useSweepStore((s) => s.results)
  const nodes = useDesignStore((s) => s.nodes)
  const setParams = useDesignStore((s) => s.setParams)
  if (!results) return null

  const sorted = sortSweepResults(results)
  const cheapest = sorted.find((r) => r.pass)
  const currentEst = nodes.reduce((s, n) => s + nodeCostMo(n.kind, n.params), 0)

  const apply = (values: number[]) => {
    for (let i = 0; i < axes.length; i++) {
      const axis = axes[i]!
      const node = useDesignStore.getState().nodes.find((n) => n.id === axis.nodeId)
      if (node) setParams(node.id, setPath(node.params, axis.paramPath, values[i]))
    }
  }

  return (
    <div className="sweep-results">
      {cheapest ? (
        <div className="sweep-headline">
          cheapest passing: <b>{fmtUsd(cheapest.totalCostMo)}/mo</b>
          <span className="muted"> (current est. {fmtUsd(currentEst)}/mo)</span>
        </div>
      ) : (
        <div className="sweep-headline sweep-warn">no combination passed every SLO</div>
      )}
      <table className="sweep-table">
        <thead>
          <tr>
            {axes.map((a) => {
              const node = nodes.find((n) => n.id === a.nodeId)
              return <th key={`${a.nodeId}:${a.paramPath}`}>{node ? kindDef(node.kind).fields.find((f) => f.key === a.paramPath)?.label ?? a.paramPath : a.paramPath}</th>
            })}
            <th></th>
            <th>$/mo</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.values.join('|')} className={r.pass ? 'sweep-pass' : 'sweep-fail'}>
              {r.values.map((v, i) => (
                <td key={i}>{v}</td>
              ))}
              <td>
                <span className={`run-grade grade-${r.grade === '—' ? 'F' : r.grade}`}>{r.grade}</span>
              </td>
              <td className="sweep-cost">{r.grade === '—' ? '—' : fmtUsd(r.totalCostMo)}</td>
              <td>
                {r.pass ? (
                  <button className="ghost sweep-apply" onClick={() => apply(r.values)}>
                    apply
                  </button>
                ) : (
                  <span className="sweep-failed-slos" title={r.failedSlos.join('\n')}>
                    {r.failedSlos.join(', ').slice(0, 28)}
                    {r.failedSlos.join(', ').length > 28 ? '…' : ''}
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
