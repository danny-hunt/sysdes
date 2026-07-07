import { BaseEdge, EdgeLabelRenderer, getBezierPath, type Edge, type EdgeProps } from '@xyflow/react'
import { memo } from 'react'

export interface EdgeLabelPart {
  text: string
  /** Omitted = dim ink. */
  color?: string
}

export interface ClassEdgeData extends Record<string, unknown> {
  /**
   * One stroke per traffic-class line. 1 entry = single colored path,
   * 2 = parallel lines, empty = neutral ink (no classes, or 3+ collapsed).
   */
  colors: string[]
  width: number
  labelParts?: EdgeLabelPart[]
}

export type ClassEdgeType = Edge<ClassEdgeData, 'class'>

/** Edge rendered as its traffic classes' colored lines (transit-map style). */
function ClassEdgeInner(props: EdgeProps<ClassEdgeType>) {
  const { sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected } = props
  const colors = data && data.colors.length > 0 ? data.colors : ['var(--edge)']
  const width = data?.width ?? 1.5
  // Parallel-line spacing; grows with sim line width so strokes never merge.
  const gap = Math.max(3, width * 0.9)
  const [centerPath, labelX, labelY] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition })

  return (
    <>
      {selected && (
        <BaseEdge
          path={centerPath}
          interactionWidth={0}
          style={{
            stroke: 'var(--accent)',
            strokeWidth: width + (colors.length - 1) * gap * 2 + 6,
            opacity: 0.3,
            strokeDasharray: 'none',
          }}
        />
      )}
      {colors.map((stroke, i) => {
        const off = (i - (colors.length - 1) / 2) * gap * 2
        const path =
          off === 0
            ? centerPath
            : getBezierPath({
                sourceX,
                sourceY: sourceY + off,
                sourcePosition,
                targetX,
                targetY: targetY + off,
                targetPosition,
              })[0]
        return <BaseEdge key={`${stroke}-${i}`} path={path} style={{ stroke, strokeWidth: width }} />
      })}
      {data?.labelParts && data.labelParts.length > 0 && (
        <EdgeLabelRenderer>
          <div
            className="edge-label"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            {data.labelParts.map((p, i) => (
              <span key={i} style={p.color ? { color: p.color } : undefined}>
                {p.text}
              </span>
            ))}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  )
}

export const ClassEdge = memo(ClassEdgeInner)
