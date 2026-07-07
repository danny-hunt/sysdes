import { useState } from 'react'
import { catalog, categories } from '../../catalog'
import type { NodeKind } from '../../engine/types'
import { GROUP_PRESETS, useDesignStore, type GroupKind } from '../../state/designStore'
import { useProblemStore } from '../../state/problemStore'
import { useUiStore } from '../../state/uiStore'

const GROUP_KINDS: GroupKind[] = ['region', 'zone', 'boundary', 'note']

const GROUP_HINTS: Record<GroupKind, string> = {
  region: 'Geographic region — nodes inside belong to it; cross-region edges pay network RTT.',
  zone: 'Availability zone — groups nodes into a correlated failure domain.',
  boundary: 'Visual-only box for network/trust boundaries (VPC, DMZ…).',
  note: 'Sticky note for annotating the design.',
}

export function Palette() {
  const [filter, setFilter] = useState('')
  const addNode = useDesignStore((s) => s.addNode)
  const addGroup = useDesignStore((s) => s.addGroup)
  const nodes = useDesignStore((s) => s.nodes)
  const selectNode = useUiStore((s) => s.selectNode)
  const selectGroup = useUiStore((s) => s.selectGroup)
  const palette = useProblemStore((s) => s.current?.palette)

  const defs = Object.values(catalog).filter(
    (d) =>
      (!palette || palette.includes(d.kind) || d.kind === 'source') &&
      (filter === '' || d.label.toLowerCase().includes(filter.toLowerCase())),
  )

  const clickAdd = (kind: NodeKind) => {
    // Stagger placement so repeated clicks don't stack exactly.
    const n = nodes.length
    const id = addNode(kind, 120 + (n % 5) * 60, 80 + n * 40)
    selectNode(id)
  }

  return (
    <aside className="palette">
      <input
        className="palette-search"
        placeholder="Search components…"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      {categories.map((cat) => {
        const inCat = defs.filter((d) => d.category === cat)
        if (inCat.length === 0) return null
        return (
          <div key={cat} className="palette-group">
            <div className="palette-group-title">{cat}</div>
            {inCat.map((d) => (
              <button
                key={d.kind}
                className="palette-item"
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData('application/sysdes-kind', d.kind)
                  e.dataTransfer.effectAllowed = 'move'
                }}
                onClick={() => clickAdd(d.kind)}
                title={d.description}
              >
                <span className="palette-icon">{d.icon}</span>
                <span>{d.label}</span>
              </button>
            ))}
          </div>
        )
      })}
      <div className="palette-group">
        <div className="palette-group-title">Boundaries</div>
        {GROUP_KINDS.filter((k) => filter === '' || GROUP_PRESETS[k].label.toLowerCase().includes(filter.toLowerCase())).map(
          (k) => (
            <button key={k} className="palette-item" onClick={() => selectGroup(addGroup(k))} title={GROUP_HINTS[k]}>
              <span className="palette-icon">{GROUP_PRESETS[k].icon}</span>
              <span>{GROUP_PRESETS[k].label}</span>
            </button>
          ),
        )}
      </div>
      <div className="palette-hint">Drag onto the canvas, or click to add.</div>
    </aside>
  )
}
