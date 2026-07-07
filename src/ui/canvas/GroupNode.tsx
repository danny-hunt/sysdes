import { NodeResizer, type Node, type NodeProps } from '@xyflow/react'
import { memo } from 'react'
import { GROUP_PRESETS, type GroupKind } from '../../state/designStore'

export interface GroupNodeData extends Record<string, unknown> {
  kind: GroupKind
  label: string
  color: string
  text?: string
  rttMs?: number
  editable: boolean
}

export type GroupNodeType = Node<GroupNodeData, 'groupBox'>

/**
 * A labelled bounding box: region / availability zone / network boundary /
 * sticky note. Purely visual except region+zone, whose geometric containment
 * stamps membership onto the engine graph.
 */
function GroupNodeInner({ data, selected }: NodeProps<GroupNodeType>) {
  const preset = GROUP_PRESETS[data.kind]
  const style = { '--gb': data.color } as React.CSSProperties

  if (data.kind === 'note') {
    return (
      <div className={`note-box ${selected ? 'selected' : ''}`} style={style}>
        <NodeResizer isVisible={selected && data.editable} minWidth={120} minHeight={70} />
        <div className="note-box-title">📝 {data.label}</div>
        <div className="note-box-text">{data.text}</div>
      </div>
    )
  }

  return (
    <div className={`group-box group-box-${data.kind} ${selected ? 'selected' : ''}`} style={style}>
      <NodeResizer isVisible={selected && data.editable} minWidth={140} minHeight={90} />
      <div className="group-box-label">
        <span className="group-box-icon">{preset.icon}</span>
        <span>{data.label}</span>
        {data.kind === 'region' && data.rttMs !== undefined && (
          <span className="group-box-rtt">{data.rttMs}ms RTT</span>
        )}
      </div>
    </div>
  )
}

export const GroupNode = memo(GroupNodeInner)
