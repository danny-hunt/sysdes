import type { DesignGraph } from '../../src/engine/types'

/**
 * Reference and naive designs for the built-in problems. Golden tests assert
 * the reference passes its problem's SLOs and the naive design fails with
 * attribution naming the real culprit — this doubles as problem-balance
 * regression testing.
 */

/** URL shortener: LB -> app -> (redirects: cache -> sql reads) + (creates: sql). */
export const shortenerReference: DesignGraph = {
  nodes: [
    { id: 'clients', kind: 'source', label: 'Clients', params: { classIds: [] } },
    {
      id: 'lb',
      kind: 'lb',
      label: 'Load balancer',
      params: { maxRps: 150_000, latencyMs: 1, healthCheckIntervalS: 5, instances: 2, costPerInstanceMo: 40 },
    },
    {
      id: 'app',
      kind: 'service',
      label: 'Redirect service',
      params: {
        instances: 8,
        concurrencyPerInstance: 50,
        serviceTimeMs: 3,
        queueLimit: 20_000,
        costPerInstanceMo: 80,
        autoscale: { targetUtil: 0.6, min: 6, max: 24, scaleUpDelayS: 15, scaleDownDelayS: 120 },
      },
    },
    {
      id: 'cache',
      kind: 'cache',
      label: 'Redis',
      params: {
        instances: 3,
        concurrencyPerInstance: 200,
        serviceTimeMs: 0.5,
        queueLimit: 50_000,
        costPerInstanceMo: 120,
        hitRatio: 0.95,
        warmupS: 30,
        requestCoalescing: true,
        hotKeySkew: 0.7,
      },
    },
    {
      id: 'db',
      kind: 'sql',
      label: 'Postgres',
      params: {
        replicas: 2,
        readsFromReplicas: 0.95,
        connectionPool: 150,
        serviceTimeMs: 2,
        queueLimit: 5_000,
        failoverS: 20,
        costPerNodeMo: 600,
      },
    },
  ],
  edges: [
    { id: 'e1', from: 'clients', to: 'lb', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'lb', to: 'app', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e3', from: 'app', to: 'cache', classIds: ['redirect'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 500 },
    { id: 'e4', from: 'cache', to: 'db', classIds: ['redirect'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 1000 },
    { id: 'e5', from: 'app', to: 'db', classIds: ['create'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 2000 },
  ],
}

/** Naive shortener: no cache, tiny DB pool — reads hammer the primary. */
export const shortenerNaive: DesignGraph = {
  nodes: [
    { id: 'clients', kind: 'source', label: 'Clients', params: { classIds: [] } },
    {
      id: 'app',
      kind: 'service',
      label: 'Redirect service',
      params: { instances: 8, concurrencyPerInstance: 50, serviceTimeMs: 3, queueLimit: 20_000, costPerInstanceMo: 80 },
    },
    {
      id: 'db',
      kind: 'sql',
      label: 'Postgres',
      params: {
        replicas: 0,
        readsFromReplicas: 0,
        connectionPool: 30,
        serviceTimeMs: 5,
        queueLimit: 2_000,
        failoverS: 30,
        costPerNodeMo: 600,
      },
    },
  ],
  edges: [
    { id: 'e1', from: 'clients', to: 'app', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'app', to: 'db', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
  ],
}

/** Flash sale: browse via cache; checkout async via order queue with scaled consumers. */
export const flashSaleReference: DesignGraph = {
  nodes: [
    { id: 'clients', kind: 'source', label: 'Shoppers', params: { classIds: [] } },
    {
      id: 'lb',
      kind: 'lb',
      label: 'Load balancer',
      params: { maxRps: 60_000, latencyMs: 1, healthCheckIntervalS: 5, instances: 2, costPerInstanceMo: 40 },
    },
    {
      id: 'web',
      kind: 'service',
      label: 'Storefront',
      params: {
        instances: 6,
        concurrencyPerInstance: 40,
        serviceTimeMs: 8,
        queueLimit: 20_000,
        costPerInstanceMo: 90,
        autoscale: { targetUtil: 0.55, min: 4, max: 24, scaleUpDelayS: 10, scaleDownDelayS: 120 },
      },
    },
    {
      id: 'cache',
      kind: 'cache',
      label: 'Page cache',
      params: {
        instances: 3,
        concurrencyPerInstance: 200,
        serviceTimeMs: 0.5,
        queueLimit: 50_000,
        costPerInstanceMo: 120,
        hitRatio: 0.92,
        warmupS: 20,
        requestCoalescing: true,
        hotKeySkew: 0.6,
      },
    },
    {
      id: 'api',
      kind: 'service',
      label: 'Checkout API',
      params: {
        instances: 4,
        concurrencyPerInstance: 40,
        serviceTimeMs: 5,
        queueLimit: 10_000,
        costPerInstanceMo: 90,
        autoscale: { targetUtil: 0.6, min: 2, max: 16, scaleUpDelayS: 10, scaleDownDelayS: 120 },
      },
    },
    {
      id: 'orders',
      kind: 'queue',
      label: 'Order queue',
      role: 'orders',
      params: {
        maxDepth: 200_000,
        ackLatencyMs: 8,
        consumers: 12,
        consumerServiceTimeMs: 40,
        consumerConcurrency: 4,
        redelivery: { maxAttempts: 3, backoffMs: 1000 },
        dlq: true,
        backpressure: 'block',
        costPerConsumerMo: 70,
        costBaseMo: 150,
        autoscale: { targetUtil: 0.6, min: 8, max: 40, scaleUpDelayS: 10, scaleDownDelayS: 120 },
      },
    },
    {
      id: 'db',
      kind: 'sql',
      label: 'Orders DB',
      params: {
        replicas: 1,
        readsFromReplicas: 0.9,
        connectionPool: 120,
        serviceTimeMs: 3,
        queueLimit: 5_000,
        failoverS: 20,
        costPerNodeMo: 500,
      },
    },
  ],
  edges: [
    { id: 'e1', from: 'clients', to: 'lb', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'lb', to: 'web', classIds: ['browse'], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e3', from: 'web', to: 'cache', classIds: ['browse'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 800 },
    { id: 'e4', from: 'cache', to: 'db', classIds: ['browse'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 1500 },
    { id: 'e5', from: 'lb', to: 'api', classIds: ['checkout'], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e6', from: 'api', to: 'orders', classIds: ['checkout'], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e7', from: 'orders', to: 'db', classIds: ['checkout'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 3000 },
  ],
}

/** Image feed: CDN absorbs image reads; origin fetches hit S3 + metadata SQL. */
export const imageFeedReference: DesignGraph = {
  nodes: [
    { id: 'clients', kind: 'source', label: 'Clients', params: { classIds: [] } },
    {
      id: 'cdn',
      kind: 'cdn',
      label: 'CDN',
      params: { hitRatio: 0.93, edgeLatencyMs: 15, egressUsdPerGB: 0.02, costBaseMo: 400 },
    },
    {
      id: 'lb',
      kind: 'lb',
      label: 'LB',
      params: { maxRps: 50_000, latencyMs: 1, healthCheckIntervalS: 5, instances: 2, costPerInstanceMo: 40 },
    },
    {
      id: 'app',
      kind: 'service',
      label: 'Feed service',
      params: { instances: 4, concurrencyPerInstance: 40, serviceTimeMs: 5, queueLimit: 10_000, costPerInstanceMo: 90 },
    },
    {
      id: 'store',
      kind: 'objectstore',
      label: 'Blob store',
      params: {
        baseLatencyMs: 30,
        throughputMBps: 200,
        usdPerGBMo: 0.023,
        usdPerMillionReq: 5,
        egressUsdPerGB: 0.09,
        storedGB: 50_000,
      },
    },
    {
      id: 'db',
      kind: 'sql',
      label: 'Metadata DB',
      params: {
        replicas: 1,
        readsFromReplicas: 0.9,
        connectionPool: 100,
        serviceTimeMs: 2,
        queueLimit: 5_000,
        failoverS: 20,
        costPerNodeMo: 400,
      },
    },
  ],
  edges: [
    { id: 'e1', from: 'clients', to: 'cdn', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'cdn', to: 'lb', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e3', from: 'lb', to: 'app', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e4', from: 'app', to: 'store', classIds: [], callsPerRequest: 1, fanout: 'parallel', timeoutMs: 5000 },
    { id: 'e5', from: 'app', to: 'db', classIds: [], callsPerRequest: 1, fanout: 'parallel', timeoutMs: 2000 },
  ],
}

/** Naive image feed: every view fetched from the blob store, no CDN. */
export const imageFeedNaive: DesignGraph = {
  nodes: [
    { id: 'clients', kind: 'source', label: 'Clients', params: { classIds: [] } },
    {
      id: 'app',
      kind: 'service',
      label: 'Feed service',
      params: { instances: 6, concurrencyPerInstance: 40, serviceTimeMs: 5, queueLimit: 10_000, costPerInstanceMo: 90 },
    },
    {
      id: 'store',
      kind: 'objectstore',
      label: 'Blob store',
      params: {
        baseLatencyMs: 30,
        throughputMBps: 200,
        usdPerGBMo: 0.023,
        usdPerMillionReq: 5,
        egressUsdPerGB: 0.09,
        storedGB: 50_000,
      },
    },
  ],
  edges: [
    { id: 'e1', from: 'clients', to: 'app', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'app', to: 'store', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
  ],
}

/** Public API: gateway + pre-provisioned headroom (autoscaler alone can't beat a 50s ramp). */
export const publicApiReference: DesignGraph = {
  nodes: [
    { id: 'clients', kind: 'source', label: 'Partners', params: { classIds: [] } },
    {
      id: 'gw',
      kind: 'gateway',
      label: 'API gateway',
      params: {
        instances: 4,
        concurrencyPerInstance: 100,
        serviceTimeMs: 1,
        queueLimit: 5_000,
        costPerInstanceMo: 80,
        rateLimitRps: 20_000,
        burst: 5_000,
        shedStrategy: 'reject',
      },
    },
    {
      id: 'app',
      kind: 'service',
      label: 'Query service',
      params: {
        instances: 5,
        concurrencyPerInstance: 20,
        serviceTimeMs: 10,
        queueLimit: 20_000,
        costPerInstanceMo: 110,
        autoscale: { targetUtil: 0.5, min: 5, max: 14, scaleUpDelayS: 10, scaleDownDelayS: 120 },
      },
    },
    {
      id: 'kv',
      kind: 'nosql',
      label: 'Data store',
      params: {
        shards: 6,
        replicationFactor: 2,
        perShardRps: 3_000,
        serviceTimeMs: 2,
        queueLimit: 3_000,
        hotShardFraction: 0.25,
        quorumLatencyMultiplier: 1,
        costPerShardMo: 150,
      },
    },
  ],
  edges: [
    { id: 'e1', from: 'clients', to: 'gw', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'gw', to: 'app', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e3', from: 'app', to: 'kv', classIds: [], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 1000 },
  ],
}

/** Naive public API: fixed small fleet, nothing shields the burst. */
export const publicApiNaive: DesignGraph = {
  nodes: [
    { id: 'clients', kind: 'source', label: 'Partners', params: { classIds: [] } },
    {
      id: 'app',
      kind: 'service',
      label: 'Query service',
      params: { instances: 2, concurrencyPerInstance: 20, serviceTimeMs: 10, queueLimit: 5_000, costPerInstanceMo: 110 },
    },
    {
      id: 'kv',
      kind: 'nosql',
      label: 'Data store',
      params: {
        shards: 6,
        replicationFactor: 2,
        perShardRps: 3_000,
        serviceTimeMs: 2,
        queueLimit: 3_000,
        hotShardFraction: 0.25,
        quorumLatencyMultiplier: 1,
        costPerShardMo: 150,
      },
    },
  ],
  edges: [
    { id: 'e1', from: 'clients', to: 'app', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'app', to: 'kv', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
  ],
}

/** Search autocomplete: cache absorbs repeated prefixes; index sized for misses. */
export const searchReference: DesignGraph = {
  nodes: [
    { id: 'clients', kind: 'source', label: 'Typers', params: { classIds: [] } },
    {
      id: 'app',
      kind: 'service',
      label: 'Suggest API',
      params: { instances: 5, concurrencyPerInstance: 40, serviceTimeMs: 3, queueLimit: 20_000, costPerInstanceMo: 90 },
    },
    {
      id: 'cache',
      kind: 'cache',
      label: 'Prefix cache',
      params: {
        instances: 3,
        concurrencyPerInstance: 200,
        serviceTimeMs: 0.5,
        queueLimit: 50_000,
        costPerInstanceMo: 120,
        hitRatio: 0.9,
        warmupS: 20,
        requestCoalescing: true,
        hotKeySkew: 0.6,
      },
    },
    {
      id: 'search',
      kind: 'search',
      label: 'Search index',
      params: {
        instances: 8,
        concurrencyPerInstance: 10,
        serviceTimeMs: 40,
        queueLimit: 3_000,
        costPerInstanceMo: 250,
        latencyVarianceMultiplier: 1.5,
        indexingLagS: 1,
      },
    },
  ],
  edges: [
    { id: 'e1', from: 'clients', to: 'app', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'app', to: 'cache', classIds: ['suggest'], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e3', from: 'cache', to: 'search', classIds: ['suggest'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 2000 },
    { id: 'e4', from: 'app', to: 'search', classIds: ['index'], callsPerRequest: 1, fanout: 'sequential' },
  ],
}

/** Naive autocomplete: every keystroke hits the search index directly. */
export const searchNaive: DesignGraph = {
  nodes: [
    { id: 'clients', kind: 'source', label: 'Typers', params: { classIds: [] } },
    {
      id: 'app',
      kind: 'service',
      label: 'Suggest API',
      params: { instances: 5, concurrencyPerInstance: 40, serviceTimeMs: 3, queueLimit: 20_000, costPerInstanceMo: 90 },
    },
    {
      id: 'search',
      kind: 'search',
      label: 'Search index',
      params: {
        instances: 8,
        concurrencyPerInstance: 10,
        serviceTimeMs: 40,
        queueLimit: 3_000,
        costPerInstanceMo: 250,
        latencyVarianceMultiplier: 1.5,
        indexingLagS: 1,
      },
    },
  ],
  edges: [
    { id: 'e1', from: 'clients', to: 'app', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'app', to: 'search', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
  ],
}

/** Chat fan-out: enough gateway headroom that losing half the fleet still fits every connection. */
export const chatReference: DesignGraph = {
  nodes: [
    { id: 'clients', kind: 'source', label: 'Chat clients', params: { classIds: [] } },
    {
      id: 'ws',
      kind: 'wsgateway',
      label: 'WS gateway',
      params: {
        instances: 6,
        maxConnsPerInstance: 20_000,
        msgsPerSecPerConn: 0.4,
        serviceTimeMs: 2,
        reconnectWindowS: 15,
        avgSessionS: 150,
        costPerInstanceMo: 90,
      },
    },
    {
      id: 'app',
      kind: 'service',
      label: 'Message service',
      params: { instances: 6, concurrencyPerInstance: 40, serviceTimeMs: 4, queueLimit: 20_000, costPerInstanceMo: 90 },
    },
    {
      id: 'kv',
      kind: 'nosql',
      label: 'Message store',
      params: {
        shards: 6,
        replicationFactor: 2,
        perShardRps: 2_000,
        serviceTimeMs: 2,
        queueLimit: 3_000,
        hotShardFraction: 0.25,
        quorumLatencyMultiplier: 1,
        costPerShardMo: 150,
      },
    },
  ],
  edges: [
    { id: 'e1', from: 'clients', to: 'ws', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'ws', to: 'app', classIds: ['message'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 2000 },
    { id: 'e3', from: 'app', to: 'kv', classIds: ['message'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 1000 },
  ],
}

/** Naive chat: fleet sized for steady state only — half of it dying strands connections. */
export const chatNaive: DesignGraph = {
  nodes: [
    { id: 'clients', kind: 'source', label: 'Chat clients', params: { classIds: [] } },
    {
      id: 'ws',
      kind: 'wsgateway',
      label: 'WS gateway',
      params: {
        instances: 3,
        maxConnsPerInstance: 20_000,
        msgsPerSecPerConn: 0.4,
        serviceTimeMs: 2,
        reconnectWindowS: 15,
        avgSessionS: 150,
        costPerInstanceMo: 90,
      },
    },
    {
      id: 'app',
      kind: 'service',
      label: 'Message service',
      params: { instances: 6, concurrencyPerInstance: 40, serviceTimeMs: 4, queueLimit: 20_000, costPerInstanceMo: 90 },
    },
    {
      id: 'kv',
      kind: 'nosql',
      label: 'Message store',
      params: {
        shards: 6,
        replicationFactor: 2,
        perShardRps: 2_000,
        serviceTimeMs: 2,
        queueLimit: 3_000,
        hotShardFraction: 0.25,
        quorumLatencyMultiplier: 1,
        costPerShardMo: 150,
      },
    },
  ],
  edges: [
    { id: 'e1', from: 'clients', to: 'ws', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'ws', to: 'app', classIds: ['message'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 2000 },
    { id: 'e3', from: 'app', to: 'kv', classIds: ['message'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 1000 },
  ],
}

/** Naive flash sale: checkout hits the DB synchronously; no queue at all. */
export const flashSaleNaive: DesignGraph = {
  nodes: [
    { id: 'clients', kind: 'source', label: 'Shoppers', params: { classIds: [] } },
    {
      id: 'web',
      kind: 'service',
      label: 'Storefront',
      params: { instances: 6, concurrencyPerInstance: 40, serviceTimeMs: 8, queueLimit: 20_000, costPerInstanceMo: 90 },
    },
    {
      id: 'db',
      kind: 'sql',
      label: 'DB',
      params: {
        replicas: 0,
        readsFromReplicas: 0,
        connectionPool: 40,
        serviceTimeMs: 4,
        queueLimit: 2_000,
        failoverS: 30,
        costPerNodeMo: 500,
      },
    },
  ],
  edges: [
    { id: 'e1', from: 'clients', to: 'web', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'web', to: 'db', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
  ],
}
