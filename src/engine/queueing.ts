/**
 * Queueing math shared by all capacity-bearing node behaviors.
 *
 * Steady-state wait uses Sakasegawa's closed-form M/M/c approximation
 * (exact M/M/1 at c=1, cheap at any c). Overload (rho >= 1) is handled by the
 * caller via explicit backlog integration — see `stepBacklog`.
 */

/** Utilization rho = lambda * S / c, unclamped (may exceed 1 in overload). */
export function utilization(lambdaRps: number, c: number, serviceS: number): number {
  if (c <= 0) return Infinity
  if (lambdaRps <= 0) return 0
  return (lambdaRps * serviceS) / c
}

/** Rho used inside the wait formula — clamped so the formula stays finite. */
const RHO_CAP = 0.995

/**
 * Sakasegawa (1977): Lq ≈ rho^(sqrt(2(c+1))) / (1 - rho), so by Little's law
 * Wq = Lq/lambda = (S/c) * rho^(sqrt(2(c+1)) - 1) / (1 - rho).
 * Reduces to the exact M/M/1 wait S*rho/(1-rho) at c=1.
 */
export function sakasegawaWaitS(lambdaRps: number, c: number, serviceS: number): number {
  if (c <= 0) return Infinity
  const rho = Math.min(utilization(lambdaRps, c, serviceS), RHO_CAP)
  if (rho <= 0) return 0
  return ((serviceS / c) * Math.pow(rho, Math.sqrt(2 * (c + 1)) - 1)) / (1 - rho)
}

export interface BacklogStep {
  /** Requests/s actually processed this tick (feeds downstream demand). */
  servedRps: number
  /** Requests/s dropped because the queue limit was exceeded. */
  droppedRps: number
  /** New backlog depth in requests. */
  backlog: number
  /** Extra wait (s) contributed by the standing backlog. */
  backlogWaitS: number
}

/**
 * Fluid backlog integration for one tick. Arrivals join the backlog; the node
 * drains at capacity; backlog past `queueLimit` overflows as drops. Works in
 * both regimes: rho < 1 drains any standing backlog, rho >= 1 grows it.
 */
export function stepBacklog(
  backlog: number,
  lambdaRps: number,
  capacityRps: number,
  queueLimit: number,
  dtS: number,
): BacklogStep {
  if (capacityRps <= 0) {
    // Dead node: nothing served, everything offered is dropped, backlog holds.
    return { servedRps: 0, droppedRps: lambdaRps, backlog, backlogWaitS: Infinity }
  }
  const offered = backlog + lambdaRps * dtS // requests wanting service this tick
  const served = Math.min(offered, capacityRps * dtS)
  let next = offered - served
  let dropped = 0
  if (next > queueLimit) {
    dropped = next - queueLimit
    next = queueLimit
  }
  return {
    servedRps: served / dtS,
    droppedRps: dropped / dtS,
    backlog: next,
    backlogWaitS: next / capacityRps,
  }
}
