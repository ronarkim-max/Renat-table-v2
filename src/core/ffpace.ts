/**
 * How much silent fast-forward (a seek, a repeat's first approach) the audio thread does per callback.
 * `rate` is blocks per callback and may be below 1: then some callbacks do none (credit carries over),
 * so a work that already fills most of the callback still seeks, only slower, and never starves the
 * device. Starts low (slow start) and grows while callbacks stay well within `share` of their period;
 * shrinks when they do not, and halves at once after a single callback that overran its period.
 * Allocation-free; the clock is the caller's (the worklet has only Date.now: 1 ms steps, so decisions
 * use the average of 16 callbacks).
 */
export class FfPacer {
  rate = 0.5
  share = 0.35
  private credit = 0
  private sum = 0
  private calls = 0
  /** A new fast-forward begins: start from half the last rate (at least 0.5 block per callback). */
  start(): void { this.rate = Math.max(0.5, this.rate * 0.5); this.credit = 0; this.sum = 0; this.calls = 0 }
  /** Whole blocks to run in this callback. */
  blocks(): number {
    this.credit += this.rate
    const b = Math.floor(this.credit)
    this.credit -= b
    return b
  }
  /** After the callback: it took `ms` of a `period` ms callback. */
  after(ms: number, period: number): void {
    if (ms > period) { this.rate = Math.max(1 / 16, this.rate * 0.5); this.credit = 0; this.sum = 0; this.calls = 0; return }
    this.sum += ms
    if (++this.calls < 16) return
    const per = this.sum / 16, budget = period * this.share
    if (per > budget) this.rate = Math.max(1 / 16, this.rate * 0.6)
    else if (per < budget * 0.5) this.rate = Math.min(1024, Math.max(this.rate * 1.5, this.rate + 0.25))
    this.sum = 0; this.calls = 0
  }
}
