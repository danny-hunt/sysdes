import { useMemo } from 'react'
import { simData } from '../../state/simStore'

interface ChartProps {
  series: string | string[]
  /** Display labels matching series order. */
  labels?: string[]
  height?: number
  /** Horizontal threshold line (e.g. an SLO limit). */
  threshold?: number
  /** Shade this tick range (breach window). */
  shade?: { fromTick: number; toTick: number } | null
  /** Vertical marker at this tick (current view time). */
  marker?: number
  unit?: string
  logScale?: boolean
}

const COLORS = ['#6fd0ff', '#ffb84d', '#c9a2f5', '#8fe3c0']
const W = 280

/** Minimal SVG line chart over sim metric buffers. Re-renders on tickVersion bumps upstream. */
export function Chart({ series, labels, height = 64, threshold, shade, marker, unit, logScale }: ChartProps) {
  const names = Array.isArray(series) ? series : [series]
  const ticks = simData.ticksFilled

  const { paths, max, latest } = useMemo(() => {
    const step = Math.max(Math.ceil(ticks / W), 1)
    let max = threshold !== undefined ? threshold * 1.15 : 0
    const sampled: number[][] = names.map((name) => {
      const buf = simData.series.get(name)
      const pts: number[] = []
      if (!buf) return pts
      for (let i = 0; i < ticks; i += step) {
        // Max within the bucket so spikes stay visible when downsampled.
        let v = 0
        for (let j = i; j < Math.min(i + step, ticks); j++) v = Math.max(v, buf[j] ?? 0)
        pts.push(v)
        max = Math.max(max, v)
      }
      return pts
    })
    if (max <= 0) max = 1
    const y = (v: number) =>
      logScale
        ? height - (Math.log10(1 + v) / Math.log10(1 + max)) * (height - 4) - 2
        : height - (v / max) * (height - 4) - 2
    const paths = sampled.map((pts) =>
      pts.length === 0 ? '' : pts.map((v, i) => `${i === 0 ? 'M' : 'L'}${((i * step) / ticks) * W},${y(v)}`).join(' '),
    )
    const latest = names.map((name) => {
      const buf = simData.series.get(name)
      return buf && ticks > 0 ? buf[ticks - 1] ?? 0 : 0
    })
    return { paths, max, latest }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [names.join(','), ticks, threshold, height, logScale])

  const yOf = (v: number) =>
    logScale
      ? height - (Math.log10(1 + v) / Math.log10(1 + max)) * (height - 4) - 2
      : height - (v / max) * (height - 4) - 2

  return (
    <div className="chart">
      <svg width={W} height={height} className="chart-svg">
        {shade && ticks > 0 && (
          <rect
            x={(shade.fromTick / ticks) * W}
            y={0}
            width={Math.max(((shade.toTick - shade.fromTick) / ticks) * W, 2)}
            height={height}
            className="chart-shade"
          />
        )}
        {threshold !== undefined && (
          <line x1={0} x2={W} y1={yOf(threshold)} y2={yOf(threshold)} className="chart-threshold" />
        )}
        {paths.map((d, i) => (
          <path key={i} d={d} fill="none" stroke={COLORS[i % COLORS.length]} strokeWidth={1.5} />
        ))}
        {marker !== undefined && ticks > 0 && (
          <line
            x1={(marker / ticks) * W}
            x2={(marker / ticks) * W}
            y1={0}
            y2={height}
            className="chart-marker"
          />
        )}
      </svg>
      {labels && (
        <div className="chart-legend">
          {labels.map((l, i) => (
            <span key={l} style={{ color: COLORS[i % COLORS.length] }}>
              {l} {fmtVal(latest[i] ?? 0)}
              {unit}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

function fmtVal(v: number): string {
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`
  if (v >= 100) return String(Math.round(v))
  if (v >= 1) return v.toFixed(1)
  return v.toFixed(2)
}
