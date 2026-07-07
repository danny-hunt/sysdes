/**
 * Dense per-tick metric storage. Problems have a fixed duration, so each
 * series is a flat Float32Array sized to the full run — scrubbing is pure
 * playback of these buffers, and worker snapshots are incremental slices.
 */

export class MetricsStore {
  readonly totalTicks: number
  private readonly index = new Map<string, number>()
  private readonly buffers: Float32Array[] = []

  constructor(totalTicks: number) {
    this.totalTicks = totalTicks
  }

  /** Register a series (idempotent); returns its index for fast writes. */
  register(name: string): number {
    const existing = this.index.get(name)
    if (existing !== undefined) return existing
    const idx = this.buffers.length
    this.index.set(name, idx)
    this.buffers.push(new Float32Array(this.totalTicks))
    return idx
  }

  write(seriesIdx: number, tick: number, value: number): void {
    const buf = this.buffers[seriesIdx]
    if (buf && tick >= 0 && tick < this.totalTicks) buf[tick] = value
  }

  /** Accumulate into a cell (for series summed from several contributors). */
  add(seriesIdx: number, tick: number, value: number): void {
    const buf = this.buffers[seriesIdx]
    if (buf && tick >= 0 && tick < this.totalTicks) buf[tick] = (buf[tick] ?? 0) + value
  }

  get(name: string): Float32Array | undefined {
    const idx = this.index.get(name)
    return idx === undefined ? undefined : this.buffers[idx]
  }

  at(name: string, tick: number): number {
    return this.get(name)?.[tick] ?? 0
  }

  names(): string[] {
    return [...this.index.keys()]
  }

  get seriesCount(): number {
    return this.buffers.length
  }

  /**
   * Pack ticks [fromTick, toTick) of every series into one transferable
   * buffer: series-major float32, `seriesCount * (toTick - fromTick)` cells.
   * The series order matches `names()` (registration order), which the UI
   * receives once at init.
   */
  encodeChunk(fromTick: number, toTick: number): ArrayBuffer {
    const ticks = Math.max(toTick - fromTick, 0)
    const out = new Float32Array(this.buffers.length * ticks)
    for (let s = 0; s < this.buffers.length; s++) {
      const src = this.buffers[s]!
      out.set(src.subarray(fromTick, toTick), s * ticks)
    }
    return out.buffer
  }
}
