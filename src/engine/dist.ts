/**
 * Latency distributions as (mean, variance) pairs, interpreted as lognormal
 * when percentiles or CDF values are needed. Lognormal is right-skewed like
 * real latency and has closed forms for both directions, which the retry math
 * needs every tick.
 */

export interface Dist {
  mean: number
  variance: number
}

export const ZERO_DIST: Dist = { mean: 0, variance: 0 }
const EPS = 1e-9

export function isZero(d: Dist): boolean {
  return d.mean <= EPS
}

/** Moment-match a lognormal: returns mu/sigma of ln X. */
export function lognormalParams(d: Dist): { mu: number; sigma: number } {
  const m = Math.max(d.mean, EPS)
  const sigma2 = Math.log(1 + Math.max(d.variance, 0) / (m * m))
  return { mu: Math.log(m) - sigma2 / 2, sigma: Math.sqrt(sigma2) }
}

/** Standard normal CDF via Abramowitz & Stegun 7.1.26 erf approximation. */
export function phi(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z))
  const poly =
    t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))))
  const tail = Math.exp((-z * z) / 2) * 0.3989422804014327 * poly
  return z >= 0 ? 1 - tail : tail
}

/** Inverse standard normal CDF (Acklam's approximation). */
export function probit(p: number): number {
  if (p <= 0) return -Infinity
  if (p >= 1) return Infinity
  const a = [-39.6968302866538, 220.946098424521, -275.928510446969, 138.357751867269, -30.6647980661472, 2.50662827745924]
  const b = [-54.4760987982241, 161.585836858041, -155.698979859887, 66.8013118877197, -13.2806815528857]
  const c = [-0.00778489400243029, -0.322396458041136, -2.40075827716184, -2.54973253934373, 4.37466414146497, 2.93816398269878]
  const d = [0.00778469570904146, 0.32246712907004, 2.445134137143, 3.75440866190742]
  const pLow = 0.02425
  let q: number, r: number
  if (p < pLow) {
    q = Math.sqrt(-2 * Math.log(p))
    return (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) /
      ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1)
  }
  if (p <= 1 - pLow) {
    q = p - 0.5
    r = q * q
    return ((((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q) /
      (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1)
  }
  q = Math.sqrt(-2 * Math.log(1 - p))
  return -(((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) /
    ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1)
}

/** Value at quantile q (0..1) of the lognormal fit. */
export function percentile(d: Dist, q: number): number {
  if (isZero(d)) return 0
  if (d.variance <= EPS) return d.mean
  const { mu, sigma } = lognormalParams(d)
  return Math.exp(mu + sigma * probit(q))
}

/** P(X <= x) under the lognormal fit. */
export function cdf(d: Dist, x: number): number {
  if (x <= 0) return 0
  if (isZero(d)) return 1
  if (d.variance <= EPS) return x >= d.mean ? 1 : 0
  const { mu, sigma } = lognormalParams(d)
  return phi((Math.log(x) - mu) / sigma)
}

/**
 * Sequential composition: total = sum of `weight` independent draws of each
 * part (Fenton–Wilkinson style moment addition). Fractional weights model
 * expected call counts.
 */
export function sumDists(parts: { d: Dist; weight: number }[]): Dist {
  let mean = 0
  let variance = 0
  for (const { d, weight } of parts) {
    if (weight <= 0) continue
    mean += weight * d.mean
    variance += weight * d.variance
  }
  return { mean, variance }
}

/** Probabilistic mixture (e.g. cache hit vs miss paths). Probs should sum to ~1. */
export function mixDists(parts: { d: Dist; prob: number }[]): Dist {
  let total = 0
  for (const p of parts) total += Math.max(p.prob, 0)
  if (total <= EPS) return ZERO_DIST
  let mean = 0
  let e2 = 0
  for (const { d, prob } of parts) {
    const w = Math.max(prob, 0) / total
    mean += w * d.mean
    e2 += w * (d.variance + d.mean * d.mean)
  }
  return { mean, variance: Math.max(e2 - mean * mean, 0) }
}

/**
 * Parallel fan-out: distribution of max(X_1..X_n) for independent lognormals.
 * P(max <= x) = prod CDF_i(x); we solve for p50 and p99 by bisection, then
 * refit a lognormal from those two quantiles.
 */
export function maxDists(dists: Dist[]): Dist {
  const live = dists.filter((d) => !isZero(d))
  if (live.length === 0) return ZERO_DIST
  if (live.length === 1) return live[0]!

  const productCdf = (x: number): number => {
    let p = 1
    for (const d of live) p *= cdf(d, x)
    return p
  }
  const solve = (q: number): number => {
    let hi = 0
    for (const d of live) hi = Math.max(hi, percentile(d, 0.9999))
    hi = hi * 2 + EPS
    let lo = 0
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2
      if (productCdf(mid) < q) lo = mid
      else hi = mid
    }
    return (lo + hi) / 2
  }

  const p50 = solve(0.5)
  const p99 = solve(0.99)
  // ln p50 = mu; ln p99 = mu + 2.3263 sigma
  const mu = Math.log(Math.max(p50, EPS))
  const sigma = Math.max((Math.log(Math.max(p99, EPS)) - mu) / 2.3263478740408408, 0)
  const mean = Math.exp(mu + (sigma * sigma) / 2)
  const variance = (Math.exp(sigma * sigma) - 1) * mean * mean
  return { mean, variance }
}

/**
 * Distribution of "with probability p pay a draw of d, else pay 0"
 * (conditional edges). Bernoulli-mixture moments: E = p·m, Var = p·v + p(1−p)m².
 */
export function bernoulliDist(d: Dist, p: number): Dist {
  const prob = Math.min(Math.max(p, 0), 1)
  if (prob >= 1) return d
  if (prob <= 0) return ZERO_DIST
  return {
    mean: prob * d.mean,
    variance: prob * d.variance + prob * (1 - prob) * d.mean * d.mean,
  }
}

/** Exponential-tail sojourn assumption used by queueing nodes: var = mean^2. */
export function exponentialDist(meanS: number): Dist {
  return { mean: meanS, variance: meanS * meanS }
}

/** A fixed, deterministic delay. */
export function constantDist(meanS: number): Dist {
  return { mean: meanS, variance: 0 }
}
