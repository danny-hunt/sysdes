import type { NodeKind } from '../types'
import { authBehavior } from './auth'
import type { NodeBehavior } from './behavior'
import { cacheBehavior } from './cache'
import { cdnBehavior } from './cdn'
import { gatewayBehavior } from './gateway'
import { lbBehavior } from './lb'
import { nosqlBehavior } from './nosql'
import { objectStoreBehavior } from './objectstore'
import { pubsubBehavior } from './pubsub'
import { queueBehavior } from './queue'
import { schedulerBehavior } from './scheduler'
import { searchBehavior } from './search'
import { serviceBehavior } from './service'
import { sourceBehavior } from './source'
import { sqlBehavior } from './sql'
import { streamProcBehavior } from './streamproc'
import { thirdPartyBehavior } from './thirdparty'
import { wsGatewayBehavior } from './wsgateway'

export const behaviors: Record<NodeKind, NodeBehavior> = {
  source: sourceBehavior,
  cdn: cdnBehavior,
  lb: lbBehavior,
  gateway: gatewayBehavior,
  service: serviceBehavior,
  cache: cacheBehavior,
  queue: queueBehavior,
  sql: sqlBehavior,
  nosql: nosqlBehavior,
  objectstore: objectStoreBehavior,
  search: searchBehavior,
  wsgateway: wsGatewayBehavior,
  pubsub: pubsubBehavior,
  thirdparty: thirdPartyBehavior,
  auth: authBehavior,
  scheduler: schedulerBehavior,
  streamproc: streamProcBehavior,
}

export function behaviorFor(kind: NodeKind): NodeBehavior {
  const b = behaviors[kind]
  if (!b) throw new Error(`no simulation behavior registered for node kind "${kind}"`)
  return b
}
