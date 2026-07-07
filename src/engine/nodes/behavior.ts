import type { Dist } from '../dist'
import type { Rng } from '../rng'
import type { DesignEdge, DesignNode, RequestClass } from '../types'

/** Mutable per-node simulation state, owned by the engine. */
export interface NodeRuntime {
  node: DesignNode
  /** Current instance count (autoscaling-adjusted). */
  instances: number
  /** 1 = fully alive; 0 = killed. Set from events each tick. */
  aliveFraction: number
  /** Latency-injection multiplier from events (1 = none). */
  latencyMult: number
  /**
   * Fraction of incoming messages that are poisoned (fail every consumption
   * attempt). Set from poisonMessages events each tick; queue/pubsub only.
   */
  poisonFrac: number
  /**
   * Fraction of served traffic silently failed by an active grayFailure event
   * (errors without any latency change). Applied by the engine after process().
   */
  grayErrFrac: number
  /** Standing fluid backlog in requests (capacity nodes). */
  backlog: number
  /** Behavior-specific scalar state (cache warmth, queue depth, conns...). */
  state: Record<string, number>

  // --- per-tick scratch, reset by the engine before process() ---
  /** classId -> incoming RPS this tick. */
  inRates: Map<string, number>
  /** classId -> RPS successfully processed (feeds downstream + availability). */
  served: Map<string, number>
  /** classId -> RPS terminally failed here (drops, rejections). */
  dropped: Map<string, number>
  /** Aggregate local sojourn distribution this tick (seconds). */
  localDist: Dist
  /** Optional per-class local sojourn override (e.g. cache hit vs write). */
  localDistByClass: Map<string, Dist> | null
  util: number
  costRateUsdPerS: number
}

export interface BehaviorCtx {
  dtS: number
  tS: number
  rng: Rng
  rt: NodeRuntime
  classes: Map<string, RequestClass>
  /** Out-edges of this node carrying classId (or all out-edges). */
  outEdges: (classId?: string) => DesignEdge[]
  /** Push demand onto an edge; the engine routes it to the downstream node. */
  emit: (edge: DesignEdge, classId: string, rps: number) => void
  /** Traffic multiplier from active events for a class (sources only). */
  trafficMult: (classId: string) => number
  /** Peer node's alive fraction (LB health checks look at downstreams). */
  peerAlive: (nodeId: string) => number
  /** Peer node's dropped/in fraction from the PREVIOUS tick (0 if unknown). */
  peerDropFracPrev: (nodeId: string) => number
  /**
   * Read a scalar from a peer node's persistent state (previous tick's value
   * for downstream peers — they process later in topo order). 0 if unset.
   */
  peerState: (nodeId: string, key: string) => number
}

export interface ComposeChild {
  edge: DesignEdge
  /** Client-visible subtree distribution of the downstream node for the class. */
  dist: Dist
}

export interface NodeBehavior {
  /** One-time setup of behavior-specific state. */
  init?: (rt: NodeRuntime) => void
  /**
   * Extra metric series this kind records (beyond the standard node set).
   * The behavior writes them via rt.state[`metric:<name>`] each tick.
   */
  extraSeries?: string[]
  /** Consume rt.inRates, update state, set served/dropped/localDist, emit downstream. */
  process: (ctx: BehaviorCtx) => void
  /**
   * Fold this node's local sojourn with its children's subtree distributions
   * into the client-visible latency for classId.
   */
  compose: (rt: NodeRuntime, classId: string, local: Dist, children: ComposeChild[]) => Dist
}

/** Sum of all incoming class rates. */
export function totalInRate(rt: NodeRuntime): number {
  let t = 0
  for (const v of rt.inRates.values()) t += v
  return t
}
