import { useMemo } from 'react'
import { useDesignStore } from '../../state/designStore'
import { useUiStore } from '../../state/uiStore'
import { deriveChanges } from '../changesSummary'

/**
 * Everything the user has changed away from catalog defaults, derived by
 * diffing the current design — a reviewable record of the design's decisions.
 */
export function ChangesLog() {
  const nodes = useDesignStore((s) => s.nodes)
  const edges = useDesignStore((s) => s.edges)
  const trafficOverrides = useDesignStore((s) => s.trafficOverrides)
  const selectNode = useUiStore((s) => s.selectNode)
  const selectEdge = useUiStore((s) => s.selectEdge)

  const rows = useMemo(() => deriveChanges(nodes, edges, trafficOverrides), [nodes, edges, trafficOverrides])

  if (rows.length === 0) return null

  return (
    <details className="corner-panel changes-log">
      <summary>
        ⚙ {rows.length} change{rows.length > 1 ? 's' : ''} from defaults
      </summary>
      <div className="changes-log-rows">
        {rows.map((r) => (
          <button
            key={r.key}
            className="changes-log-row"
            onClick={() => {
              if (r.target.nodeId) selectNode(r.target.nodeId)
              else if (r.target.edgeId) selectEdge(r.target.edgeId)
            }}
          >
            <span className="changes-log-label">{r.label}</span>
            <span className="changes-log-detail">{r.detail}</span>
          </button>
        ))}
      </div>
    </details>
  )
}
