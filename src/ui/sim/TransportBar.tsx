import { useDesignStore } from '../../state/designStore'
import { useProblemStore } from '../../state/problemStore'
import { simData, useSimStore } from '../../state/simStore'
import { useUiStore } from '../../state/uiStore'
import { injectChaos, setSimRunning, setSimSpeed } from './simClient'

const SPEEDS = [1, 10, 100, 1000]

const EVENT_EMOJI: Record<string, string> = {
  trafficMultiplier: '⚡',
  cacheFlush: '🧹',
  poisonMessages: '🧪',
  networkPartition: '🔌',
  grayFailure: '🌫',
  killZone: '🏢',
  gradualDegradation: '📉',
}

export function TransportBar() {
  const running = useSimStore((s) => s.running)
  const speed = useSimStore((s) => s.speed)
  const simTimeS = useSimStore((s) => s.simTimeS)
  const durationS = useSimStore((s) => s.durationS)
  const viewTimeS = useSimStore((s) => s.viewTimeS)
  const setViewTime = useSimStore((s) => s.setViewTime)
  const scorecard = useSimStore((s) => s.scorecard)
  const setScorecardOpen = useSimStore((s) => s.setScorecardOpen)
  const seed = useSimStore((s) => s.seed)
  const problem = useProblemStore((s) => s.current)
  const selectedNodeId = useUiStore((s) => s.selectedNodeId)
  const selectedEdgeId = useUiStore((s) => s.selectedEdgeId)
  const edges = useDesignStore((s) => s.edges)
  const groups = useDesignStore((s) => s.groups)
  const regions = groups.filter((g) => g.kind === 'region')
  const zones = groups.filter((g) => g.kind === 'zone')
  const regionPairs = regions.flatMap((a, i) => regions.slice(i + 1).map((b) => [a, b] as const))

  const t = viewTimeS ?? simTimeS
  const scrubbing = viewTimeS !== null
  const finished = simTimeS >= durationS - simData.dtS

  const chaos = (type: string) => {
    const at = simTimeS
    if (type.startsWith('kill-region:')) {
      return injectChaos({ atS: at, type: 'killRegion', region: type.slice('kill-region:'.length), durationS: 60 })
    }
    if (type.startsWith('kill-zone:')) {
      return injectChaos({ atS: at, type: 'killZone', zone: type.slice('kill-zone:'.length), durationS: 60 })
    }
    if (type.startsWith('partition:')) {
      // Region pair: sever both directions for a full partition.
      const [a, b] = type.slice('partition:'.length).split(':')
      injectChaos({ atS: at, type: 'networkPartition', edgeTarget: { fromRegion: a, toRegion: b }, durationS: 60 })
      injectChaos({ atS: at, type: 'networkPartition', edgeTarget: { fromRegion: b, toRegion: a }, durationS: 60 })
      return
    }
    if (type === 'partition-edge') {
      const e = edges.find((x) => x.id === selectedEdgeId)
      if (!e) return alert('Select an edge on the canvas first.')
      return injectChaos({ atS: at, type: 'networkPartition', edgeTarget: { fromNodeId: e.from, toNodeId: e.to }, durationS: 60 })
    }
    if (!selectedNodeId && type !== 'spike') return alert('Select a node on the canvas first.')
    if (type === 'kill') injectChaos({ atS: at, type: 'killNode', target: { nodeId: selectedNodeId! }, durationS: 30 })
    if (type === 'degrade')
      injectChaos({ atS: at, type: 'latencyMultiplier', target: { nodeId: selectedNodeId! }, factor: 5, durationS: 30 })
    if (type === 'flush') injectChaos({ atS: at, type: 'cacheFlush', target: { nodeId: selectedNodeId! } })
    if (type === 'poison')
      injectChaos({ atS: at, type: 'poisonMessages', target: { nodeId: selectedNodeId! }, fraction: 0.1, durationS: 60 })
    if (type === 'gray')
      injectChaos({ atS: at, type: 'grayFailure', target: { nodeId: selectedNodeId! }, errorFraction: 0.15, durationS: 60 })
    if (type === 'leak')
      injectChaos({ atS: at, type: 'gradualDegradation', target: { nodeId: selectedNodeId! }, rampS: 300, maxFactor: 4, durationS: 360 })
    if (type === 'spike') injectChaos({ atS: at, type: 'trafficMultiplier', factor: 1.5, durationS: 60 })
  }

  return (
    <div className="transport">
      <button className="transport-play" onClick={() => setSimRunning(!running)} disabled={finished}>
        {running ? '⏸' : '▶'}
      </button>
      <div className="transport-speeds">
        {SPEEDS.map((x) => (
          <button key={x} className={speed === x ? 'active' : ''} onClick={() => setSimSpeed(x)}>
            {x}×
          </button>
        ))}
      </div>
      <div className="transport-scrub">
        <input
          type="range"
          min={0}
          max={durationS}
          step={simData.dtS}
          value={t}
          onChange={(e) => {
            const v = e.target.valueAsNumber
            setViewTime(v >= simTimeS - simData.dtS ? null : v)
          }}
        />
        <div className="transport-markers">
          {(problem?.events ?? []).map((ev, i) => (
            <span
              key={i}
              className="transport-marker"
              style={{ left: `${(ev.atS / Math.max(durationS, 1)) * 100}%` }}
              title={`t=${ev.atS}s: ${ev.type}`}
            >
              {EVENT_EMOJI[ev.type] ?? '💀'}
            </span>
          ))}
        </div>
      </div>
      <span className="transport-clock">
        t={Math.floor(t)}s{scrubbing && <button className="ghost tiny" onClick={() => setViewTime(null)}>live</button>}
      </span>
      <span className="transport-seed" title="Seed of this run — same seed replays identically; 🎲 next to Run re-rolls">
        seed {seed}
      </span>
      <select
        className="transport-chaos"
        value=""
        onChange={(e) => {
          if (e.target.value) chaos(e.target.value)
          e.target.value = ''
        }}
      >
        <option value="">Inject chaos…</option>
        <option value="kill">💀 Kill selected node (30s)</option>
        <option value="degrade">🐌 5× latency on selected (30s)</option>
        <option value="flush">🧹 Flush selected cache</option>
        <option value="poison">🧪 Poison 10% of messages on selected (60s)</option>
        <option value="gray">🌫 Gray failure 15% on selected (60s)</option>
        <option value="leak">📉 Slow leak on selected (×4 over 5min)</option>
        <option value="spike">⚡ +50% traffic (60s)</option>
        {selectedEdgeId && <option value="partition-edge">🔌 Partition selected edge (60s)</option>}
        {regions.map((r) => (
          <option key={r.id} value={`kill-region:${r.label}`}>
            🌐💀 Kill region “{r.label}” (60s)
          </option>
        ))}
        {zones.map((zn) => (
          <option key={zn.id} value={`kill-zone:${zn.label}`}>
            🏢 Kill zone “{zn.label}” (60s)
          </option>
        ))}
        {regionPairs.map(([a, b]) => (
          <option key={`${a.id}:${b.id}`} value={`partition:${a.label}:${b.label}`}>
            🔌 Partition “{a.label}” ↔ “{b.label}” (60s)
          </option>
        ))}
      </select>
      {scorecard && (
        <button className="ghost" onClick={() => setScorecardOpen(true)}>
          Scorecard {scorecard.pass ? '✅' : '❌'}
        </button>
      )}
    </div>
  )
}
