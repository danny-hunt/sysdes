import { Panel } from '@xyflow/react'
import { useProblemStore } from '../../state/problemStore'
import { useSimStore } from '../../state/simStore'
import { classColor } from '../classColors'

/** Which line color belongs to which traffic class (transit-map legend). */
export function ClassLegend() {
  const problem = useProblemStore((s) => s.current)
  const classes = problem?.requestClasses ?? []
  if (classes.length === 0) return null
  const ids = classes.map((c) => c.id)
  return (
    <Panel position="top-left" className="class-legend">
      <div className="class-legend-title">Traffic classes</div>
      {classes.map((c) => (
        <div key={c.id} className="class-legend-row">
          <span className="class-legend-line" style={{ background: classColor(c.id, ids) }} />
          <span style={{ color: classColor(c.id, ids) }}>
            {c.id} · {c.kind}
          </span>
        </div>
      ))}
    </Panel>
  )
}

/** Drafting-sheet title block, bottom-right corner of the canvas. */
export function TitleBlock() {
  const problem = useProblemStore((s) => s.current)
  const mode = useSimStore((s) => s.mode)
  const simTimeS = useSimStore((s) => s.simTimeS)
  const viewTimeS = useSimStore((s) => s.viewTimeS)
  const t = viewTimeS ?? simTimeS
  return (
    <Panel position="bottom-right" className="title-block">
      <div className="title-block-row">
        <span>Proj</span>
        <span>{problem?.title ?? 'sysdes'}</span>
      </div>
      <div className="title-block-row">
        <span>Sheet 1/1</span>
        <span>Scale NTS</span>
      </div>
      {mode === 'sim' && (
        <div className="title-block-row">
          <span>Sim</span>
          <span>T+{fmtClock(t)}</span>
        </div>
      )}
    </Panel>
  )
}

function fmtClock(totalS: number): string {
  const pad = (x: number) => String(x).padStart(2, '0')
  const h = Math.floor(totalS / 3600)
  const m = Math.floor((totalS % 3600) / 60)
  const s = Math.floor(totalS % 60)
  return `${pad(h)}:${pad(m)}:${pad(s)}`
}
