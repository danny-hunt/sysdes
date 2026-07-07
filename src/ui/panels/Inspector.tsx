import { useMemo } from 'react'
import { DEFAULT_AUTOSCALE, kindDef, nodeCostMo, type FieldSpec } from '../../catalog'
import { baseRpsAt } from '../../engine/arrival'
import type { DesignEdge, NodeParams, ProblemSpec } from '../../engine/types'
import { GROUP_COLORS, GROUP_PRESETS, useDesignStore, type GroupKind } from '../../state/designStore'
import { useProblemStore } from '../../state/problemStore'
import { suggestSweepValues, useSweepStore } from '../../state/sweepStore'
import { useUiStore } from '../../state/uiStore'
import { getPath, setPath } from '../paramPath'
import { ArrivalPreview, TrafficEditor } from './TrafficEditor'

export function Inspector() {
  const selectedNodeId = useUiStore((s) => s.selectedNodeId)
  const selectedEdgeId = useUiStore((s) => s.selectedEdgeId)
  const selectedGroupId = useUiStore((s) => s.selectedGroupId)
  const selectionCount = useUiStore((s) => s.selectedNodeIds.length + s.selectedEdgeIds.length)
  const problem = useProblemStore((s) => s.current)

  if (selectionCount > 1) return <MultiInspector />
  if (selectedGroupId) return <GroupInspector groupId={selectedGroupId} />
  if (selectedNodeId) return <NodeInspector nodeId={selectedNodeId} />
  if (selectedEdgeId) return <EdgeInspector edgeId={selectedEdgeId} />
  return problem ? <ProblemBrief problem={problem} /> : <aside className="inspector" />
}

function GroupInspector({ groupId }: { groupId: string }) {
  const group = useDesignStore((s) => s.groups.find((g) => g.id === groupId))
  const updateGroup = useDesignStore((s) => s.updateGroup)
  const removeGroups = useDesignStore((s) => s.removeGroups)
  const clearSelection = useUiStore((s) => s.clearSelection)
  if (!group) return <aside className="inspector" />
  const preset = GROUP_PRESETS[group.kind]

  return (
    <aside className="inspector">
      <div className="inspector-head">
        <span className="inspector-icon">{preset.icon}</span>
        <input
          className="inspector-title"
          value={group.label}
          onChange={(e) => updateGroup(group.id, { label: e.target.value })}
        />
      </div>
      <label className="field">
        <span>Type</span>
        <select
          value={group.kind}
          onChange={(e) => {
            const kind = e.target.value as GroupKind
            updateGroup(group.id, {
              kind,
              ...(kind === 'region' && group.rttMs === undefined ? { rttMs: 60 } : {}),
            })
          }}
        >
          <option value="region">region</option>
          <option value="zone">zone</option>
          <option value="boundary">boundary</option>
          <option value="note">note</option>
        </select>
      </label>
      {group.kind === 'region' && (
        <label className="field">
          <span>
            RTT to other regions <em>ms</em>
          </span>
          <input
            type="number"
            value={group.rttMs ?? 60}
            min={1}
            max={1000}
            step={5}
            onChange={(e) => !Number.isNaN(e.target.valueAsNumber) && updateGroup(group.id, { rttMs: e.target.valueAsNumber })}
          />
        </label>
      )}
      {group.kind === 'note' && (
        <label className="field field-tall">
          <span>Text</span>
          <textarea
            rows={5}
            value={group.text ?? ''}
            onChange={(e) => updateGroup(group.id, { text: e.target.value })}
          />
        </label>
      )}
      <div className="field">
        <span>Color</span>
        <div className="color-swatches">
          {GROUP_COLORS.map((c) => (
            <button
              key={c}
              className={`color-swatch ${group.color === c ? 'active' : ''}`}
              style={{ background: c }}
              onClick={() => updateGroup(group.id, { color: c })}
            />
          ))}
        </div>
      </div>
      {(group.kind === 'region' || group.kind === 'zone') && (
        <div className="inspector-desc">
          Nodes whose center sits inside this box belong to it. Edges crossing region boxes pay the inter-region
          network RTT; scripted and injected chaos can target a whole {group.kind}.
        </div>
      )}
      <button
        className="danger"
        onClick={() => {
          removeGroups([group.id])
          clearSelection()
        }}
      >
        Delete {group.kind}
      </button>
    </aside>
  )
}

function MultiInspector() {
  const nodeIds = useUiStore((s) => s.selectedNodeIds)
  const edgeIds = useUiStore((s) => s.selectedEdgeIds)
  const clearSelection = useUiStore((s) => s.clearSelection)
  const selectNode = useUiStore((s) => s.selectNode)
  const nodes = useDesignStore((s) => s.nodes)
  const removeNodes = useDesignStore((s) => s.removeNodes)
  const removeEdges = useDesignStore((s) => s.removeEdges)

  return (
    <aside className="inspector">
      <div className="inspector-head">
        <span className="inspector-title-static">
          {nodeIds.length > 0 && `${nodeIds.length} node${nodeIds.length > 1 ? 's' : ''}`}
          {nodeIds.length > 0 && edgeIds.length > 0 && ', '}
          {edgeIds.length > 0 && `${edgeIds.length} edge${edgeIds.length > 1 ? 's' : ''}`} selected
        </span>
      </div>
      <div className="field-group">
        {nodeIds.map((id) => {
          const n = nodes.find((x) => x.id === id)
          if (!n) return null
          return (
            <button key={id} className="ghost multi-item" onClick={() => selectNode(id)}>
              {kindDef(n.kind).icon} {n.label}
            </button>
          )
        })}
      </div>
      <button
        className="danger"
        onClick={() => {
          removeEdges(edgeIds)
          removeNodes(nodeIds)
          clearSelection()
        }}
      >
        Delete selection
      </button>
    </aside>
  )
}

function NodeInspector({ nodeId }: { nodeId: string }) {
  const node = useDesignStore((s) => s.nodes.find((n) => n.id === nodeId))
  const setParams = useDesignStore((s) => s.setParams)
  const updateNode = useDesignStore((s) => s.updateNode)
  const removeNodes = useDesignStore((s) => s.removeNodes)
  const problem = useProblemStore((s) => s.current)
  const addAxis = useSweepStore((s) => s.addAxis)
  if (!node) return <aside className="inspector" />
  const def = kindDef(node.kind)

  const set = (key: string, value: unknown) => setParams(node.id, setPath(node.params, key, value))
  const sweepFor = (f: FieldSpec) =>
    f.type === 'number'
      ? () =>
          addAxis({
            nodeId: node.id,
            paramPath: f.key,
            values: suggestSweepValues(Number(getPath(node.params, f.key) ?? 0), f),
          })
      : undefined

  // Group fields: ungrouped first, then group sections gated on their toggle.
  const ungrouped = def.fields.filter((f) => !f.group && !f.togglesGroup)
  const toggles = def.fields.filter((f) => f.togglesGroup)
  const groups = [...new Set(def.fields.filter((f) => f.group).map((f) => f.group!))]

  return (
    <aside className="inspector">
      <div className="inspector-head">
        <span className="inspector-icon">{def.icon}</span>
        <input
          className="inspector-title"
          value={node.label}
          onChange={(e) => updateNode(node.id, { label: e.target.value })}
        />
      </div>
      <div className="inspector-desc">{def.description}</div>
      {node.kind === 'source' && problem && <TrafficEditor problem={problem} />}
      {node.kind === 'scheduler' && problem && (
        <label className="field">
          <span>Rides request class</span>
          <select
            value={(node.params as { classId?: string }).classId ?? ''}
            onChange={(e) => set('classId', e.target.value)}
          >
            <option value="">{problem.requestClasses[0]?.id ?? ''} (first)</option>
            {problem.requestClasses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.id}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="field">
        <span>Role tag</span>
        <input
          value={node.role ?? ''}
          placeholder="e.g. orders"
          onChange={(e) => updateNode(node.id, { role: e.target.value || undefined })}
        />
      </label>
      {ungrouped.map((f) => (
        <Field key={f.key} spec={f} value={getPath(node.params, f.key)} onChange={(v) => set(f.key, v)} onSweep={sweepFor(f)} />
      ))}
      {toggles.map((f) => {
        const on = getPath(node.params, f.key) !== undefined
        const group = f.togglesGroup!
        return (
          <div key={f.key} className="field-group">
            <label className="field field-toggle">
              <span>{f.label}</span>
              <input
                type="checkbox"
                checked={on}
                onChange={(e) => set(f.key, e.target.checked ? { ...DEFAULT_AUTOSCALE } : undefined)}
              />
            </label>
            {on &&
              def.fields
                .filter((g) => g.group === group)
                .map((g) => (
                  <Field key={g.key} spec={g} value={getPath(node.params, g.key)} onChange={(v) => set(g.key, v)} onSweep={sweepFor(g)} />
                ))}
          </div>
        )
      })}
      {groups
        .filter((g) => !toggles.some((t) => t.togglesGroup === g))
        .map((g) => (
          <div key={g} className="field-group">
            <div className="field-group-title">{g}</div>
            {def.fields
              .filter((f) => f.group === g)
              .map((f) => (
                <Field key={f.key} spec={f} value={getPath(node.params, f.key)} onChange={(v) => set(f.key, v)} onSweep={sweepFor(f)} />
              ))}
          </div>
        ))}
      <div className="inspector-cost">≈ ${Math.round(nodeCostMo(node.kind, node.params as NodeParams)).toLocaleString()}/mo</div>
      <label className="field field-tall">
        <span>Why this choice? 📝</span>
        <textarea
          rows={3}
          placeholder="Rationale you'd say out loud in the interview…"
          value={node.rationale ?? ''}
          onChange={(e) => updateNode(node.id, { rationale: e.target.value || undefined })}
        />
      </label>
      <button className="danger" onClick={() => removeNodes([node.id])}>
        Delete node
      </button>
    </aside>
  )
}

function Field({
  spec,
  value,
  onChange,
  onSweep,
}: {
  spec: FieldSpec
  value: unknown
  onChange: (v: unknown) => void
  onSweep?: () => void
}) {
  if (spec.type === 'boolean') {
    return (
      <label className="field field-toggle">
        <span>{spec.label}</span>
        <input type="checkbox" checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} />
      </label>
    )
  }
  if (spec.type === 'select') {
    return (
      <label className="field">
        <span>{spec.label}</span>
        <select value={String(value ?? '')} onChange={(e) => onChange(e.target.value)}>
          {spec.options?.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      </label>
    )
  }
  return (
    <label className="field">
      <span>
        {spec.label}
        {spec.unit ? <em> {spec.unit}</em> : null}
        {onSweep && (
          <button
            type="button"
            className="sweep-btn"
            title="Add to parameter sweep"
            onClick={(e) => {
              e.preventDefault()
              onSweep()
            }}
          >
            ⇅
          </button>
        )}
      </span>
      <input
        type="number"
        value={Number(value ?? 0)}
        min={spec.min}
        max={spec.max}
        step={spec.step ?? 1}
        onChange={(e) => {
          const v = e.target.valueAsNumber
          if (!Number.isNaN(v)) onChange(v)
        }}
      />
    </label>
  )
}

function EdgeInspector({ edgeId }: { edgeId: string }) {
  const edge = useDesignStore((s) => s.edges.find((e) => e.id === edgeId))
  const nodes = useDesignStore((s) => s.nodes)
  const updateEdge = useDesignStore((s) => s.updateEdge)
  const removeEdges = useDesignStore((s) => s.removeEdges)
  const problem = useProblemStore((s) => s.current)
  if (!edge) return <aside className="inspector" />

  const from = nodes.find((n) => n.id === edge.from)
  const to = nodes.find((n) => n.id === edge.to)
  const patch = (p: Partial<DesignEdge>) => updateEdge(edge.id, p)

  return (
    <aside className="inspector">
      <div className="inspector-head">
        <span className="inspector-icon">→</span>
        <span className="inspector-title-static">
          {from?.label} → {to?.label}
        </span>
      </div>

      {problem && problem.requestClasses.length > 0 && (
        <div className="field-group">
          <div className="field-group-title">Request classes (none checked = all)</div>
          {problem.requestClasses.map((c) => (
            <label key={c.id} className="field field-toggle">
              <span>{c.id}</span>
              <input
                type="checkbox"
                checked={edge.classIds.includes(c.id)}
                onChange={(e) =>
                  patch({
                    classIds: e.target.checked
                      ? [...edge.classIds, c.id]
                      : edge.classIds.filter((id) => id !== c.id),
                  })
                }
              />
            </label>
          ))}
        </div>
      )}

      <label className="field">
        <span>Calls per request</span>
        <input
          type="number"
          value={edge.callsPerRequest}
          min={0}
          step={0.1}
          onChange={(e) => !Number.isNaN(e.target.valueAsNumber) && patch({ callsPerRequest: e.target.valueAsNumber })}
        />
      </label>
      <label className="field">
        <span>
          Traversal probability <em>conditional routing</em>
        </span>
        <input
          type="number"
          value={edge.probability ?? 1}
          min={0}
          max={1}
          step={0.05}
          onChange={(e) => {
            const v = e.target.valueAsNumber
            if (!Number.isNaN(v)) patch({ probability: v >= 1 ? undefined : Math.max(v, 0) })
          }}
        />
      </label>
      {(from?.kind === 'cache' || from?.kind === 'cdn') && (
        <div className="inspector-desc">
          Note: edges out of a {from.kind === 'cache' ? 'cache' : 'CDN'} already carry only the MISS traffic — hits
          are served locally and never reach downstream.
        </div>
      )}
      <label className="field">
        <span>Fan-out (vs sibling edges)</span>
        <select value={edge.fanout} onChange={(e) => patch({ fanout: e.target.value as 'sequential' | 'parallel' })}>
          <option value="sequential">sequential</option>
          <option value="parallel">parallel</option>
        </select>
      </label>
      <label className="field">
        <span>
          Timeout <em>ms (0 = none)</em>
        </span>
        <input
          type="number"
          value={edge.timeoutMs ?? 0}
          min={0}
          step={50}
          onChange={(e) => {
            const v = e.target.valueAsNumber
            if (!Number.isNaN(v)) patch({ timeoutMs: v > 0 ? v : undefined })
          }}
        />
      </label>

      <div className="field-group">
        <label className="field field-toggle">
          <span>Retry policy</span>
          <input
            type="checkbox"
            checked={edge.retry !== undefined}
            onChange={(e) => patch({ retry: e.target.checked ? { maxAttempts: 3, backoffMs: 200, multiplier: 2 } : undefined })}
          />
        </label>
        {edge.retry && (
          <>
            <label className="field">
              <span>Max attempts</span>
              <input
                type="number"
                value={edge.retry.maxAttempts}
                min={1}
                max={10}
                step={1}
                onChange={(e) => patch({ retry: { ...edge.retry!, maxAttempts: e.target.valueAsNumber || 1 } })}
              />
            </label>
            <label className="field">
              <span>
                Backoff <em>ms</em>
              </span>
              <input
                type="number"
                value={edge.retry.backoffMs}
                min={0}
                step={50}
                onChange={(e) => patch({ retry: { ...edge.retry!, backoffMs: e.target.valueAsNumber || 0 } })}
              />
            </label>
          </>
        )}
      </div>

      <div className="field-group">
        <label className="field field-toggle">
          <span>Circuit breaker</span>
          <input
            type="checkbox"
            checked={edge.breaker !== undefined}
            onChange={(e) =>
              patch({ breaker: e.target.checked ? { errorThreshold: 0.3, openDurationS: 10, probeRate: 0.1 } : undefined })
            }
          />
        </label>
        {edge.breaker && (
          <>
            <label className="field">
              <span>Error threshold</span>
              <input
                type="number"
                value={edge.breaker.errorThreshold}
                min={0.01}
                max={1}
                step={0.05}
                onChange={(e) => patch({ breaker: { ...edge.breaker!, errorThreshold: e.target.valueAsNumber || 0.3 } })}
              />
            </label>
            <label className="field">
              <span>
                Open duration <em>s</em>
              </span>
              <input
                type="number"
                value={edge.breaker.openDurationS}
                min={1}
                step={1}
                onChange={(e) => patch({ breaker: { ...edge.breaker!, openDurationS: e.target.valueAsNumber || 10 } })}
              />
            </label>
            <label className="field">
              <span>Half-open probe rate</span>
              <input
                type="number"
                value={edge.breaker.probeRate}
                min={0.01}
                max={1}
                step={0.05}
                onChange={(e) => patch({ breaker: { ...edge.breaker!, probeRate: e.target.valueAsNumber || 0.1 } })}
              />
            </label>
          </>
        )}
      </div>

      <button className="danger" onClick={() => removeEdges([edge.id])}>
        Delete edge
      </button>
    </aside>
  )
}

function ProblemBrief({ problem }: { problem: ProblemSpec }) {
  const nodes = useDesignStore((s) => s.nodes)
  const totalCost = useMemo(
    () => nodes.reduce((sum, n) => sum + nodeCostMo(n.kind, n.params as NodeParams), 0),
    [nodes],
  )
  const overBudget = problem.budgetUsdMo !== undefined && totalCost > problem.budgetUsdMo

  return (
    <aside className="inspector">
      <div className="inspector-head">
        <span className="inspector-title-static">{problem.title}</span>
      </div>
      <p className="brief-narrative">{problem.narrative}</p>

      <div className="field-group">
        <div className="field-group-title">Traffic</div>
        {problem.requestClasses.map((c) => {
          let peak = 0
          for (const pt of c.arrival.points) peak = Math.max(peak, pt.rps)
          for (const ev of problem.events ?? []) {
            if (ev.type === 'trafficMultiplier' && (!ev.classId || ev.classId === c.id)) {
              const base = Math.max(baseRpsAt(c.arrival, ev.atS), baseRpsAt(c.arrival, ev.atS + ev.durationS / 2))
              peak = Math.max(peak, base * ev.factor)
            }
          }
          return (
            <div key={c.id} className="brief-class">
              <b>{c.id}</b> <span className="muted">({c.kind}{c.asyncAfterEnqueue ? ', async' : ''})</span> — peak ~
              {peak >= 1000 ? `${Math.round(peak / 1000)}k` : Math.round(peak)} rps · {c.payloadKB} KB
              <ArrivalPreview pattern={c.arrival} durationS={problem.durationS} height={32} />
            </div>
          )
        })}
        {problem.initialDataGB !== undefined && (
          <div className="brief-class muted">
            Initial dataset: {problem.initialDataGB >= 1000 ? `${(problem.initialDataGB / 1000).toFixed(1)} TB` : `${problem.initialDataGB} GB`} in every store — writes grow it
          </div>
        )}
      </div>

      <div className="field-group">
        <div className="field-group-title">SLOs</div>
        {problem.slos.map((s, i) => (
          <div key={i} className="brief-slo">
            {s.kind === 'latency' && `p${s.pct} ${s.classId} < ${s.maxMs} ms`}
            {s.kind === 'availability' && `${s.classId ?? 'all'} availability ≥ ${s.minPct}%`}
            {s.kind === 'queueLag' && `queue "${s.role}" lag ≤ ${s.maxS}s`}
            {s.kind === 'cost' && `cost ≤ $${s.maxUsdMo.toLocaleString()}/mo`}
            {s.kind === 'staleness' && `${s.classId ?? 'read'} staleness ≤ ${s.maxS}s${s.role ? ` ("${s.role}")` : ''}`}
            {s.kind === 'durability' && `durability ≥ ${s.minCopies} ${s.minCopies === 1 ? 'copy' : 'copies'} of ${s.classId ?? 'written'} data`}
            {s.kind === 'correctness' && `duplicate side effects ≤ ${s.maxDuplicatePct}%${s.role ? ` ("${s.role}")` : ''}`}
          </div>
        ))}
      </div>

      {problem.events && problem.events.length > 0 && (
        <div className="field-group">
          <div className="field-group-title">Scheduled chaos</div>
          {problem.events.map((e, i) => (
            <div key={i} className="brief-slo muted">
              t={e.atS}s: {e.type}
              {'durationS' in e ? ` for ${e.durationS}s` : ''}
            </div>
          ))}
        </div>
      )}

      <div className={`brief-budget ${overBudget ? 'over' : ''}`}>
        Design cost ≈ ${Math.round(totalCost).toLocaleString()}/mo
        {problem.budgetUsdMo !== undefined && ` of $${problem.budgetUsdMo.toLocaleString()} budget`}
      </div>

      {problem.hints && problem.hints.length > 0 && (
        <details className="brief-hints">
          <summary>Hints</summary>
          <ul>
            {problem.hints.map((h, i) => (
              <li key={i}>{h}</li>
            ))}
          </ul>
        </details>
      )}
    </aside>
  )
}
