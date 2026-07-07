import { baseRpsAt } from '../../engine/arrival'
import type { ArrivalPattern, ProblemSpec, RequestClass } from '../../engine/types'
import { useDesignStore } from '../../state/designStore'

/** SVG preview of an arrival curve over the problem duration. */
export function ArrivalPreview({ pattern, durationS, height = 44 }: { pattern: ArrivalPattern; durationS: number; height?: number }) {
  const W = 260
  const samples = 120
  let peak = 0
  const pts: number[] = []
  for (let i = 0; i <= samples; i++) {
    const v = baseRpsAt(pattern, (i / samples) * durationS)
    pts.push(v)
    peak = Math.max(peak, v)
  }
  if (peak <= 0) peak = 1
  const d = pts
    .map((v, i) => `${i === 0 ? 'M' : 'L'}${(i / samples) * W},${height - (v / peak) * (height - 6) - 3}`)
    .join(' ')
  return (
    <div className="arrival-preview">
      <svg width={W} height={height} className="chart-svg">
        <path d={d} fill="none" stroke="var(--accent)" strokeWidth={1.5} />
      </svg>
      <div className="chart-legend">
        <span>peak {peak >= 1000 ? `${(peak / 1000).toFixed(1)}k` : Math.round(peak)} rps</span>
      </div>
    </div>
  )
}

/**
 * Per-class traffic editor shown on the traffic source node. Edits are stored
 * as design-level overrides of the problem's arrival patterns — the problem
 * itself is untouched, and "reset" returns to its curve.
 */
export function TrafficEditor({ problem }: { problem: ProblemSpec }) {
  const overrides = useDesignStore((s) => s.trafficOverrides)
  const setOverride = useDesignStore((s) => s.setTrafficOverride)

  return (
    <div className="field-group">
      <div className="field-group-title">Input traffic</div>
      {problem.requestClasses.map((cls) => (
        <ClassTraffic
          key={cls.id}
          cls={cls}
          durationS={problem.durationS}
          override={overrides[cls.id]}
          onChange={(p) => setOverride(cls.id, p)}
        />
      ))}
      {(problem.events ?? []).some((e) => e.type === 'trafficMultiplier') && (
        <div className="inspector-desc">Scripted traffic-spike events multiply these curves on top.</div>
      )}
    </div>
  )
}

function ClassTraffic({
  cls,
  durationS,
  override,
  onChange,
}: {
  cls: RequestClass
  durationS: number
  override?: ArrivalPattern
  onChange: (p: ArrivalPattern | undefined) => void
}) {
  const pattern = override ?? cls.arrival
  const patch = (next: ArrivalPattern) => onChange(next)

  const setPoint = (i: number, key: 'tS' | 'rps', value: number) => {
    const points = pattern.points.map((p, j) => (j === i ? { ...p, [key]: Math.max(value, 0) } : p))
    patch({ ...pattern, points })
  }

  return (
    <details className="traffic-class" open={override !== undefined}>
      <summary>
        <b>{cls.id}</b> <span className="muted">({cls.kind}{cls.asyncAfterEnqueue ? ', async' : ''} · {cls.payloadKB} KB)</span>
        {override && <span className="chip traffic-modified">modified</span>}
      </summary>
      <ArrivalPreview pattern={pattern} durationS={durationS} />
      <div className="traffic-points">
        <div className="traffic-points-head">
          <span>t (s)</span>
          <span>rps</span>
          <span />
        </div>
        {pattern.points.map((p, i) => (
          <div key={i} className="traffic-point-row">
            <input
              type="number"
              value={p.tS}
              min={0}
              max={durationS}
              onChange={(e) => !Number.isNaN(e.target.valueAsNumber) && setPoint(i, 'tS', e.target.valueAsNumber)}
            />
            <input
              type="number"
              value={p.rps}
              min={0}
              onChange={(e) => !Number.isNaN(e.target.valueAsNumber) && setPoint(i, 'rps', e.target.valueAsNumber)}
            />
            <button
              className="ghost tiny"
              disabled={pattern.points.length <= 1}
              onClick={() => patch({ ...pattern, points: pattern.points.filter((_, j) => j !== i) })}
            >
              ✕
            </button>
          </div>
        ))}
        <div className="traffic-actions">
          <button
            className="ghost tiny"
            onClick={() => {
              const last = pattern.points[pattern.points.length - 1]!
              patch({
                ...pattern,
                points: [...pattern.points, { tS: Math.min(last.tS + 60, durationS), rps: last.rps }],
              })
            }}
          >
            + point
          </button>
          <label className="field traffic-jitter">
            <span>jitter</span>
            <input
              type="number"
              value={pattern.jitterPct ?? 0}
              min={0}
              max={1}
              step={0.01}
              onChange={(e) =>
                !Number.isNaN(e.target.valueAsNumber) && patch({ ...pattern, jitterPct: e.target.valueAsNumber })
              }
            />
          </label>
          {!pattern.diurnal && (
            <button
              className="ghost tiny"
              onClick={() => patch({ ...pattern, diurnal: { amplitude: 0.3, periodS: durationS } })}
            >
              + daily cycle
            </button>
          )}
          {override && (
            <button className="ghost tiny" onClick={() => onChange(undefined)}>
              reset
            </button>
          )}
        </div>
        {pattern.diurnal && (
          <div className="traffic-actions">
            <label className="field traffic-jitter">
              <span>cycle ±</span>
              <input
                type="number"
                value={pattern.diurnal.amplitude}
                min={0}
                max={1}
                step={0.05}
                onChange={(e) =>
                  !Number.isNaN(e.target.valueAsNumber) &&
                  patch({ ...pattern, diurnal: { ...pattern.diurnal!, amplitude: e.target.valueAsNumber } })
                }
              />
            </label>
            <label className="field traffic-jitter">
              <span>period (s)</span>
              <input
                type="number"
                value={pattern.diurnal.periodS ?? 86_400}
                min={10}
                onChange={(e) =>
                  !Number.isNaN(e.target.valueAsNumber) &&
                  patch({ ...pattern, diurnal: { ...pattern.diurnal!, periodS: Math.max(e.target.valueAsNumber, 10) } })
                }
              />
            </label>
            <button
              className="ghost tiny"
              onClick={() => {
                const { diurnal: _drop, ...rest } = pattern
                patch(rest)
              }}
            >
              ✕ cycle
            </button>
          </div>
        )}
      </div>
    </details>
  )
}
