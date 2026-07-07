import type { DesignGraph } from '../../src/engine/types'

/**
 * Reference/naive designs for the second wave of built-in problems
 * (news-feed, push-notifications, checkout-payments, global-api).
 */

/** News feed: posts publish to a topic; fan-out + indexing are independent subscriptions. */
export const newsFeedReference: DesignGraph = {
  nodes: [
    { id: 'clients', kind: 'source', label: 'Clients', params: { classIds: [] } },
    {
      id: 'lb',
      kind: 'lb',
      label: 'Load balancer',
      params: { maxRps: 60_000, latencyMs: 1, healthCheckIntervalS: 5, instances: 2, costPerInstanceMo: 40 },
    },
    {
      id: 'api',
      kind: 'service',
      label: 'Feed API',
      params: {
        instances: 10,
        concurrencyPerInstance: 50,
        serviceTimeMs: 3,
        queueLimit: 30_000,
        costPerInstanceMo: 80,
        autoscale: { targetUtil: 0.6, min: 8, max: 30, scaleUpDelayS: 15, scaleDownDelayS: 120 },
      },
    },
    {
      id: 'cache',
      kind: 'cache',
      label: 'Feed cache',
      params: {
        instances: 4,
        concurrencyPerInstance: 200,
        serviceTimeMs: 0.5,
        queueLimit: 60_000,
        costPerInstanceMo: 120,
        hitRatio: 0.95,
        warmupS: 30,
        requestCoalescing: true,
        hotKeySkew: 0.6,
      },
    },
    {
      id: 'feedstore',
      kind: 'nosql',
      label: 'Feed store',
      params: {
        shards: 8,
        replicationFactor: 2,
        perShardRps: 7_000,
        serviceTimeMs: 2,
        queueLimit: 8_000,
        hotShardFraction: 0.2,
        quorumLatencyMultiplier: 1.3,
        costPerShardMo: 400,
      },
    },
    {
      id: 'topic',
      kind: 'pubsub',
      label: 'Post topic',
      role: 'fanout',
      params: {
        partitions: 32,
        consumersPerSub: 40,
        consumerServiceTimeMs: 2,
        ackLatencyMs: 3,
        maxLagS: 45,
        retentionGB: 200,
        persistent: true,
        costPerConsumerMo: 60,
        costBaseMo: 400,
        autoscale: { targetUtil: 0.7, min: 30, max: 80, scaleUpDelayS: 15, scaleDownDelayS: 120 },
      },
    },
    {
      id: 'fanout',
      kind: 'streamproc',
      label: 'Fan-out workers',
      params: {
        workers: 30,
        perEventMs: 1,
        windowS: 1,
        stateGB: 50,
        queueLimit: 200_000,
        costPerWorkerMo: 70,
        autoscale: { targetUtil: 0.7, min: 20, max: 60, scaleUpDelayS: 15, scaleDownDelayS: 120 },
      },
    },
    {
      id: 'indexer',
      kind: 'search',
      label: 'Search indexer',
      params: {
        instances: 2,
        concurrencyPerInstance: 20,
        serviceTimeMs: 8,
        queueLimit: 10_000,
        costPerInstanceMo: 150,
        latencyVarianceMultiplier: 3,
        indexingLagS: 5,
      },
    },
  ],
  edges: [
    { id: 'e1', from: 'clients', to: 'lb', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'lb', to: 'api', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e3', from: 'api', to: 'cache', classIds: ['feed'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 500 },
    { id: 'e4', from: 'cache', to: 'feedstore', classIds: ['feed'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 800 },
    { id: 'e5', from: 'api', to: 'topic', classIds: ['post'], callsPerRequest: 1, fanout: 'sequential' },
    // Each subscription gets the FULL post stream. The fan-out subscription does
    // ~25 units of work per post (one feed write per follower).
    { id: 'e6', from: 'topic', to: 'fanout', classIds: ['post'], callsPerRequest: 25, fanout: 'sequential' },
    { id: 'e7', from: 'topic', to: 'indexer', classIds: ['post'], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e8', from: 'fanout', to: 'feedstore', classIds: ['post'], callsPerRequest: 1, fanout: 'sequential' },
  ],
}

/** Naive feed: point-to-point queue with a fixed consumer pool; amplification enqueued upstream. */
export const newsFeedNaive: DesignGraph = {
  nodes: [
    { id: 'clients', kind: 'source', label: 'Clients', params: { classIds: [] } },
    {
      id: 'lb',
      kind: 'lb',
      label: 'Load balancer',
      params: { maxRps: 60_000, latencyMs: 1, healthCheckIntervalS: 5, instances: 2, costPerInstanceMo: 40 },
    },
    {
      id: 'api',
      kind: 'service',
      label: 'Feed API',
      params: {
        instances: 10,
        concurrencyPerInstance: 50,
        serviceTimeMs: 3,
        queueLimit: 30_000,
        costPerInstanceMo: 80,
        autoscale: { targetUtil: 0.6, min: 8, max: 30, scaleUpDelayS: 15, scaleDownDelayS: 120 },
      },
    },
    {
      id: 'cache',
      kind: 'cache',
      label: 'Feed cache',
      params: {
        instances: 4,
        concurrencyPerInstance: 200,
        serviceTimeMs: 0.5,
        queueLimit: 60_000,
        costPerInstanceMo: 120,
        hitRatio: 0.95,
        warmupS: 30,
        requestCoalescing: true,
        hotKeySkew: 0.6,
      },
    },
    {
      id: 'feedstore',
      kind: 'nosql',
      label: 'Feed store',
      params: {
        shards: 8,
        replicationFactor: 2,
        perShardRps: 7_000,
        serviceTimeMs: 2,
        queueLimit: 8_000,
        hotShardFraction: 0.2,
        quorumLatencyMultiplier: 1.3,
        costPerShardMo: 400,
      },
    },
    {
      id: 'fanq',
      kind: 'queue',
      label: 'Fan-out queue',
      role: 'fanout',
      params: {
        maxDepth: 3_000_000,
        ackLatencyMs: 3,
        consumers: 20,
        consumerServiceTimeMs: 2,
        consumerConcurrency: 1,
        redelivery: { maxAttempts: 3, backoffMs: 1000 },
        dlq: true,
        backpressure: 'block',
        costPerConsumerMo: 60,
        costBaseMo: 300,
      },
    },
    {
      id: 'fanout',
      kind: 'streamproc',
      label: 'Fan-out workers',
      params: {
        workers: 30,
        perEventMs: 1,
        windowS: 1,
        stateGB: 50,
        queueLimit: 200_000,
        costPerWorkerMo: 70,
      },
    },
  ],
  edges: [
    { id: 'e1', from: 'clients', to: 'lb', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'lb', to: 'api', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e3', from: 'api', to: 'cache', classIds: ['feed'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 500 },
    { id: 'e4', from: 'cache', to: 'feedstore', classIds: ['feed'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 800 },
    // The API expands each post into ~25 follower-feed jobs before enqueueing.
    { id: 'e5', from: 'api', to: 'fanq', classIds: ['post'], callsPerRequest: 25, fanout: 'sequential' },
    { id: 'e6', from: 'fanq', to: 'fanout', classIds: ['post'], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e7', from: 'fanout', to: 'feedstore', classIds: ['post'], callsPerRequest: 1, fanout: 'sequential' },
  ],
}

/** Push pipeline: queue with idempotency keys, drain under the provider's limit. */
export const pushReference: DesignGraph = {
  nodes: [
    { id: 'clients', kind: 'source', label: 'App backends', params: { classIds: [] } },
    {
      id: 'api',
      kind: 'service',
      label: 'Notification API',
      params: { instances: 4, concurrencyPerInstance: 40, serviceTimeMs: 2, queueLimit: 30_000, costPerInstanceMo: 80 },
    },
    {
      id: 'digest',
      kind: 'scheduler',
      label: 'Digest cron',
      params: { classId: 'push', everyS: 180, burstRps: 12_000, burstDurationS: 20 },
    },
    {
      id: 'sendq',
      kind: 'queue',
      label: 'Send queue',
      role: 'push',
      params: {
        maxDepth: 2_000_000,
        ackLatencyMs: 2,
        consumers: 60,
        consumerServiceTimeMs: 8,
        consumerConcurrency: 1,
        redelivery: { maxAttempts: 3, backoffMs: 2000 },
        dlq: true,
        backpressure: 'block',
        persistent: true,
        idempotency: 'keys',
        dedupCheckMs: 2,
        costPerConsumerMo: 50,
        costBaseMo: 300,
        autoscale: { targetUtil: 0.7, min: 50, max: 85, scaleUpDelayS: 15, scaleDownDelayS: 120 },
      },
    },
    {
      id: 'apns',
      kind: 'thirdparty',
      label: 'Push provider',
      params: { baseLatencyMs: 90, jitterMs: 40, errorPct: 0.5, rateLimitRps: 9_000, usdPerMillionReq: 0.3 },
    },
  ],
  edges: [
    { id: 'e1', from: 'clients', to: 'api', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'api', to: 'sendq', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e3', from: 'digest', to: 'sendq', classIds: ['push'], callsPerRequest: 1, fanout: 'sequential' },
    {
      id: 'e4',
      from: 'sendq',
      to: 'apns',
      classIds: [],
      callsPerRequest: 1,
      fanout: 'sequential',
      timeoutMs: 800,
      retry: { maxAttempts: 3, backoffMs: 2000 },
      breaker: { errorThreshold: 0.5, openDurationS: 20, probeRate: 0.1 },
    },
  ],
}

/** Naive push: no idempotency, consumer pool blasting past the provider's rate limit. */
export const pushNaive: DesignGraph = {
  nodes: [
    { id: 'clients', kind: 'source', label: 'App backends', params: { classIds: [] } },
    {
      id: 'api',
      kind: 'service',
      label: 'Notification API',
      params: { instances: 4, concurrencyPerInstance: 40, serviceTimeMs: 2, queueLimit: 30_000, costPerInstanceMo: 80 },
    },
    {
      id: 'digest',
      kind: 'scheduler',
      label: 'Digest cron',
      params: { classId: 'push', everyS: 180, burstRps: 12_000, burstDurationS: 20 },
    },
    {
      id: 'sendq',
      kind: 'queue',
      label: 'Send queue',
      role: 'push',
      params: {
        maxDepth: 2_000_000,
        ackLatencyMs: 2,
        consumers: 95,
        consumerServiceTimeMs: 8,
        consumerConcurrency: 1,
        redelivery: { maxAttempts: 3, backoffMs: 2000 },
        dlq: true,
        backpressure: 'block',
        persistent: true,
        costPerConsumerMo: 50,
        costBaseMo: 300,
      },
    },
    {
      id: 'apns',
      kind: 'thirdparty',
      label: 'Push provider',
      params: { baseLatencyMs: 90, jitterMs: 40, errorPct: 0.5, rateLimitRps: 9_000, usdPerMillionReq: 0.3 },
    },
  ],
  edges: [
    { id: 'e1', from: 'clients', to: 'api', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'api', to: 'sendq', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e3', from: 'digest', to: 'sendq', classIds: ['push'], callsPerRequest: 1, fanout: 'sequential' },
    {
      id: 'e4',
      from: 'sendq',
      to: 'apns',
      classIds: [],
      callsPerRequest: 1,
      fanout: 'sequential',
      timeoutMs: 300,
      retry: { maxAttempts: 3, backoffMs: 2000 },
      breaker: { errorThreshold: 0.5, openDurationS: 20, probeRate: 0.1 },
    },
  ],
}

/** Checkout: browse cached; orders buffered in an idempotent queue, charged + stored by consumers. */
export const checkoutReference: DesignGraph = {
  nodes: [
    { id: 'clients', kind: 'source', label: 'Shoppers', params: { classIds: [] } },
    {
      id: 'lb',
      kind: 'lb',
      label: 'Load balancer',
      params: { maxRps: 40_000, latencyMs: 1, healthCheckIntervalS: 5, instances: 2, costPerInstanceMo: 40 },
    },
    {
      id: 'web',
      kind: 'service',
      label: 'Storefront',
      params: {
        instances: 8,
        concurrencyPerInstance: 50,
        serviceTimeMs: 3,
        queueLimit: 20_000,
        costPerInstanceMo: 80,
        autoscale: { targetUtil: 0.6, min: 6, max: 20, scaleUpDelayS: 15, scaleDownDelayS: 120 },
      },
    },
    {
      id: 'cache',
      kind: 'cache',
      label: 'Catalog cache',
      params: {
        instances: 3,
        concurrencyPerInstance: 200,
        serviceTimeMs: 0.5,
        queueLimit: 50_000,
        costPerInstanceMo: 120,
        hitRatio: 0.95,
        warmupS: 30,
        requestCoalescing: true,
        hotKeySkew: 0.6,
      },
    },
    {
      id: 'catalog',
      kind: 'sql',
      label: 'Catalog DB',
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
    {
      id: 'orderq',
      kind: 'queue',
      label: 'Order queue',
      role: 'orders',
      params: {
        maxDepth: 300_000,
        ackLatencyMs: 3,
        consumers: 12,
        consumerServiceTimeMs: 25,
        consumerConcurrency: 2,
        redelivery: { maxAttempts: 3, backoffMs: 2000 },
        dlq: true,
        backpressure: 'block',
        persistent: true,
        idempotency: 'keys',
        dedupCheckMs: 2,
        costPerConsumerMo: 50,
        costBaseMo: 200,
        autoscale: { targetUtil: 0.6, min: 10, max: 30, scaleUpDelayS: 15, scaleDownDelayS: 120 },
      },
    },
    {
      id: 'psp',
      kind: 'thirdparty',
      label: 'Payment provider',
      params: { baseLatencyMs: 250, jitterMs: 90, errorPct: 1, rateLimitRps: 2_000, usdPerMillionReq: 10 },
    },
    {
      id: 'orders',
      kind: 'sql',
      label: 'Orders DB',
      params: {
        replicas: 1,
        readsFromReplicas: 0,
        connectionPool: 60,
        serviceTimeMs: 4,
        queueLimit: 3_000,
        failoverS: 30,
        costPerNodeMo: 600,
      },
    },
  ],
  edges: [
    { id: 'e1', from: 'clients', to: 'lb', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'lb', to: 'web', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e3', from: 'web', to: 'cache', classIds: ['browse'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 500 },
    { id: 'e4', from: 'cache', to: 'catalog', classIds: ['browse'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 1000 },
    { id: 'e5', from: 'web', to: 'orderq', classIds: ['checkout'], callsPerRequest: 1, fanout: 'sequential' },
    {
      id: 'e6',
      from: 'orderq',
      to: 'psp',
      classIds: ['checkout'],
      callsPerRequest: 1,
      fanout: 'sequential',
      timeoutMs: 900,
      retry: { maxAttempts: 3, backoffMs: 2000 },
    },
    { id: 'e7', from: 'orderq', to: 'orders', classIds: ['checkout'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 1000 },
  ],
}

/** Naive checkout: synchronous charge in-request, unreplicated orders, uncached browse. */
export const checkoutNaive: DesignGraph = {
  nodes: [
    { id: 'clients', kind: 'source', label: 'Shoppers', params: { classIds: [] } },
    {
      id: 'web',
      kind: 'service',
      label: 'Storefront',
      params: {
        instances: 8,
        concurrencyPerInstance: 50,
        serviceTimeMs: 3,
        queueLimit: 20_000,
        costPerInstanceMo: 80,
        autoscale: { targetUtil: 0.6, min: 6, max: 20, scaleUpDelayS: 15, scaleDownDelayS: 120 },
      },
    },
    {
      id: 'catalog',
      kind: 'sql',
      label: 'Catalog DB',
      params: {
        replicas: 1,
        readsFromReplicas: 0.9,
        connectionPool: 150,
        serviceTimeMs: 2,
        queueLimit: 5_000,
        failoverS: 20,
        costPerNodeMo: 600,
      },
    },
    {
      id: 'psp',
      kind: 'thirdparty',
      label: 'Payment provider',
      params: { baseLatencyMs: 250, jitterMs: 90, errorPct: 1, rateLimitRps: 2_000, usdPerMillionReq: 10 },
    },
    {
      id: 'orders',
      kind: 'sql',
      label: 'Orders DB',
      params: {
        replicas: 0,
        readsFromReplicas: 0,
        connectionPool: 60,
        serviceTimeMs: 4,
        queueLimit: 3_000,
        failoverS: 30,
        costPerNodeMo: 600,
      },
    },
  ],
  edges: [
    { id: 'e1', from: 'clients', to: 'web', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'web', to: 'catalog', classIds: ['browse'], callsPerRequest: 1, fanout: 'sequential' },
    {
      id: 'e3',
      from: 'web',
      to: 'psp',
      classIds: ['checkout'],
      callsPerRequest: 1,
      fanout: 'sequential',
      timeoutMs: 500,
      retry: { maxAttempts: 3, backoffMs: 200 },
    },
    { id: 'e4', from: 'web', to: 'orders', classIds: ['checkout'], callsPerRequest: 1, fanout: 'sequential' },
  ],
}


/** AZ-scoped API tier for the global-api designs. */
function mkApi(id: string, label: string, region: string, zone: string): DesignGraph['nodes'][number] {
  return {
    id,
    kind: 'service',
    label,
    region,
    zone,
    params: {
      instances: 4,
      concurrencyPerInstance: 50,
      serviceTimeMs: 3,
      queueLimit: 30_000,
      costPerInstanceMo: 80,
      autoscale: { targetUtil: 0.6, min: 3, max: 14, scaleUpDelayS: 15, scaleDownDelayS: 120 },
    },
  }
}

/** AZ-scoped regional cache for the global-api designs. */
function mkCache(id: string, label: string, region: string, zone: string): DesignGraph['nodes'][number] {
  return {
    id,
    kind: 'cache',
    label,
    region,
    zone,
    params: {
      instances: 2,
      concurrencyPerInstance: 200,
      serviceTimeMs: 0.5,
      queueLimit: 60_000,
      costPerInstanceMo: 120,
      hitRatio: 0.96,
      warmupS: 30,
      requestCoalescing: true,
      hotKeySkew: 0.5,
    },
  }
}

/** Global API: regional stacks with two AZs each; writes route to the us primary. */
export const globalApiReference: DesignGraph = {
  regions: [
    { id: 'us-east', label: 'us-east', rttMs: 90 },
    { id: 'eu-west', label: 'eu-west', rttMs: 90 },
  ],
  nodes: [
    { id: 'src-us', kind: 'source', label: 'NA users', region: 'us-east', params: { classIds: [], trafficShare: 0.6 } },
    { id: 'src-eu', kind: 'source', label: 'EU users', region: 'eu-west', params: { classIds: [], trafficShare: 0.4 } },
    {
      id: 'lb-us',
      kind: 'lb',
      label: 'Edge LB us',
      region: 'us-east',
      params: { maxRps: 60_000, latencyMs: 1, healthCheckIntervalS: 3, instances: 2, costPerInstanceMo: 40 },
    },
    {
      id: 'lb-eu',
      kind: 'lb',
      label: 'Edge LB eu',
      region: 'eu-west',
      params: { maxRps: 60_000, latencyMs: 1, healthCheckIntervalS: 3, instances: 2, costPerInstanceMo: 40 },
    },
    mkApi('api-us-a', 'API us-a', 'us-east', 'us-a'),
    mkApi('api-us-b', 'API us-b', 'us-east', 'us-b'),
    mkApi('api-eu-a', 'API eu-a', 'eu-west', 'eu-a'),
    mkApi('api-eu-b', 'API eu-b', 'eu-west', 'eu-b'),
    mkCache('cache-us-a', 'Cache us-a', 'us-east', 'us-a'),
    mkCache('cache-us-b', 'Cache us-b', 'us-east', 'us-b'),
    mkCache('cache-eu-a', 'Cache eu-a', 'eu-west', 'eu-a'),
    mkCache('cache-eu-b', 'Cache eu-b', 'eu-west', 'eu-b'),
    {
      id: 'db-us',
      kind: 'sql',
      label: 'Primary DB us',
      region: 'us-east',
      params: {
        replicas: 2,
        readsFromReplicas: 0.9,
        connectionPool: 150,
        serviceTimeMs: 3,
        queueLimit: 6_000,
        failoverS: 20,
        costPerNodeMo: 700,
      },
    },
    {
      id: 'db-eu',
      kind: 'sql',
      label: 'Read store eu',
      region: 'eu-west',
      params: {
        replicas: 1,
        readsFromReplicas: 0.9,
        connectionPool: 150,
        serviceTimeMs: 3,
        queueLimit: 6_000,
        failoverS: 20,
        costPerNodeMo: 700,
      },
    },
  ],
  edges: [
    { id: 'e1', from: 'src-us', to: 'lb-us', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'src-eu', to: 'lb-eu', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    // Each edge LB splits across its region's two AZs and fails over between them.
    { id: 'e3', from: 'lb-us', to: 'api-us-a', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e4', from: 'lb-us', to: 'api-us-b', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e5', from: 'lb-eu', to: 'api-eu-a', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e6', from: 'lb-eu', to: 'api-eu-b', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    // Reads stay regional: AZ-local cache, misses to the regional store.
    { id: 'e7', from: 'api-us-a', to: 'cache-us-a', classIds: ['read'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 500 },
    { id: 'e8', from: 'api-us-b', to: 'cache-us-b', classIds: ['read'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 500 },
    { id: 'e9', from: 'api-eu-a', to: 'cache-eu-a', classIds: ['read'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 500 },
    { id: 'e10', from: 'api-eu-b', to: 'cache-eu-b', classIds: ['read'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 500 },
    { id: 'e11', from: 'cache-us-a', to: 'db-us', classIds: ['read'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 1000 },
    { id: 'e12', from: 'cache-us-b', to: 'db-us', classIds: ['read'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 1000 },
    { id: 'e13', from: 'cache-eu-a', to: 'db-eu', classIds: ['read'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 1000 },
    { id: 'e14', from: 'cache-eu-b', to: 'db-eu', classIds: ['read'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 1000 },
    // All writes route to the primary region's database (eu pays the RTT on writes).
    { id: 'e15', from: 'api-us-a', to: 'db-us', classIds: ['write'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 2000 },
    { id: 'e16', from: 'api-us-b', to: 'db-us', classIds: ['write'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 2000 },
    { id: 'e17', from: 'api-eu-a', to: 'db-us', classIds: ['write'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 2000 },
    { id: 'e18', from: 'api-eu-b', to: 'db-us', classIds: ['write'], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 2000 },
  ],
}

/** Naive: one region serves the world; EU users pay the RTT on every request. */
export const globalApiNaive: DesignGraph = {
  regions: [
    { id: 'us-east', label: 'us-east', rttMs: 90 },
    { id: 'eu-west', label: 'eu-west', rttMs: 90 },
  ],
  nodes: [
    { id: 'src-us', kind: 'source', label: 'NA users', region: 'us-east', params: { classIds: [], trafficShare: 0.6 } },
    { id: 'src-eu', kind: 'source', label: 'EU users', region: 'eu-west', params: { classIds: [], trafficShare: 0.4 } },
    {
      id: 'lb-us',
      kind: 'lb',
      label: 'Edge LB us',
      region: 'us-east',
      params: { maxRps: 60_000, latencyMs: 1, healthCheckIntervalS: 3, instances: 2, costPerInstanceMo: 40 },
    },
    mkApi('api-us', 'API us', 'us-east', 'us-a'),
    {
      id: 'db-us',
      kind: 'sql',
      label: 'Primary DB us',
      region: 'us-east',
      params: {
        replicas: 2,
        readsFromReplicas: 0.9,
        connectionPool: 100,
        serviceTimeMs: 3,
        queueLimit: 6_000,
        failoverS: 20,
        costPerNodeMo: 700,
      },
    },
  ],
  edges: [
    { id: 'e1', from: 'src-us', to: 'lb-us', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e2', from: 'src-eu', to: 'lb-us', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e3', from: 'lb-us', to: 'api-us', classIds: [], callsPerRequest: 1, fanout: 'sequential' },
    { id: 'e4', from: 'api-us', to: 'db-us', classIds: [], callsPerRequest: 1, fanout: 'sequential', timeoutMs: 1000 },
  ],
}
