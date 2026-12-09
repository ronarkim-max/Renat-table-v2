/**
 * Speaker protection at the device boundary (audio thread). The work is not changed: what is computed
 * stays as it is (render, WAV export); only what reaches the speakers is guarded.
 *
 * - A sample that is not a finite number becomes 0 (one NaN would otherwise poison the device output).
 * - Samples are clipped to ±1 (what a device can play anyway; counted so the page can say so).
 * - A runaway signal — a non-finite sample, or |x| above `tripAt` (default 4, i.e. +12 dB over full
 *   scale: a feedback loop with gain ≥ 1 gets there within milliseconds) — trips the guard: from that
 *   sample on the output is silent until a person turns the sound on again (`reset`).
 *
 * No allocation in `process` (it runs in the realtime callback).
 */
export interface GuardReport { tripped: boolean; reason: 'non-finite' | 'over' | null; peak: number; clipped: number; nonFinite: number }

export class OutputGuard {
  tripped = false
  reason: GuardReport['reason'] = null
  peak = 0 // largest |x| seen (finite samples) since reset
  clipped = 0
  nonFinite = 0
  /** largest |x| (before clipping) since the last takeRecent(): a level meter */
  recent = 0
  takeRecent(): number { const r = this.recent; this.recent = 0; return r }
  readonly tripAt: number
  constructor(tripAt = 4) { this.tripAt = tripAt }
  reset() { this.tripped = false; this.reason = null; this.peak = 0; this.clipped = 0; this.nonFinite = 0 }
  /** Guard `n` frames of every channel in place. Returns true if the guard tripped during this call. */
  process(chs: ArrayLike<Float32Array | Float64Array>, n: number): boolean {
    const was = this.tripped
    for (let c = 0; c < chs.length; c++) {
      const x = chs[c]!
      for (let i = 0; i < n; i++) {
        if (this.tripped) { x[i] = 0; continue }
        const v = x[i]!
        if (!Number.isFinite(v)) { this.nonFinite++; this.trip('non-finite'); x[i] = 0; continue }
        const a = v < 0 ? -v : v
        if (a > this.peak) this.peak = a
        if (a > this.recent) this.recent = a
        if (a > this.tripAt) { this.trip('over'); x[i] = 0; continue }
        if (a > 1) { this.clipped++; x[i] = v < 0 ? -1 : 1 }
      }
    }
    // a trip in a later channel silences the earlier channels of the same callback too
    if (this.tripped && !was) for (let c = 0; c < chs.length; c++) chs[c]!.fill(0, 0, n)
    return this.tripped && !was
  }
  private trip(r: 'non-finite' | 'over') { this.tripped = true; this.reason = r }
  report(): GuardReport { return { tripped: this.tripped, reason: this.reason, peak: this.peak, clipped: this.clipped, nonFinite: this.nonFinite } }
}
