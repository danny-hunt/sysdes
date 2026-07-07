import { bernoulliDist, maxDists, sumDists, type Dist } from '../dist'
import type { ComposeChild } from './behavior'

/**
 * Default latency composition for call-out nodes: local sojourn, plus the sum
 * of sequential downstream calls (weighted by callsPerRequest), plus the max
 * over the parallel fan-out group. Edges with probability < 1 are conditional:
 * the (1-p) share of requests never pays that path, so the stage composes as
 * a Bernoulli mixture rather than a plain sum.
 */
export function composeDefault(local: Dist, children: ComposeChild[]): Dist {
  if (children.length === 0) return local
  let mean = local.mean
  let variance = local.variance
  const parallel: Dist[] = []
  for (const { edge, dist } of children) {
    const p = Math.min(Math.max(edge.probability ?? 1, 0), 1)
    if (p <= 0) continue
    const stage: Dist =
      edge.callsPerRequest === 1 ? dist : sumDists([{ d: dist, weight: edge.callsPerRequest }])
    if (edge.fanout === 'parallel') {
      parallel.push(bernoulliDist(stage, p))
    } else {
      const b = bernoulliDist(stage, p)
      mean += b.mean
      variance += b.variance
    }
  }
  if (parallel.length > 0) {
    const par = parallel.length === 1 ? parallel[0]! : maxDists(parallel)
    mean += par.mean
    variance += par.variance
  }
  return { mean, variance }
}
