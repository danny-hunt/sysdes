import type {
  AuthParams,
  CacheParams,
  DesignEdge,
  DesignGraph,
  DesignNode,
  GatewayParams,
  LbParams,
  NosqlParams,
  ProblemSpec,
  PubsubParams,
  QueueParams,
  RequestClass,
  SchedulerParams,
  ServiceParams,
  Slo,
  SqlParams,
  StreamProcParams,
  ThirdPartyParams,
  WsGatewayParams,
} from '../src/engine/types'

export function serviceParams(over: Partial<ServiceParams> = {}): ServiceParams {
  return {
    instances: 2,
    concurrencyPerInstance: 10,
    serviceTimeMs: 10,
    queueLimit: 1000,
    costPerInstanceMo: 50,
    ...over,
  }
}

export function sourceNode(id = 'src', classIds: string[] = []): DesignNode {
  return { id, kind: 'source', label: 'Clients', params: { classIds } }
}

export function serviceNode(id: string, over: Partial<ServiceParams> = {}): DesignNode {
  return { id, kind: 'service', label: id, params: serviceParams(over) }
}

export function cacheNode(id: string, over: Partial<CacheParams> = {}): DesignNode {
  return {
    id,
    kind: 'cache',
    label: id,
    params: {
      instances: 3,
      concurrencyPerInstance: 100,
      serviceTimeMs: 1,
      queueLimit: 10_000,
      costPerInstanceMo: 100,
      hitRatio: 0.9,
      warmupS: 30,
      requestCoalescing: false,
      hotKeySkew: 0.5,
      ...over,
    },
  }
}

export function sqlNode(id: string, over: Partial<SqlParams> = {}): DesignNode {
  return {
    id,
    kind: 'sql',
    label: id,
    params: {
      replicas: 2,
      readsFromReplicas: 0.8,
      connectionPool: 50,
      serviceTimeMs: 5,
      queueLimit: 500,
      failoverS: 30,
      costPerNodeMo: 400,
      ...over,
    },
  }
}

export function lbNode(id: string, over: Partial<LbParams> = {}): DesignNode {
  return {
    id,
    kind: 'lb',
    label: id,
    params: {
      maxRps: 100_000,
      latencyMs: 1,
      healthCheckIntervalS: 10,
      instances: 1,
      costPerInstanceMo: 30,
      ...over,
    },
  }
}

export function gatewayNode(id: string, over: Partial<GatewayParams> = {}): DesignNode {
  return {
    id,
    kind: 'gateway',
    label: id,
    params: {
      instances: 2,
      concurrencyPerInstance: 50,
      serviceTimeMs: 2,
      queueLimit: 1000,
      costPerInstanceMo: 80,
      rateLimitRps: 1000,
      burst: 200,
      shedStrategy: 'reject',
      ...over,
    },
  }
}

export function queueNode(id: string, over: Partial<QueueParams> = {}): DesignNode {
  return {
    id,
    kind: 'queue',
    label: id,
    params: {
      maxDepth: 100_000,
      ackLatencyMs: 5,
      consumers: 4,
      consumerServiceTimeMs: 20,
      consumerConcurrency: 5,
      redelivery: { maxAttempts: 3, backoffMs: 1000 },
      dlq: true,
      backpressure: 'drop',
      costPerConsumerMo: 60,
      costBaseMo: 100,
      ...over,
    },
  }
}

export function nosqlNode(id: string, over: Partial<NosqlParams> = {}): DesignNode {
  return {
    id,
    kind: 'nosql',
    label: id,
    params: {
      shards: 10,
      replicationFactor: 2,
      perShardRps: 1000,
      serviceTimeMs: 3,
      queueLimit: 1000,
      hotShardFraction: 0.1,
      quorumLatencyMultiplier: 1,
      costPerShardMo: 150,
      ...over,
    },
  }
}

export function wsNode(id: string, over: Partial<WsGatewayParams> = {}): DesignNode {
  return {
    id,
    kind: 'wsgateway',
    label: id,
    params: {
      instances: 4,
      maxConnsPerInstance: 10_000,
      msgsPerSecPerConn: 0.5,
      serviceTimeMs: 2,
      reconnectWindowS: 10,
      avgSessionS: 300,
      costPerInstanceMo: 90,
      ...over,
    },
  }
}

export function pubsubNode(id: string, over: Partial<PubsubParams> = {}): DesignNode {
  return {
    id,
    kind: 'pubsub',
    label: id,
    params: {
      partitions: 6,
      consumersPerSub: 4,
      consumerServiceTimeMs: 10,
      ackLatencyMs: 5,
      maxLagS: 30,
      retentionGB: 100,
      persistent: true,
      costPerConsumerMo: 70,
      costBaseMo: 150,
      ...over,
    },
  }
}

export function thirdPartyNode(id: string, over: Partial<ThirdPartyParams> = {}): DesignNode {
  return {
    id,
    kind: 'thirdparty',
    label: id,
    params: {
      baseLatencyMs: 250,
      jitterMs: 120,
      errorPct: 0,
      rateLimitRps: 0,
      usdPerMillionReq: 400,
      ...over,
    },
  }
}

export function authNode(id: string, over: Partial<AuthParams> = {}): DesignNode {
  return {
    id,
    kind: 'auth',
    label: id,
    params: {
      instances: 2,
      concurrencyPerInstance: 50,
      serviceTimeMs: 8,
      queueLimit: 2000,
      costPerInstanceMo: 60,
      tokenCacheHit: 0.9,
      ...over,
    },
  }
}

export function schedulerNode(id: string, over: Partial<SchedulerParams> = {}): DesignNode {
  return {
    id,
    kind: 'scheduler',
    label: id,
    params: { classId: '', everyS: 300, burstRps: 500, burstDurationS: 30, ...over },
  }
}

export function streamNode(id: string, over: Partial<StreamProcParams> = {}): DesignNode {
  return {
    id,
    kind: 'streamproc',
    label: id,
    params: {
      workers: 4,
      perEventMs: 5,
      windowS: 1,
      stateGB: 10,
      queueLimit: 100_000,
      costPerWorkerMo: 120,
      ...over,
    },
  }
}

export function edge(from: string, to: string, over: Partial<DesignEdge> = {}): DesignEdge {
  return {
    id: `${from}->${to}`,
    from,
    to,
    classIds: [],
    callsPerRequest: 1,
    fanout: 'sequential',
    ...over,
  }
}

export function graph(nodes: DesignNode[], edges: DesignEdge[]): DesignGraph {
  return { nodes, edges }
}

export function constantClass(id: string, rps: number, over: Partial<RequestClass> = {}): RequestClass {
  return {
    id,
    kind: 'read',
    payloadKB: 1,
    arrival: { points: [{ tS: 0, rps }] },
    ...over,
  }
}

export function problem(over: Partial<ProblemSpec> = {}): ProblemSpec {
  return {
    id: 'test',
    title: 'Test problem',
    narrative: '',
    difficulty: 1,
    durationS: 60,
    seed: 42,
    requestClasses: [constantClass('read', 100)],
    slos: [] as Slo[],
    ...over,
  }
}
