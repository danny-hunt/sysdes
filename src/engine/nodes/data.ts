import type { RequestClass } from '../types'
import type { BehaviorCtx } from './behavior'

/**
 * Dataset growth & memory pressure, shared by the stateful stores
 * (sql, nosql, objectstore).
 */

/** KB durably stored by one request of this class (writes store their payload by default). */
export function storedKBPerReq(cls: RequestClass | undefined): number {
  if (!cls) return 0
  return cls.writesStoreKB ?? (cls.kind === 'write' ? cls.payloadKB : 0)
}

/**
 * Integrate this tick's served write traffic into the node's accumulated
 * dataset. Publishes `dataGB` (metric series) and `hotDataGB` (read by
 * derived-mode caches fronting this store). Call after rt.served is final.
 */
export function stepDataGB(ctx: BehaviorCtx, hotDataFraction: number): number {
  const { rt, dtS } = ctx
  let kbps = 0
  for (const [classId, served] of rt.served) kbps += served * storedKBPerReq(ctx.classes.get(classId))
  const dataGB = (rt.state['dataGB'] ?? 0) + (kbps * dtS) / 1e6
  rt.state['dataGB'] = dataGB
  rt.state['hotDataGB'] = dataGB * hotDataFraction
  rt.state['metric:dataGB'] = dataGB
  return dataGB
}

/** Blended read-vs-disk slowdown once the hot set no longer fits in memory. */
export const MISS_PENALTY = 3

/**
 * Service-time multiplier from memory pressure:
 *   fitRatio = min(1, memoryGB / hotDataGB); mult = 1 + MISS_PENALTY x (1 - fitRatio)
 * The un-fitting fraction of the hot set is served from disk at a blended
 * ~4x cost. memoryGB unset/0 = pressure not modeled (multiplier 1).
 */
export function memoryPressureMult(totalMemoryGB: number | undefined, hotDataGB: number): number {
  if (!totalMemoryGB || totalMemoryGB <= 0 || hotDataGB <= 0) return 1
  const fitRatio = Math.min(1, totalMemoryGB / hotDataGB)
  return 1 + MISS_PENALTY * (1 - fitRatio)
}
