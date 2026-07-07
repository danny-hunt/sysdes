/**
 * Core shared types for the simulation engine. Pure data — no DOM, no React.
 * The UI's catalog layer validates user input with zod and produces these.
 */

// ---------------------------------------------------------------------------
// Request classes & traffic
// ---------------------------------------------------------------------------

export type RequestKind = 'read' | 'write' | 'stream'

/** Piecewise-linear RPS curve; values clamp at the ends. */
export interface ArrivalPattern {
  points: { tS: number; rps: number }[]
  /** Per-tick gaussian jitter as a fraction of the current rate (e.g. 0.05). */
  jitterPct?: number
  /**
   * Daily-cycle modulation on top of the piecewise base:
   * rate x= max(1 + amplitude x sin(2pi (t + phaseS) / periodS), 0).
   * Problems often compress a "day" into the run (periodS = durationS).
   */
  diurnal?: { amplitude: number; periodS?: number; phaseS?: number }
}

export interface RequestClass {
  id: string
  kind: RequestKind
  payloadKB: number
  arrival: ArrivalPattern
  /**
   * If true, client-visible latency stops at the first queue ack on the path
   * (the rest of the pipeline is measured as queue lag instead).
   */
  asyncAfterEnqueue?: boolean
  /**
   * KB durably stored per request of this class (dataset growth). Defaults to
   * payloadKB for write-kind classes; reads store nothing unless set.
   */
  writesStoreKB?: number
}

// ---------------------------------------------------------------------------
// Policies
// ---------------------------------------------------------------------------

export interface RetryPolicy {
  /** Total attempts including the first (2 = one retry). */
  maxAttempts: number
  backoffMs: number
  /** Exponential backoff multiplier per attempt (default 2). */
  multiplier?: number
}

export interface BreakerPolicy {
  /** Error fraction (0..1) over the rolling window that opens the breaker. */
  errorThreshold: number
  openDurationS: number
  /** Fraction of traffic let through while half-open (0..1). */
  probeRate: number
}

export interface AutoscalePolicy {
  /** Target utilization (0..1) the scaler steers toward. */
  targetUtil: number
  min: number
  max: number
  scaleUpDelayS: number
  scaleDownDelayS: number
}

// ---------------------------------------------------------------------------
// Node kinds & parameters
// ---------------------------------------------------------------------------

export type NodeKind =
  | 'source'
  | 'cdn'
  | 'lb'
  | 'gateway'
  | 'service'
  | 'cache'
  | 'queue'
  | 'sql'
  | 'nosql'
  | 'objectstore'
  | 'search'
  | 'wsgateway'
  | 'pubsub'
  | 'thirdparty'
  | 'auth'
  | 'scheduler'
  | 'streamproc'

/** Shared by every kind that has provisioned instances and a monthly price. */
export interface CapacityParams {
  instances: number
  concurrencyPerInstance: number
  serviceTimeMs: number
  /** Max queued requests before arrivals are dropped. */
  queueLimit: number
  costPerInstanceMo: number
  autoscale?: AutoscalePolicy
}

export interface SourceParams {
  /** Which request classes this source emits. Empty = all problem classes. */
  classIds: string[]
  /**
   * Relative weight when multiple sources emit the same class (e.g. one source
   * per region). Each source gets share/totalShare of the class's arrival rate.
   */
  trafficShare?: number
}

export interface CdnParams {
  hitRatio: number
  edgeLatencyMs: number
  egressUsdPerGB: number
  costBaseMo: number
}

export interface LbParams {
  maxRps: number
  latencyMs: number
  healthCheckIntervalS: number
  instances: number
  costPerInstanceMo: number
}

export interface GatewayParams extends CapacityParams {
  rateLimitRps: number
  /** Token-bucket burst size in requests. */
  burst: number
  shedStrategy: 'reject' | 'queue'
}

export interface ServiceParams extends CapacityParams {}

export interface CacheParams extends CapacityParams {
  /** Steady-state hit ratio once warm (0..1). In derived mode: the ceiling. */
  hitRatio: number
  /** Seconds to recover hit ratio after a flush / cold start. */
  warmupS: number
  /** Coalesce concurrent misses for hot keys (suppresses thundering herd). */
  requestCoalescing: boolean
  /** 0..1: how concentrated misses are on hot keys (herd severity). */
  hotKeySkew: number
  /**
   * 'fixed' (default) uses hitRatio as-is; 'derived' computes the hit ratio
   * from cache memory vs the hot working set of the store it fronts — sizing
   * the cache becomes a quantitative decision, and growth erodes it live.
   */
  hitRatioMode?: 'fixed' | 'derived'
  /** Memory per instance (GB); total capacity = memoryGB x instances. */
  memoryGB?: number
  /** Fallback hot working set (GB) when no stateful store sits downstream. */
  workingSetGB?: number
  /**
   * Key placement across instances (default 'consistent'). On instance loss,
   * consistent hashing rewarms only the lost share of the keyspace; modulo
   * hashing remaps nearly every key — one lost node cold-starts the cache.
   */
  hashing?: 'consistent' | 'modulo'
}

export interface QueueParams {
  maxDepth: number
  ackLatencyMs: number
  consumers: number
  consumerServiceTimeMs: number
  consumerConcurrency: number
  redelivery: RetryPolicy
  dlq: boolean
  /** On overflow: producers block (added latency) or messages drop. */
  backpressure: 'block' | 'drop'
  /** Replicated to disk (default true). In-memory queues hold a single copy. */
  persistent?: boolean
  /**
   * 'keys' = consumers dedup via an idempotency-key store: duplicate side
   * effects are suppressed at the cost of a dedup check on every message
   * (lower consumer capacity) and a dedup store bill. Default 'none'.
   */
  idempotency?: 'none' | 'keys'
  /** Per-message idempotency-key lookup time when idempotency is 'keys'. */
  dedupCheckMs?: number
  costPerConsumerMo: number
  costBaseMo: number
  autoscale?: AutoscalePolicy
}

export interface SqlParams {
  replicas: number
  /** Fraction of read traffic routed to replicas (0..1). */
  readsFromReplicas: number
  /**
   * Read routing: 'replicas' = readsFromReplicas fraction on replicas
   * (default), 'primary' = all reads on the primary (zero staleness, but the
   * primary carries the read load), 'nearest' = all reads on replicas while
   * any are alive, falling back to the primary.
   */
  readFrom?: 'replicas' | 'primary' | 'nearest'
  connectionPool: number
  serviceTimeMs: number
  queueLimit: number
  failoverS: number
  costPerNodeMo: number
  /**
   * Memory per node (GB); 0/unset = memory pressure not modeled. Every node
   * (primary and each replica) holds a full copy, so the hot working set must
   * fit in ONE node's memory — reads slow down once it no longer does.
   */
  memoryGB?: number
  /** Fraction of the dataset that is hot (working set), default 0.2. */
  hotDataFraction?: number
  /**
   * Horizontal shards (default 1 = today's single primary + replicas). Each
   * shard is an independent primary(+replicas), so shards multiply capacity —
   * but only as evenly as the shard key spreads traffic (see shardKeySkew).
   * Data partitions across shards, so sharding also relieves memory pressure.
   */
  shards?: number
  /**
   * Shard-key quality, 0..1 (default 0.2): 0 = uniform key (e.g. user_id
   * hash), 1 = pathological (e.g. created_date). The hot shard receives
   * 1/shards + skew x (1 - 1/shards) of traffic; utilization, latency tail,
   * replication lag and failover are modeled on that worst shard.
   */
  shardKeySkew?: number
}

export interface NosqlParams {
  shards: number
  replicationFactor: number
  perShardRps: number
  serviceTimeMs: number
  queueLimit: number
  /** Fraction of traffic hitting the hottest shard (>= 1/shards). */
  hotShardFraction: number
  quorumLatencyMultiplier: number
  costPerShardMo: number
  /** Replicas that must ack a write (1..replicationFactor, default 1). */
  writeQuorum?: number
  /** Replicas consulted per read (1..replicationFactor, default 1). */
  readQuorum?: number
  /**
   * Read staleness when quorums are eventual (R+W <= RF), seconds (default 1).
   * R+W > RF reads are strongly consistent: staleness 0.
   */
  inconsistencyWindowS?: number
  /**
   * Memory per shard (GB); 0/unset = memory pressure not modeled. Shards
   * partition the data, so total memory = memoryGB x shards.
   */
  memoryGB?: number
  /** Fraction of the dataset that is hot (working set), default 0.2. */
  hotDataFraction?: number
}

export interface ObjectStoreParams {
  baseLatencyMs: number
  throughputMBps: number
  usdPerGBMo: number
  usdPerMillionReq: number
  egressUsdPerGB: number
  storedGB: number
}

export interface SearchParams extends CapacityParams {
  latencyVarianceMultiplier: number
  indexingLagS: number
}

export interface WsGatewayParams {
  instances: number
  maxConnsPerInstance: number
  msgsPerSecPerConn: number
  serviceTimeMs: number
  reconnectWindowS: number
  /** Average client session length; sets the natural disconnect rate. */
  avgSessionS: number
  costPerInstanceMo: number
}

export interface PubsubParams {
  partitions: number
  /** Consumers in EACH subscription's group (every out-edge is a subscription). */
  consumersPerSub: number
  consumerServiceTimeMs: number
  ackLatencyMs: number
  /** Display threshold for subscription lag (no effect on dynamics). */
  maxLagS: number
  /** Retained log size, billed as storage. */
  retentionGB: number
  /** Replicated to disk (default true). In-memory topics hold a single copy. */
  persistent?: boolean
  /** See QueueParams.idempotency — applies to every subscription's consumers. */
  idempotency?: 'none' | 'keys'
  /** Per-message idempotency-key lookup time when idempotency is 'keys'. */
  dedupCheckMs?: number
  costPerConsumerMo: number
  costBaseMo: number
  autoscale?: AutoscalePolicy
}

export interface ThirdPartyParams {
  baseLatencyMs: number
  /** Latency spread (standard deviation, ms). */
  jitterMs: number
  /** Steady error rate, percent of requests (0..100). */
  errorPct: number
  /** Requests over this rate are rejected (429). 0 = unlimited. */
  rateLimitRps: number
  usdPerMillionReq: number
}

export interface AuthParams extends CapacityParams {
  /** Fraction of verifications served from the token cache at ~0.3 ms (0..1). */
  tokenCacheHit: number
}

export interface SchedulerParams {
  /** Request class the batch traffic rides on ('' = the problem's first class). */
  classId: string
  /** Period between bursts (seconds). */
  everyS: number
  burstRps: number
  burstDurationS: number
}

export interface StreamProcParams {
  workers: number
  perEventMs: number
  /** Micro-batch window: adds windowS/2 mean latency to every event. */
  windowS: number
  /** Local operator state (RocksDB-style), billed as storage. */
  stateGB: number
  queueLimit: number
  costPerWorkerMo: number
  autoscale?: AutoscalePolicy
}

export interface KindParamsMap {
  source: SourceParams
  cdn: CdnParams
  lb: LbParams
  gateway: GatewayParams
  service: ServiceParams
  cache: CacheParams
  queue: QueueParams
  sql: SqlParams
  nosql: NosqlParams
  objectstore: ObjectStoreParams
  search: SearchParams
  wsgateway: WsGatewayParams
  pubsub: PubsubParams
  thirdparty: ThirdPartyParams
  auth: AuthParams
  scheduler: SchedulerParams
  streamproc: StreamProcParams
}

export type NodeParams = KindParamsMap[NodeKind]

// ---------------------------------------------------------------------------
// Design graph
// ---------------------------------------------------------------------------

export interface DesignNode<K extends NodeKind = NodeKind> {
  id: string
  kind: K
  label: string
  /** Optional role tag scripted events can target ("primary-db"). */
  role?: string
  /** Region membership (stamped from the editor's bounding boxes). */
  region?: string
  /** Availability-zone membership (stamped from the editor's bounding boxes). */
  zone?: string
  params: KindParamsMap[K]
}

export interface DesignEdge {
  id: string
  from: string
  to: string
  /** Request classes flowing on this edge. Empty = all classes reaching `from`. */
  classIds: string[]
  /** Downstream calls made per request admitted at `from` (can be fractional). */
  callsPerRequest: number
  /**
   * Fraction of requests that traverse this edge at all (0..1, default 1) —
   * conditional routing ("only 20% of requests need the search index").
   * Latency composes as a mixture: the (1-p) share never pays this path.
   */
  probability?: number
  /** How sibling out-edges of `from` compose for latency. */
  fanout: 'sequential' | 'parallel'
  timeoutMs?: number
  retry?: RetryPolicy
  breaker?: BreakerPolicy
}

/** A geographic region the design is deployed in. */
export interface RegionSpec {
  id: string
  label: string
  /** Round-trip time between this region and any other region (ms). */
  rttMs: number
}

export interface DesignGraph {
  nodes: DesignNode[]
  edges: DesignEdge[]
  /**
   * Regions referenced by nodes' `region` tags. Edges whose endpoints live in
   * different regions pay the inter-region network latency.
   */
  regions?: RegionSpec[]
}

// ---------------------------------------------------------------------------
// Scripted events / chaos
// ---------------------------------------------------------------------------

export interface NodeTarget {
  nodeId?: string
  kind?: NodeKind
  role?: string
  /** Restrict the match to nodes in this region (combines with kind/role). */
  region?: string
}

/**
 * Matches design edges for edge-targeted events. All provided constraints must
 * hold (directional: from -> to). An empty target matches nothing.
 */
export interface EdgeTarget {
  fromNodeId?: string
  toNodeId?: string
  fromRegion?: string
  toRegion?: string
}

export type SimEvent =
  | { atS: number; type: 'killNode'; target: NodeTarget; durationS: number }
  | { atS: number; type: 'killInstances'; target: NodeTarget; fraction: number; durationS: number }
  | { atS: number; type: 'latencyMultiplier'; target: NodeTarget; factor: number; durationS: number }
  | { atS: number; type: 'trafficMultiplier'; classId?: string; factor: number; durationS: number }
  | { atS: number; type: 'cacheFlush'; target: NodeTarget }
  | { atS: number; type: 'killRegion'; region: string; durationS: number }
  /**
   * A fraction of messages entering matching queue/pubsub nodes fail every
   * consumption attempt, burning consumer capacity for each redelivery before
   * landing in the DLQ.
   */
  | { atS: number; type: 'poisonMessages'; target: NodeTarget; fraction: number; durationS: number }
  /** Matching edges fail 100% of their traffic for the window. */
  | { atS: number; type: 'networkPartition'; edgeTarget: EdgeTarget; durationS: number }
  /**
   * Matching nodes silently fail a fraction of served traffic — latency and
   * backlog stay healthy-looking, only errors rise (the classic breaker case).
   */
  | { atS: number; type: 'grayFailure'; target: NodeTarget; errorFraction: number; durationS: number }
  /** Kills all non-source nodes in an availability zone (correlated failure). */
  | { atS: number; type: 'killZone'; zone: string; durationS: number }
  /**
   * Service time ramps linearly 1 -> maxFactor over rampS, holds until
   * durationS elapses, then clears instantly (disk filling, memory leak).
   */
  | { atS: number; type: 'gradualDegradation'; target: NodeTarget; rampS: number; maxFactor: number; durationS: number }

// ---------------------------------------------------------------------------
// SLOs & problems
// ---------------------------------------------------------------------------

export type Slo =
  | { kind: 'latency'; classId: string; pct: 50 | 90 | 99 | 99.9; maxMs: number; window: 'overall' | 'rolling60s' }
  | { kind: 'availability'; classId?: string; minPct: number; window?: 'overall' | 'rolling60s' }
  | { kind: 'queueLag'; role: string; maxS: number }
  | { kind: 'cost'; maxUsdMo: number }
  /** Max read staleness (replica lag / eventual-consistency window) in seconds. */
  | { kind: 'staleness'; classId?: string; role?: string; maxS: number }
  /** Structural: every stateful node on the write path holds >= minCopies copies. */
  | { kind: 'durability'; minCopies: number; classId?: string }
  /**
   * Duplicate side effects (redeliveries of work that had already completed)
   * as a percentage of messages a queue/pubsub node handled, over the run.
   */
  | { kind: 'correctness'; role?: string; maxDuplicatePct: number }

export interface ProblemSpec {
  id: string
  title: string
  narrative: string
  difficulty: 1 | 2 | 3 | 4 | 5
  durationS: number
  seed?: number
  budgetUsdMo?: number
  requestClasses: RequestClass[]
  slos: Slo[]
  /**
   * Dataset already in the stores at t=0 (GB). Naively, every sql/nosql store
   * starts holding the full corpus; writes grow it from there.
   */
  initialDataGB?: number
  events?: SimEvent[]
  /** Restrict the palette to these kinds (undefined = all). */
  palette?: NodeKind[]
  hints?: string[]
}

// ---------------------------------------------------------------------------
// Simulation constants
// ---------------------------------------------------------------------------

/** Fixed simulation time step. */
export const DT_S = 0.1

export const SECONDS_PER_MONTH = 30 * 24 * 3600

/** Provisioned memory price, shared by the catalog and the engine cost models. */
export const USD_PER_GB_MEMORY_MO = 10
