/**
 * The plan swap logic of the audio worklet, kept free of browser APIs so it is tested in Node exactly as
 * it runs: a new plan replaces the playing graph now (continuing its state), at the next boundary that is
 * a multiple of `every` frames, or at the first control sample after a rising edge of a gate in the
 * playing graph (`edge`, e.g. a bar clock: follows the tempo however it moves): exactly where the control
 * sample after the one that rose is due, so the swap point depends on the work, not on the callback size. Preparation happens in
 * set() (message handler); process() only copies numbers at the swap. A newer plan replaces a waiting one.
 */
import { RtGraph, type AdoptPlan } from './rtgraph.ts'

export type SwapResult = { kind: 'now'; carried: { nodes: number; rings: number } } | { kind: 'fresh' } | { kind: 'scheduled'; at: number } | { kind: 'armed'; node: string; port: string } | { kind: 'held' } | { kind: 'error'; message: string }
export type SwapWhen = { every?: number; edge?: { node: string; port: string }; at?: number }

export class LiveGraph {
  g: RtGraph | null = null
  pending: { left: number; edge: boolean; held?: boolean; next: RtGraph; prep: AdoptPlan } | null = null

  /**
   * `at`: at that timeline sample (if it has passed: the next pass of a looping piece, else now).
   * `hold`: keep playing the old graph until fire() — the record already holds the change; the person
   * decides when the sound takes it.
   */
  /**
   * Jumping to a position: a fresh graph runs from the start to `target` silently, a few blocks per
   * callback, while the current sound keeps playing; then it takes over. So what plays from there is
   * exactly what uninterrupted playback would play (kernel state, delay lines, events), not the old state
   * moved to a new time. `ffBlocks` per callback is tuned by the caller (the worklet keeps it within time).
   */
  seeking: { next: RtGraph; target: number; scratch: Float32Array[] } | null = null
  ffBlocks = 16
  /** samples of cross-fade from the old sound after a jump (0: a hard switch; the worklet uses ~5 ms) */
  seekFade = 0
  private xfade: { from: RtGraph; left: number; total: number; scratch: Float32Array[] } | null = null
  seek(next: RtGraph, target: number): void {
    this.loop = null; this.xfade = null
    if (this.pending?.edge) this.g?.unwatch()
    this.pending = null
    this.keepMonitor(next)
    next.tapsPaused = true // the playing graph keeps the live view until the takeover
    const L = next.loopLen
    this.seeking = { next, target: Math.max(0, Math.min(Math.round(target), next.plan.loop && L > 0 ? L - 1 : Math.round(target))), scratch: [new Float32Array(Math.max(next.maxBlock, 2048)), new Float32Array(Math.max(next.maxBlock, 2048))] }
    if (!this.g) { this.g = next; this.fastForward(Infinity); }
  }
  /** Advance the seeking graph by up to `blocks` blocks; true when it reached its target (and took over). */
  private fastForward(blocks: number): boolean {
    const sk = this.seeking!
    for (let b = 0; b < blocks && sk.next.position < sk.target; b++) sk.next.process(sk.scratch, Math.min(sk.next.maxBlock, sk.target - sk.next.position))
    if (sk.next.position < sk.target) return false
    // cross-fade from the old sound over the next `seekFade` samples (device output only), so the jump does not click
    if (this.seekFade > 0 && this.g && this.g !== sk.next) { this.g.tapsPaused = true; this.xfade = { from: this.g, left: this.seekFade, total: this.seekFade, scratch: sk.scratch } }
    this.g = sk.next; this.seeking = null
    this.g.resumeTaps()
    if (this.mon && !this.g.monitoring) this.mon = null
    return true
  }

  /**
   * Repeat a section [a, b) (samples): a frozen copy of the graph's state at `a` is made once (a fresh
   * graph run silently to `a`, like seeking); every time playback reaches `b`, that state is copied back
   * into the playing graph and the timeline returns to `a`. So each pass starts as playback from the start
   * would at `a` (live values as they are now). Any new plan or seek ends the repeat (the caller re-arms it).
   */
  loop: { a: number; b: number; start: RtGraph; prep: AdoptPlan; ready: boolean; wrapped: boolean } | null = null
  /** samples of fade at the section's ends (0: none, exact output; the worklet uses ~2 ms against clicks) */
  loopFade = 0
  /** False if it cannot be set now (no graph playing, a change waiting, or an empty section). */
  setLoop(start: RtGraph, a: number, b: number): boolean {
    a = Math.max(0, Math.round(a)); b = Math.round(b)
    if (!this.g || this.pending || this.seeking || !(b > a)) return false
    if (this.g.plan.loop && b > this.g.loopLen) b = this.g.loopLen
    start.tapsPaused = true
    this.loop = { a, b, start, prep: this.g.prepareAdopt(start), ready: false, wrapped: false }
    return true
  }
  clearLoop(): void { this.loop = null }
  /** True while a fresh graph is being run silently to a position (a seek, or a repeat's start not reached yet). */
  get fastForwarding(): boolean { return this.seeking !== null || (this.loop !== null && !this.loop.ready && !this.pending) }
  /** True once the repeat's start graph is at its section start. */
  get loopArmed(): boolean { return this.loop?.ready === true }
  /** Advance the loop's start graph to `a`; true once it is there. */
  private loopReady(): boolean {
    const L = this.loop!
    if (L.ready) return true
    for (let k = 0; k < this.ffBlocks && L.start.position < L.a; k++) L.start.process(this.loopScratch, Math.min(L.start.maxBlock, L.a - L.start.position))
    if (L.start.position < L.a) return false
    L.ready = true
    // enter the section now if playback is outside it
    const pos = this.g!.position
    if (pos < L.a || pos >= L.b) this.g!.finishAdopt(L.prep)
    return true
  }
  private loopScratch = [new Float32Array(128), new Float32Array(128)]

  /** what the person is listening to (RtGraph.monitor), kept across plan swaps; null = the work's speakers */
  private mon: { node: string; port?: string } | null = null
  /** Listen to one node's audio output (or null: the speakers). False if the playing graph cannot. */
  /** samples of cross-fade when switching between the speakers and one node (0: hard; the worklet uses ~5 ms) */
  monitorFade = 0
  monitor(node: string | null, port?: string): boolean {
    if (this.g) this.g.monitorFade = this.monitorFade
    const ok = this.g ? this.g.monitor(node, port) : node === null
    if (!ok) return false
    this.mon = node === null ? null : { node, ...(port !== undefined ? { port } : {}) }
    this.pending?.next.monitor(node, port)
    return true
  }
  /** the node listened to, if the newest graph still has it (else back to the speakers) */
  private keepMonitor(next: RtGraph) { if (this.mon && !next.monitor(this.mon.node, this.mon.port)) next.monitor(null) }
  get monitored(): string | null { return this.mon?.node ?? null }

  set(next: RtGraph, o: { fresh?: boolean; hold?: boolean } & SwapWhen = {}): SwapResult {
    // a plan arriving while seeking: the new plan runs to the same position instead
    this.loop = null
    if (this.seeking && !o.fresh) { this.seek(next, this.seeking.target); return { kind: 'scheduled', at: this.seeking.target } }
    this.seeking = null
    this.keepMonitor(next)
    if (this.pending?.edge) this.g?.unwatch()
    this.pending = null
    if (this.g && !o.fresh && o.hold) {
      this.pending = { left: Infinity, edge: false, held: true, next, prep: next.prepareAdopt(this.g) }
      return { kind: 'held' }
    }
    return this.schedule(next, o)
  }

  /** A held plan goes in now, at the next boundary, at the next edge, or at a position. */
  fire(o: SwapWhen = {}): SwapResult {
    const p = this.pending
    if (!p?.held) return { kind: 'error', message: 'nothing is held' }
    this.pending = null
    return this.schedule(p.next, o, p.prep)
  }

  private schedule(next: RtGraph, o: { fresh?: boolean } & SwapWhen, prep?: AdoptPlan): SwapResult {
    if (this.g && !o.fresh && o.at !== undefined && Number.isFinite(o.at)) {
      const pos = this.g.position, len = Math.round(this.g.plan.duration_s * this.g.plan.audio_hz)
      const left = o.at >= pos ? o.at - pos : this.g.plan.loop ? o.at + len - pos : 0
      this.pending = { left, edge: false, next, prep: prep ?? next.prepareAdopt(this.g) }
      return { kind: 'scheduled', at: left === 0 ? pos : o.at }
    }
    if (this.g && !o.fresh && o.edge) {
      if (!this.g.watch(o.edge.node, o.edge.port)) return { kind: 'error', message: `no output ${o.edge.node}.${o.edge.port} in the playing graph to wait for` }
      this.pending = { left: Infinity, edge: true, next, prep: prep ?? next.prepareAdopt(this.g) }
      return { kind: 'armed', ...o.edge }
    }
    if (this.g && !o.fresh && o.every && o.every > 0) {
      const pos = this.g.position, left = o.every - (pos % o.every)
      this.pending = { left, edge: false, next, prep: prep ?? next.prepareAdopt(this.g) }
      return { kind: 'scheduled', at: pos + left }
    }
    const prev = this.g
    if (prev && !o.fresh && prep) {
      // fired now: copy the prepared state at the next callback start (never inside this message handler mid-block)
      this.pending = { left: 0, edge: false, next, prep }
      return { kind: 'scheduled', at: prev.position }
    }
    this.g = next
    if (this.mon && !next.monitoring) this.mon = null
    if (prev && !o.fresh) return { kind: 'now', carried: next.adopt(prev) }
    return { kind: 'fresh' }
  }

  setParam(node: string, id: string, v: unknown): void {
    this.g?.setParam(node, id, v)
    // a plan waiting for its boundary must get the change too, or the value jumps back at the swap
    this.pending?.next.setParam(node, id, v)
    this.seeking?.next.setParam(node, id, v)
  }

  /** Render one callback; returns the swap if one happened in it (at: timeline sample of the swap). */
  /** This callback's live input for the playing graph (and one waiting to take over); a jump's silent run gets none. */
  /** A live motion's next control samples (RtGraph.pushLiveExt), to the graph playing and the one coming. */
  pushLiveExt(node: string, port: string, values: ArrayLike<number>): void { this.g?.pushLiveExt(node, port, values); this.pending?.next.pushLiveExt(node, port, values) }
  setLiveInput(x: Float32Array | null): void { this.g?.setLiveInput(x); this.pending?.next.setLiveInput(x); this.xfade?.from.setLiveInput(x) }
  process(out: Float32Array[], frames: number, clock?: number, sr = 48000): { nodes: number; rings: number; at: number; sought?: boolean } | null {
    const x = this.xfade
    const r = this.processInner(out, frames, clock, sr)
    if (x && this.xfade === x) {
      // the old graph runs on for the fade only; its output blends out as the new one blends in
      const n = Math.min(frames, x.left, x.scratch[0]!.length)
      x.from.process(x.scratch, n)
      for (let i = 0; i < n; i++) {
        const k = (x.total - x.left + i + 1) / x.total
        for (let c = 0; c < out.length; c++) out[c]![i] = out[c]![i]! * k + (x.scratch[c] ?? x.scratch[0]!)[i]! * (1 - k)
      }
      x.left -= n
      if (x.left <= 0) this.xfade = null
    }
    return r
  }
  private processInner(out: Float32Array[], frames: number, clock?: number, sr = 48000): { nodes: number; rings: number; at: number; sought?: boolean } | null {
    const g = this.g
    if (!g) return null
    if (this.seeking) {
      g.process(out, frames, clock) // the current sound goes on until the new position is ready
      const target = this.seeking.target
      return this.fastForward(this.ffBlocks) ? { nodes: 0, rings: 0, at: target, sought: true } : null
    }
    if (this.loop && !this.pending && this.loopReady()) {
      const L = this.loop, F = Math.min(this.loopFade, Math.floor((L.b - L.a) / 4))
      let done = 0
      while (done < frames) {
        const pos = g.position, m = pos < L.b ? Math.min(frames - done, L.b - pos) : frames - done
        g.process(out, m, clock === undefined ? undefined : clock + done / sr, done)
        // a short fade out before the end and in after the start, so the jump back does not click
        // (device output only; the graph's state is exact either way)
        if (F > 0) for (let i = 0; i < m; i++) {
          const p = pos + i, k = p >= L.b - F && p < L.b ? (L.b - p) / F : p >= L.a && p < L.a + F && L.wrapped ? (p - L.a + 1) / F : 1
          if (k !== 1) for (let c = 0; c < out.length; c++) out[c]![done + i]! *= k
        }
        done += m
        if (pos < L.b && pos + m === L.b) { g.finishAdopt(L.prep); L.wrapped = true } // back to the start of the section
      }
      return null
    }
    const p = this.pending
    const at = (o: number) => (clock === undefined ? undefined : clock + o / sr)
    if (p?.edge) {
      // while waiting for the edge, step one control sample at a time. Once it has risen, the swap point
      // is where the next control sample is due (the old graph plays up to it, into the next callback
      // if needed): the same sample whatever the callback size.
      let done = 0
      while (done < frames) {
        const m = Math.min(frames - done, g.controlChunk())
        g.process(out, m, at(done), done)
        done += m
        if (g.edgeSeen) { g.unwatch(); p.edge = false; p.left = g.nextControlStart() - g.position; break }
      }
      if (p.edge) return null
      if (p.left <= frames - done) {
        if (p.left > 0) g.process(out, p.left, at(done), done)
        return this.swap(out, p, done + p.left, frames, at(done + p.left))
      }
      if (done < frames) g.process(out, frames - done, at(done), done)
      p.left -= frames - done
      return null
    }
    if (p?.held) { g.process(out, frames, clock); return null }
    if (p && p.left < frames) {
      if (p.left > 0) g.process(out, p.left, clock, 0)
      return this.swap(out, p, p.left, frames, at(p.left))
    }
    if (p) p.left -= frames
    g.process(out, frames, clock)
    return null
  }

  private swap(out: Float32Array[], p: NonNullable<LiveGraph['pending']>, done: number, frames: number, clock: number | undefined) {
    this.g!.unwatch()
    const carried = p.next.finishAdopt(p.prep)
    const pos = p.next.position
    this.g = p.next; this.pending = null
    if (this.mon && !this.g.monitoring) this.mon = null // the listened node is gone: back to the speakers
    if (done < frames) this.g.process(out, frames - done, clock, done)
    return { ...carried, at: pos }
  }
}
