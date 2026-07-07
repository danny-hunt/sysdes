import { Handle, Position, type Node, type NodeProps } from '@xyflow/react'
import { memo } from 'react'
import { kindDef } from '../../catalog'
import type { NodeKind, NodeParams } from '../../engine/types'

export interface SysNodeData extends Record<string, unknown> {
  kind: NodeKind
  label: string
  statLine: string
  issue?: string
  /** "Why this choice" annotation, shown as a 📝 tooltip. */
  rationale?: string
  /** Color of the containing region box (membership hint dot). */
  regionColor?: string
  /** Sim overlays (0..1+ heat, set during simulation). */
  heat?: number
  dead?: boolean
  dropping?: boolean
  /** Gray failure active: erroring while latency/util look healthy. */
  gray?: boolean
  instances?: number
  extraLine?: string
}

export type SysNodeType = Node<SysNodeData, 'sys'>

/**
 * Utilization -> heat color on the blueprint ramp: calm nodes keep the ink
 * seam border, then dim ink -> amber -> red as load climbs.
 */
export function heatColor(util: number): string {
  const u = Math.min(Math.max(util, 0), 1.2)
  if (u < 0.5) return 'var(--border)'
  if (u < 0.9) {
    const t = (u - 0.5) / 0.4
    return `hsl(${203 - t * 167} ${34 + t * 60}% ${67 - t * 2}%)`
  }
  const t = Math.min((u - 0.9) / 0.3, 1)
  return `hsl(${36 - t * 36} ${94 - t * 20}% ${65 - t * 3}%)`
}

function SysNodeInner({ data, selected }: NodeProps<SysNodeType>) {
  const def = kindDef(data.kind)
  const heat = data.heat
  const style: React.CSSProperties = {}
  if (heat !== undefined) style.borderColor = heatColor(heat)
  if (data.dead) style.opacity = 0.45

  const cls = [
    'sys-node',
    selected ? 'selected' : '',
    data.issue ? 'has-issue' : '',
    data.dropping ? 'dropping' : '',
    data.gray ? 'gray-failing' : '',
    heat !== undefined && heat >= 0.9 ? 'hot' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={cls} style={style} title={data.issue}>
      {data.kind !== 'source' && data.kind !== 'scheduler' && <Handle type="target" position={Position.Left} />}
      <div className="sys-node-head">
        <span className="sys-node-icon">{data.dead ? '💀' : def.icon}</span>
        <span className="sys-node-label">{data.label}</span>
        {data.rationale && (
          <span className="sys-node-memo" title={data.rationale}>
            📝
          </span>
        )}
        {data.regionColor && <span className="sys-node-region-dot" style={{ background: data.regionColor }} />}
        {data.gray && (
          <span className="sys-node-gray" title="gray failure: erroring without any latency change">
            🌫
          </span>
        )}
        {data.issue && <span className="sys-node-badge">!</span>}
      </div>
      <div className="sys-node-sub">{data.statLine}</div>
      {data.extraLine && <div className="sys-node-extra">{data.extraLine}</div>}
      <Handle type="source" position={Position.Right} />
    </div>
  )
}

export const SysNode = memo(SysNodeInner)

/** One-line summary of a node's key sizing, shown on the node card. */
export function statLine(kind: NodeKind, params: NodeParams): string {
  const p = params as unknown as Record<string, number | string | boolean>
  switch (kind) {
    case 'source':
      return 'traffic in'
    case 'cdn':
      return `hit ${Math.round((p['hitRatio'] as number) * 100)}%`
    case 'lb':
      return `${p['instances']}× · ${p['maxRps']} rps`
    case 'gateway':
      return `limit ${p['rateLimitRps']} rps`
    case 'service':
      return `${p['instances']}× · ${p['serviceTimeMs']}ms`
    case 'cache': {
      const base =
        p['hitRatioMode'] === 'derived'
          ? `${p['instances']}× · ${p['memoryGB'] ?? 4}GB · hit auto`
          : `${p['instances']}× · hit ${Math.round((p['hitRatio'] as number) * 100)}%`
      return p['hashing'] === 'modulo' ? `${base} · modulo hash` : base
    }
    case 'queue':
      return `${p['consumers']} consumers${p['idempotency'] === 'keys' ? ' · idem' : ''}`
    case 'sql': {
      const shards = (p['shards'] as number) ?? 1
      const core = `1+${p['replicas']} · pool ${p['connectionPool']}${p['readFrom'] === 'primary' ? ' · strong' : ''}`
      return shards > 1 ? `${shards} shards × (1+${p['replicas']}) · pool ${p['connectionPool']}` : core
    }
    case 'nosql': {
      const r = (p['readQuorum'] as number) ?? 1
      const w = (p['writeQuorum'] as number) ?? 1
      return `${p['shards']} shards · RF${p['replicationFactor']}${r !== 1 || w !== 1 ? ` R${r}W${w}` : ''}`
    }
    case 'objectstore':
      return `${p['storedGB']} GB`
    case 'search':
      return `${p['instances']}× · ${p['serviceTimeMs']}ms`
    case 'wsgateway':
      return `${p['instances']}× · ${p['maxConnsPerInstance']} conns`
    case 'pubsub':
      return `${p['consumersPerSub']} consumers / sub${p['idempotency'] === 'keys' ? ' · idem' : ''}`
    case 'thirdparty':
      return `~${p['baseLatencyMs']}ms · ${p['errorPct']}% err`
    case 'auth':
      return `${p['instances']}× · hit ${Math.round((p['tokenCacheHit'] as number) * 100)}%`
    case 'scheduler':
      return `every ${p['everyS']}s → ${p['burstRps']} rps`
    case 'streamproc':
      return `${p['workers']} workers · ${p['windowS']}s window`
  }
}
