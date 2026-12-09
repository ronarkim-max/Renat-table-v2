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
  /** what the person is listening to (RtGraph.monitor), kept across plan swaps; null = the work's speakers */
  private mon: { node: string; port?: string } | null = null
  /** Listen to one node's audio output (or null: the speakers). False if the playing graph cannot. */
  monitor(node: string | null, port?: string): boolean {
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
  }

  /** Render one callback; returns the swap if one happened in it (at: timeline sample of the swap). */
  process(out: Float32Array[], frames: number, clock?: number, sr = 48000): { nodes: number; rings: number; at: number } | null {
    const g = this.g
    if (!g) return null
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
