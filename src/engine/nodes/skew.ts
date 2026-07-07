/**
 * Hot-shard traffic split shared by the sharded stores (nosql, sql). Both
 * model a sharded tier as two aggregate queues: the hottest shard and the
 * remaining shards pooled — under skew the hot shard drags the tail, which is
 * why N shards are not Nx capacity.
 */

/** Clamp a configured hot-shard fraction to at least the uniform share. */
export function clampedHotFraction(shards: number, hotFraction: number): number {
  return Math.max(hotFraction, 1 / Math.max(shards, 1))
}

/**
 * Hot-shard fraction from shard-key quality: skew 0 = uniform (1/shards),
 * skew 1 = pathological (everything on one shard).
 */
export function skewedHotFraction(shards: number, skew: number): number {
  const n = Math.max(shards, 1)
  const s = Math.min(Math.max(skew, 0), 1)
  return 1 / n + s * (1 - 1 / n)
}
