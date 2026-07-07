import { useSimStore } from '../../state/simStore'
import { useUiStore } from '../../state/uiStore'

/** Live SLO chips across the top of the canvas during simulation. */
export function SloTicker() {
  const scorecard = useSimStore((s) => s.scorecard)
  const pinNode = useUiStore((s) => s.pinNode)
  const selectNode = useUiStore((s) => s.selectNode)
  if (!scorecard) return null

  return (
    <div className="slo-ticker">
      {scorecard.results.map((r, i) => {
        const closeToLimit =
          r.pass &&
          r.target > 0 &&
          r.slo.kind !== 'durability' && // structural: pass/fail only
          (r.slo.kind === 'availability' ? r.measured < r.target + (100 - r.target) * 0.5 : r.measured > r.target * 0.8)
        return (
          <button
            key={i}
            className={`slo-chip ${r.pass ? (closeToLimit ? 'amber' : 'ok') : 'fail'}`}
            title={`${r.label}\nmeasured: ${r.measured.toFixed(1)} / target ${r.target}${r.attribution ? `\n${r.attribution}` : ''}`}
            onClick={() => {
              if (r.culpritNodeId) {
                selectNode(r.culpritNodeId)
                pinNode(r.culpritNodeId)
              }
            }}
          >
            {r.pass ? '●' : '✕'} {shortLabel(r.label)}
          </button>
        )
      })}
    </div>
  )
}

function shortLabel(label: string): string {
  return label.replace(' latency', '').replace('availability', 'avail').replace('(rolling60s)', '').replace('(overall)', '').trim()
}
