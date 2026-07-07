import { USD_PER_GB_MEMORY_MO, type KindParamsMap, type NodeKind, type NodeParams } from '../engine/types'

/**
 * UI-facing component catalog. Each entry is pure data: palette metadata,
 * default params, form field specs (the inspector renders these), and a
 * static monthly cost model for the budget readout.
 */

export type FieldType = 'number' | 'boolean' | 'select'

export interface FieldSpec {
  /** Dot-path into params (e.g. "autoscale.targetUtil"). */
  key: string
  label: string
  type: FieldType
  unit?: string
  min?: number
  max?: number
  step?: number
  options?: string[]
  /** Fields in the same group render under a subheading. */
  group?: string
  /** Group is present only when this toggle field is on (e.g. autoscale). */
  togglesGroup?: string
}

export type Category = 'Traffic' | 'Edge' | 'Compute' | 'Data' | 'Async' | 'External'

export interface CostTerm {
  label: string
  usdMo: number
}

export interface KindDef<K extends NodeKind = NodeKind> {
  kind: K
  label: string
  category: Category
  icon: string
  description: string
  defaults: KindParamsMap[K]
  fields: FieldSpec[]
  costMo: (params: KindParamsMap[K]) => number
  /** Itemized terms summing to costMo (provisioned costs only — traffic costs bill in-sim). */
  costBreakdown?: (params: KindParamsMap[K]) => CostTerm[]
}

const capacityFields: FieldSpec[] = [
  { key: 'instances', label: 'Instances', type: 'number', min: 1, max: 500, step: 1 },
  { key: 'concurrencyPerInstance', label: 'Concurrency / instance', type: 'number', min: 1, max: 1000, step: 1 },
  { key: 'serviceTimeMs', label: 'Service time', type: 'number', unit: 'ms', min: 0.1, max: 5000, step: 0.5 },
  { key: 'queueLimit', label: 'Queue limit', type: 'number', unit: 'req', min: 0, max: 1_000_000, step: 100 },
  { key: 'costPerInstanceMo', label: 'Cost / instance', type: 'number', unit: '$/mo', min: 0, step: 10 },
]

const autoscaleFields: FieldSpec[] = [
  { key: 'autoscale', label: 'Autoscaling', type: 'boolean', togglesGroup: 'Autoscaling' },
  { key: 'autoscale.targetUtil', label: 'Target utilization', type: 'number', min: 0.1, max: 0.95, step: 0.05, group: 'Autoscaling' },
  { key: 'autoscale.min', label: 'Min instances', type: 'number', min: 1, max: 500, step: 1, group: 'Autoscaling' },
  { key: 'autoscale.max', label: 'Max instances', type: 'number', min: 1, max: 500, step: 1, group: 'Autoscaling' },
  { key: 'autoscale.scaleUpDelayS', label: 'Scale-up delay', type: 'number', unit: 's', min: 1, max: 600, step: 1, group: 'Autoscaling' },
  { key: 'autoscale.scaleDownDelayS', label: 'Scale-down delay', type: 'number', unit: 's', min: 1, max: 3600, step: 5, group: 'Autoscaling' },
]

export const DEFAULT_AUTOSCALE = { targetUtil: 0.6, min: 1, max: 20, scaleUpDelayS: 15, scaleDownDelayS: 120 }

const term = (label: string, usdMo: number): CostTerm => ({ label, usdMo })
const instancesTerm = (count: number, perMo: number, noun = 'instances'): CostTerm =>
  term(`${count} ${noun} × $${perMo}/mo`, count * perMo)
const fmtGBLabel = (gb: number): string => (gb >= 1000 ? `${(gb / 1000).toFixed(1)}TB` : `${gb}GB`)

export const catalog: { [K in NodeKind]: KindDef<K> } = {
  source: {
    kind: 'source',
    label: 'Traffic source',
    category: 'Traffic',
    icon: '👥',
    description: 'Emits the problem’s request classes. End-to-end latency and availability are measured here.',
    defaults: { classIds: [], trafficShare: 1 },
    fields: [
      { key: 'trafficShare', label: 'Traffic share', type: 'number', min: 0, step: 0.1 },
    ],
    costMo: () => 0,
  },
  cdn: {
    kind: 'cdn',
    label: 'CDN',
    category: 'Edge',
    icon: '🌍',
    description: 'Edge cache with effectively infinite capacity. Reads hit at the edge; the bill is the failure mode.',
    defaults: { hitRatio: 0.85, edgeLatencyMs: 15, egressUsdPerGB: 0.05, costBaseMo: 200 },
    fields: [
      { key: 'hitRatio', label: 'Hit ratio', type: 'number', min: 0, max: 1, step: 0.01 },
      { key: 'edgeLatencyMs', label: 'Edge latency', type: 'number', unit: 'ms', min: 1, max: 200, step: 1 },
      { key: 'egressUsdPerGB', label: 'Egress', type: 'number', unit: '$/GB', min: 0, step: 0.01 },
      { key: 'costBaseMo', label: 'Base cost', type: 'number', unit: '$/mo', min: 0, step: 10 },
    ],
    costMo: (p) => p.costBaseMo,
    costBreakdown: (p) => [term('base plan', p.costBaseMo)],
  },
  lb: {
    kind: 'lb',
    label: 'Load balancer',
    category: 'Edge',
    icon: '⚖️',
    description: 'Splits traffic across healthy downstreams, noticing failures only as fast as its health checks.',
    defaults: { maxRps: 100_000, latencyMs: 1, healthCheckIntervalS: 5, instances: 1, costPerInstanceMo: 40 },
    fields: [
      { key: 'instances', label: 'Instances', type: 'number', min: 1, max: 20, step: 1 },
      { key: 'maxRps', label: 'Max RPS / instance', type: 'number', unit: 'rps', min: 100, step: 1000 },
      { key: 'latencyMs', label: 'Added latency', type: 'number', unit: 'ms', min: 0, max: 50, step: 0.5 },
      { key: 'healthCheckIntervalS', label: 'Health-check interval', type: 'number', unit: 's', min: 1, max: 120, step: 1 },
      { key: 'costPerInstanceMo', label: 'Cost / instance', type: 'number', unit: '$/mo', min: 0, step: 10 },
    ],
    costMo: (p) => p.instances * p.costPerInstanceMo,
  },
  gateway: {
    kind: 'gateway',
    label: 'API gateway',
    category: 'Edge',
    icon: '🚪',
    description: 'Rate limiter + auth in front of your services. Sheds excess as 429s or queues it.',
    defaults: {
      instances: 2,
      concurrencyPerInstance: 50,
      serviceTimeMs: 2,
      queueLimit: 2000,
      costPerInstanceMo: 80,
      rateLimitRps: 10_000,
      burst: 2000,
      shedStrategy: 'reject',
    },
    fields: [
      { key: 'rateLimitRps', label: 'Rate limit', type: 'number', unit: 'rps', min: 1, step: 100 },
      { key: 'burst', label: 'Burst size', type: 'number', unit: 'req', min: 0, step: 100 },
      { key: 'shedStrategy', label: 'Over-limit behavior', type: 'select', options: ['reject', 'queue'] },
      ...capacityFields,
      ...autoscaleFields,
    ],
    costMo: (p) => p.instances * p.costPerInstanceMo,
  },
  service: {
    kind: 'service',
    label: 'Service',
    category: 'Compute',
    icon: '⚙️',
    description: 'Stateless application service — the canonical M/M/c queue.',
    defaults: { instances: 2, concurrencyPerInstance: 20, serviceTimeMs: 10, queueLimit: 5000, costPerInstanceMo: 80 },
    fields: [...capacityFields, ...autoscaleFields],
    costMo: (p) => p.instances * p.costPerInstanceMo,
    costBreakdown: (p) => [instancesTerm(p.instances, p.costPerInstanceMo)],
  },
  cache: {
    kind: 'cache',
    label: 'Cache',
    category: 'Data',
    icon: '⚡',
    description: 'Look-aside cache. Watch what a flush does to whatever sits behind it.',
    defaults: {
      instances: 2,
      concurrencyPerInstance: 200,
      serviceTimeMs: 0.5,
      queueLimit: 50_000,
      costPerInstanceMo: 120,
      hitRatio: 0.9,
      warmupS: 30,
      requestCoalescing: false,
      hotKeySkew: 0.5,
      hitRatioMode: 'fixed',
      memoryGB: 4,
      workingSetGB: 10,
      hashing: 'consistent',
    },
    fields: [
      { key: 'hitRatio', label: 'Warm hit ratio', type: 'number', min: 0, max: 1, step: 0.01 },
      { key: 'hashing', label: 'Key hashing (modulo: one lost node rewarms ~everything)', type: 'select', options: ['consistent', 'modulo'] },
      { key: 'warmupS', label: 'Warm-up time', type: 'number', unit: 's', min: 1, max: 600, step: 1 },
      { key: 'requestCoalescing', label: 'Request coalescing', type: 'boolean' },
      { key: 'hotKeySkew', label: 'Hot-key skew', type: 'number', min: 0, max: 1, step: 0.05 },
      { key: 'hitRatioMode', label: 'Hit ratio from', type: 'select', options: ['fixed', 'derived'], group: 'Data' },
      { key: 'memoryGB', label: 'Memory / instance', type: 'number', unit: 'GB', min: 0.5, max: 512, step: 0.5, group: 'Data' },
      { key: 'workingSetGB', label: 'Working set fallback', type: 'number', unit: 'GB', min: 0.1, step: 1, group: 'Data' },
      ...capacityFields,
    ],
    costMo: (p) => p.instances * (p.costPerInstanceMo + (p.memoryGB ?? 0) * USD_PER_GB_MEMORY_MO),
    costBreakdown: (p) => [
      instancesTerm(p.instances, p.costPerInstanceMo),
      term(`memory ${p.instances} × ${p.memoryGB ?? 0}GB`, p.instances * (p.memoryGB ?? 0) * USD_PER_GB_MEMORY_MO),
    ],
  },
  queue: {
    kind: 'queue',
    label: 'Message queue',
    category: 'Async',
    icon: '📬',
    description: 'Buffers bursts; consumers drain at their own pace. Queue lag is the metric that matters.',
    defaults: {
      maxDepth: 100_000,
      ackLatencyMs: 5,
      consumers: 4,
      consumerServiceTimeMs: 20,
      consumerConcurrency: 5,
      redelivery: { maxAttempts: 3, backoffMs: 1000 },
      dlq: true,
      persistent: true,
      idempotency: 'none',
      dedupCheckMs: 2,
      backpressure: 'block',
      costPerConsumerMo: 70,
      costBaseMo: 100,
    },
    fields: [
      { key: 'maxDepth', label: 'Max depth', type: 'number', unit: 'msgs', min: 100, step: 1000 },
      { key: 'ackLatencyMs', label: 'Ack latency', type: 'number', unit: 'ms', min: 0.5, max: 100, step: 0.5 },
      { key: 'backpressure', label: 'On overflow', type: 'select', options: ['block', 'drop'] },
      { key: 'dlq', label: 'Dead-letter queue', type: 'boolean' },
      { key: 'persistent', label: 'Persistent (on disk)', type: 'boolean' },
      { key: 'consumers', label: 'Consumers', type: 'number', min: 1, max: 200, step: 1, group: 'Consumers' },
      { key: 'consumerConcurrency', label: 'Concurrency / consumer', type: 'number', min: 1, max: 100, step: 1, group: 'Consumers' },
      { key: 'consumerServiceTimeMs', label: 'Processing time', type: 'number', unit: 'ms', min: 1, max: 10_000, step: 1, group: 'Consumers' },
      { key: 'idempotency', label: 'Idempotency (dedup duplicates)', type: 'select', options: ['none', 'keys'], group: 'Consumers' },
      { key: 'dedupCheckMs', label: 'Dedup check', type: 'number', unit: 'ms', min: 0, max: 100, step: 0.5, group: 'Consumers' },
      { key: 'costPerConsumerMo', label: 'Cost / consumer', type: 'number', unit: '$/mo', min: 0, step: 10, group: 'Consumers' },
      { key: 'costBaseMo', label: 'Base cost', type: 'number', unit: '$/mo', min: 0, step: 10 },
      ...autoscaleFields,
    ],
    costMo: (p) => p.costBaseMo + p.consumers * p.costPerConsumerMo + (p.idempotency === 'keys' ? 50 : 0),
    costBreakdown: (p) => [
      term('broker base', p.costBaseMo),
      instancesTerm(p.consumers, p.costPerConsumerMo, 'consumers'),
      term('dedup store', p.idempotency === 'keys' ? 50 : 0),
    ],
  },
  sql: {
    kind: 'sql',
    label: 'SQL database',
    category: 'Data',
    icon: '🗄️',
    description: 'Primary + read replicas. The connection pool is the cliff; failover takes real time.',
    defaults: {
      replicas: 1,
      readsFromReplicas: 0.8,
      readFrom: 'replicas',
      connectionPool: 100,
      serviceTimeMs: 3,
      queueLimit: 5000,
      failoverS: 30,
      costPerNodeMo: 500,
      memoryGB: 0,
      hotDataFraction: 0.2,
      shards: 1,
      shardKeySkew: 0.2,
    },
    fields: [
      { key: 'replicas', label: 'Read replicas', type: 'number', min: 0, max: 15, step: 1 },
      { key: 'shards', label: 'Shards', type: 'number', min: 1, max: 64, step: 1, group: 'Sharding' },
      { key: 'shardKeySkew', label: 'Key skew (0 = uniform e.g. user_id hash, 1 = pathological e.g. created_date)', type: 'number', min: 0, max: 1, step: 0.05, group: 'Sharding' },
      { key: 'readFrom', label: 'Route reads to', type: 'select', options: ['replicas', 'primary', 'nearest'], group: 'Consistency' },
      { key: 'readsFromReplicas', label: 'Reads on replicas', type: 'number', min: 0, max: 1, step: 0.05, group: 'Consistency' },
      { key: 'connectionPool', label: 'Connection pool', type: 'number', unit: 'conns', min: 1, max: 5000, step: 10 },
      { key: 'serviceTimeMs', label: 'Query time', type: 'number', unit: 'ms', min: 0.5, max: 1000, step: 0.5 },
      { key: 'queueLimit', label: 'Queue limit', type: 'number', unit: 'req', min: 0, step: 100 },
      { key: 'failoverS', label: 'Failover time', type: 'number', unit: 's', min: 1, max: 600, step: 1 },
      { key: 'costPerNodeMo', label: 'Cost / node', type: 'number', unit: '$/mo', min: 0, step: 50 },
      { key: 'memoryGB', label: 'Memory / node (0 = unmodeled)', type: 'number', unit: 'GB', min: 0, max: 2048, step: 4, group: 'Data' },
      { key: 'hotDataFraction', label: 'Hot data fraction', type: 'number', min: 0.01, max: 1, step: 0.05, group: 'Data' },
    ],
    costMo: (p) => (1 + p.replicas) * Math.max(p.shards ?? 1, 1) * (p.costPerNodeMo + (p.memoryGB ?? 0) * USD_PER_GB_MEMORY_MO),
    costBreakdown: (p) => {
      const shards = Math.max(p.shards ?? 1, 1)
      const nodes = (1 + p.replicas) * shards
      const nodesLabel = shards > 1 ? `${shards} shards × (1+${p.replicas}) × $${p.costPerNodeMo}/mo` : `(1+${p.replicas}) nodes × $${p.costPerNodeMo}/mo`
      return [
        term(nodesLabel, nodes * p.costPerNodeMo),
        term(`memory ${nodes} × ${p.memoryGB ?? 0}GB`, nodes * (p.memoryGB ?? 0) * USD_PER_GB_MEMORY_MO),
      ]
    },
  },
  nosql: {
    kind: 'nosql',
    label: 'NoSQL store',
    category: 'Data',
    icon: '📦',
    description: 'Sharded KV store. Under hot-key skew, ten shards are not 10× capacity.',
    defaults: {
      shards: 4,
      replicationFactor: 2,
      perShardRps: 5000,
      serviceTimeMs: 2,
      queueLimit: 2000,
      hotShardFraction: 0.3,
      quorumLatencyMultiplier: 1,
      costPerShardMo: 150,
      writeQuorum: 1,
      readQuorum: 1,
      inconsistencyWindowS: 1,
      memoryGB: 0,
      hotDataFraction: 0.2,
    },
    fields: [
      { key: 'shards', label: 'Shards', type: 'number', min: 1, max: 200, step: 1 },
      { key: 'replicationFactor', label: 'Replication factor', type: 'number', min: 1, max: 5, step: 1 },
      { key: 'readQuorum', label: 'Read quorum (R)', type: 'number', min: 1, max: 5, step: 1, group: 'Consistency' },
      { key: 'writeQuorum', label: 'Write quorum (W)', type: 'number', min: 1, max: 5, step: 1, group: 'Consistency' },
      { key: 'inconsistencyWindowS', label: 'Eventual window', type: 'number', unit: 's', min: 0.1, max: 60, step: 0.1, group: 'Consistency' },
      { key: 'perShardRps', label: 'Capacity / shard', type: 'number', unit: 'rps', min: 100, step: 500 },
      { key: 'serviceTimeMs', label: 'Op time', type: 'number', unit: 'ms', min: 0.5, max: 100, step: 0.5 },
      { key: 'hotShardFraction', label: 'Hot-shard traffic share', type: 'number', min: 0, max: 1, step: 0.05 },
      { key: 'quorumLatencyMultiplier', label: 'Quorum latency ×', type: 'number', min: 1, max: 5, step: 0.5 },
      { key: 'queueLimit', label: 'Queue limit / shard', type: 'number', unit: 'req', min: 0, step: 100 },
      { key: 'costPerShardMo', label: 'Cost / shard-replica', type: 'number', unit: '$/mo', min: 0, step: 10 },
      { key: 'memoryGB', label: 'Memory / shard (0 = unmodeled)', type: 'number', unit: 'GB', min: 0, max: 2048, step: 4, group: 'Data' },
      { key: 'hotDataFraction', label: 'Hot data fraction', type: 'number', min: 0.01, max: 1, step: 0.05, group: 'Data' },
    ],
    costMo: (p) => p.shards * p.replicationFactor * (p.costPerShardMo + (p.memoryGB ?? 0) * USD_PER_GB_MEMORY_MO),
    costBreakdown: (p) => {
      const nodes = p.shards * p.replicationFactor
      return [
        term(`${p.shards} shards × RF${p.replicationFactor} × $${p.costPerShardMo}/mo`, nodes * p.costPerShardMo),
        term(`memory ${nodes} × ${p.memoryGB ?? 0}GB`, nodes * (p.memoryGB ?? 0) * USD_PER_GB_MEMORY_MO),
      ]
    },
  },
  objectstore: {
    kind: 'objectstore',
    label: 'Object storage',
    category: 'Data',
    icon: '🪣',
    description: 'S3-like blob store: near-infinite capacity, honest latency, and a bill that scales with egress.',
    defaults: {
      baseLatencyMs: 30,
      throughputMBps: 100,
      usdPerGBMo: 0.023,
      usdPerMillionReq: 5,
      egressUsdPerGB: 0.09,
      storedGB: 1000,
    },
    fields: [
      { key: 'baseLatencyMs', label: 'Base latency', type: 'number', unit: 'ms', min: 5, max: 500, step: 5 },
      { key: 'throughputMBps', label: 'Throughput', type: 'number', unit: 'MB/s', min: 10, step: 10 },
      { key: 'storedGB', label: 'Initial stored data', type: 'number', unit: 'GB', min: 0, step: 100, group: 'Data' },
      { key: 'usdPerGBMo', label: 'Storage', type: 'number', unit: '$/GB-mo', min: 0, step: 0.001 },
      { key: 'usdPerMillionReq', label: 'Requests', type: 'number', unit: '$/M req', min: 0, step: 0.5 },
      { key: 'egressUsdPerGB', label: 'Egress', type: 'number', unit: '$/GB', min: 0, step: 0.01 },
    ],
    costMo: (p) => p.storedGB * p.usdPerGBMo,
    costBreakdown: (p) => [term(`storage ${fmtGBLabel(p.storedGB)} × $${p.usdPerGBMo}/GB-mo`, p.storedGB * p.usdPerGBMo)],
  },
  search: {
    kind: 'search',
    label: 'Search index',
    category: 'Data',
    icon: '🔍',
    description: 'Fat, high-variance query times — the p99 killer. Indexing freshness lags under load.',
    defaults: {
      instances: 3,
      concurrencyPerInstance: 10,
      serviceTimeMs: 40,
      queueLimit: 2000,
      costPerInstanceMo: 250,
      latencyVarianceMultiplier: 2.5,
      indexingLagS: 1,
    },
    fields: [
      { key: 'latencyVarianceMultiplier', label: 'Tail variance ×', type: 'number', min: 1, max: 10, step: 0.5 },
      { key: 'indexingLagS', label: 'Indexing lag', type: 'number', unit: 's', min: 0.1, max: 60, step: 0.1 },
      ...capacityFields,
      ...autoscaleFields,
    ],
    costMo: (p) => p.instances * p.costPerInstanceMo,
  },
  pubsub: {
    kind: 'pubsub',
    label: 'Pub/sub topic',
    category: 'Async',
    icon: '📡',
    description:
      'Log-based topic: every out-edge is an independent subscription receiving the FULL stream, with its own consumer lag. Nothing drops — slow subscribers just fall behind.',
    defaults: {
      partitions: 6,
      consumersPerSub: 4,
      consumerServiceTimeMs: 10,
      ackLatencyMs: 5,
      maxLagS: 30,
      retentionGB: 100,
      persistent: true,
      idempotency: 'none',
      dedupCheckMs: 2,
      costPerConsumerMo: 70,
      costBaseMo: 150,
    },
    fields: [
      { key: 'partitions', label: 'Partitions', type: 'number', min: 1, max: 256, step: 1 },
      { key: 'ackLatencyMs', label: 'Publish ack latency', type: 'number', unit: 'ms', min: 0.5, max: 100, step: 0.5 },
      { key: 'retentionGB', label: 'Retained log', type: 'number', unit: 'GB', min: 1, step: 50 },
      { key: 'persistent', label: 'Persistent (on disk)', type: 'boolean' },
      { key: 'maxLagS', label: 'Lag SLA (display only)', type: 'number', unit: 's', min: 1, step: 5 },
      { key: 'consumersPerSub', label: 'Consumers / subscription', type: 'number', min: 1, max: 200, step: 1, group: 'Consumers' },
      { key: 'consumerServiceTimeMs', label: 'Processing time', type: 'number', unit: 'ms', min: 1, max: 10_000, step: 1, group: 'Consumers' },
      { key: 'idempotency', label: 'Idempotency (dedup duplicates)', type: 'select', options: ['none', 'keys'], group: 'Consumers' },
      { key: 'dedupCheckMs', label: 'Dedup check', type: 'number', unit: 'ms', min: 0, max: 100, step: 0.5, group: 'Consumers' },
      { key: 'costPerConsumerMo', label: 'Cost / consumer', type: 'number', unit: '$/mo', min: 0, step: 10, group: 'Consumers' },
      { key: 'costBaseMo', label: 'Base cost', type: 'number', unit: '$/mo', min: 0, step: 10 },
      ...autoscaleFields,
    ],
    // Static estimate assumes one subscription; the sim bills consumers per actual subscription.
    costMo: (p) =>
      p.costBaseMo + p.consumersPerSub * p.costPerConsumerMo + p.retentionGB * 0.1 + (p.idempotency === 'keys' ? 50 : 0),
    costBreakdown: (p) => [
      term('broker base', p.costBaseMo),
      instancesTerm(p.consumersPerSub, p.costPerConsumerMo, 'consumers/sub'),
      term(`retained log ${fmtGBLabel(p.retentionGB)}`, p.retentionGB * 0.1),
      term('dedup store', p.idempotency === 'keys' ? 50 : 0),
    ],
  },
  thirdparty: {
    kind: 'thirdparty',
    label: 'Third-party API',
    category: 'External',
    icon: '🤝',
    description:
      'External dependency you don’t control (payments, push, geocoding). It has its own latency, error rate and rate limit — your defenses are the in-edge timeout, retries and circuit breaker.',
    defaults: {
      baseLatencyMs: 250,
      jitterMs: 120,
      errorPct: 0.5,
      rateLimitRps: 1000,
      usdPerMillionReq: 400,
    },
    fields: [
      { key: 'baseLatencyMs', label: 'Latency', type: 'number', unit: 'ms', min: 1, step: 10 },
      { key: 'jitterMs', label: 'Latency spread (σ)', type: 'number', unit: 'ms', min: 0, step: 10 },
      { key: 'errorPct', label: 'Error rate', type: 'number', unit: '%', min: 0, max: 100, step: 0.1 },
      { key: 'rateLimitRps', label: 'Rate limit (0 = none)', type: 'number', unit: 'rps', min: 0, step: 100 },
      { key: 'usdPerMillionReq', label: 'Price', type: 'number', unit: '$/M req', min: 0, step: 10 },
    ],
    // Billed per request — the sim charges actual traffic; nothing is provisioned.
    costMo: () => 0,
  },
  auth: {
    kind: 'auth',
    label: 'Auth service',
    category: 'Compute',
    icon: '🔐',
    description:
      'Token verification / session lookup with an internal token cache: hits validate in ~0.3 ms, misses pay the full verify time. Everything usually flows through it — size it accordingly.',
    defaults: {
      instances: 2,
      concurrencyPerInstance: 50,
      serviceTimeMs: 8,
      queueLimit: 2000,
      costPerInstanceMo: 60,
      tokenCacheHit: 0.9,
    },
    fields: [
      { key: 'tokenCacheHit', label: 'Token cache hit', type: 'number', min: 0, max: 1, step: 0.01 },
      ...capacityFields.map((f) => (f.key === 'serviceTimeMs' ? { ...f, label: 'Verify time (cache miss)' } : f)),
      ...autoscaleFields,
    ],
    costMo: (p) => p.instances * p.costPerInstanceMo,
    costBreakdown: (p) => [instancesTerm(p.instances, p.costPerInstanceMo)],
  },
  scheduler: {
    kind: 'scheduler',
    label: 'Cron / batch job',
    category: 'Traffic',
    icon: '⏰',
    description:
      'Emits periodic bursts of internal traffic (report runs, cache refreshes, nightly exports) riding an existing request class. Batch load competes with user traffic on every shared node.',
    defaults: { classId: '', everyS: 300, burstRps: 500, burstDurationS: 30 },
    fields: [
      { key: 'everyS', label: 'Every', type: 'number', unit: 's', min: 1, step: 30 },
      { key: 'burstRps', label: 'Burst rate', type: 'number', unit: 'rps', min: 0, step: 50 },
      { key: 'burstDurationS', label: 'Burst duration', type: 'number', unit: 's', min: 1, step: 5 },
    ],
    costMo: () => 0,
  },
  streamproc: {
    kind: 'streamproc',
    label: 'Stream processor',
    category: 'Async',
    icon: '🌊',
    description:
      'Windowed worker pool consuming from a queue or topic (aggregation, enrichment, feed ranking). Throughput caps at workers ÷ per-event time; the micro-batch window adds latency to every event.',
    defaults: {
      workers: 4,
      perEventMs: 5,
      windowS: 1,
      stateGB: 10,
      queueLimit: 100_000,
      costPerWorkerMo: 120,
    },
    fields: [
      { key: 'workers', label: 'Workers', type: 'number', min: 1, max: 500, step: 1 },
      { key: 'perEventMs', label: 'Per-event time', type: 'number', unit: 'ms', min: 0.1, max: 5000, step: 0.5 },
      { key: 'windowS', label: 'Batch window', type: 'number', unit: 's', min: 0, max: 300, step: 0.5 },
      { key: 'stateGB', label: 'Operator state', type: 'number', unit: 'GB', min: 0, step: 5 },
      { key: 'queueLimit', label: 'Queue limit', type: 'number', unit: 'req', min: 0, step: 1000 },
      { key: 'costPerWorkerMo', label: 'Cost / worker', type: 'number', unit: '$/mo', min: 0, step: 10 },
      ...autoscaleFields,
    ],
    costMo: (p) => p.workers * p.costPerWorkerMo + p.stateGB * 1,
    costBreakdown: (p) => [
      instancesTerm(p.workers, p.costPerWorkerMo, 'workers'),
      term(`operator state ${fmtGBLabel(p.stateGB)}`, p.stateGB * 1),
    ],
  },
  wsgateway: {
    kind: 'wsgateway',
    label: 'WebSocket gateway',
    category: 'Async',
    icon: '🔌',
    description: 'Holds long-lived connections. Kill an instance and watch the reconnect storm.',
    defaults: {
      instances: 2,
      maxConnsPerInstance: 20_000,
      msgsPerSecPerConn: 0.5,
      serviceTimeMs: 2,
      reconnectWindowS: 10,
      avgSessionS: 300,
      costPerInstanceMo: 90,
    },
    fields: [
      { key: 'instances', label: 'Instances', type: 'number', min: 1, max: 100, step: 1 },
      { key: 'maxConnsPerInstance', label: 'Max conns / instance', type: 'number', min: 100, step: 1000 },
      { key: 'msgsPerSecPerConn', label: 'Msgs/s per conn', type: 'number', min: 0, max: 100, step: 0.1 },
      { key: 'avgSessionS', label: 'Avg session', type: 'number', unit: 's', min: 10, step: 10 },
      { key: 'reconnectWindowS', label: 'Reconnect window', type: 'number', unit: 's', min: 1, max: 120, step: 1 },
      { key: 'serviceTimeMs', label: 'Delivery time', type: 'number', unit: 'ms', min: 0.5, max: 100, step: 0.5 },
      { key: 'costPerInstanceMo', label: 'Cost / instance', type: 'number', unit: '$/mo', min: 0, step: 10 },
    ],
    costMo: (p) => p.instances * p.costPerInstanceMo,
    costBreakdown: (p) => [instancesTerm(p.instances, p.costPerInstanceMo)],
  },
}

export const categories: Category[] = ['Traffic', 'Edge', 'Compute', 'Data', 'Async', 'External']

export function kindDef(kind: NodeKind): KindDef {
  return catalog[kind] as KindDef
}

export function defaultParams(kind: NodeKind): NodeParams {
  return JSON.parse(JSON.stringify(catalog[kind].defaults)) as NodeParams
}

export function nodeCostMo(kind: NodeKind, params: NodeParams): number {
  return (catalog[kind].costMo as (p: NodeParams) => number)(params)
}

/** Itemized cost terms (zero terms dropped), falling back to one lump term. */
export function nodeCostBreakdown(kind: NodeKind, params: NodeParams): CostTerm[] {
  const def = catalog[kind] as KindDef
  const breakdown = def.costBreakdown as ((p: NodeParams) => CostTerm[]) | undefined
  const terms = breakdown ? breakdown(params) : [{ label: def.label, usdMo: nodeCostMo(kind, params) }]
  return terms.filter((t) => t.usdMo > 0)
}
