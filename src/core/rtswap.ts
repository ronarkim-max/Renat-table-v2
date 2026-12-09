/**
 * The plan swap logic of the audio worklet, kept free of browser APIs so it is tested in Node exactly as
 * it runs: a new plan replaces the playing graph now (continuing its state), at the next boundary that is
 * a multiple of `every` frames, or at the first control sample after a rising edge of a gate in the
 * playing graph (`edge`, e.g. a bar clock: follows the tempo however it moves): exactly where the control
 * sample after the one that rose is due, so the swap point depends on the work, not on the callback size. Preparation happens in
 * set() (message handler); process() only copies numbers at the swap. A newer plan replaces a waiting one.
 */
import { RtGraph, type AdoptPlan } from './rtgraph.ts'

export type SwapResult = { kind: 'now'; carried: { nodes: number; rings: number } } | { kind: 'fresh' } | { kind: 'scheduled'; at: number } | { kind: 'armed'; node: string; port: string } | { kind: 'error'; message: string }

export class LiveGraph {
  g: RtGraph | null = null
  pending: { left: number; edge: boolean; next: RtGraph; prep: AdoptPlan } | null = null

  set(next: RtGraph, o: { fresh?: boolean; every?: number; edge?: { node: string; port: string } } = {}): SwapResult {
    if (this.pending?.edge) this.g?.unwatch()
    this.pending = null
    if (this.g && !o.fresh && o.edge) {
      if (!this.g.watch(o.edge.node, o.edge.port)) return { kind: 'error', message: `no output ${o.edge.node}.${o.edge.port} in the playing graph to wait for` }
      this.pending = { left: Infinity, edge: true, next, prep: next.prepareAdopt(this.g) }
      return { kind: 'armed', ...o.edge }
    }
    if (this.g && !o.fresh && o.every && o.every > 0) {
      const pos = this.g.position, left = o.every - (pos % o.every)
      this.pending = { left, edge: false, next, prep: next.prepareAdopt(this.g) }
      return { kind: 'scheduled', at: pos + left }
    }
    const prev = this.g
    this.g = next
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
    if (done < frames) this.g.process(out, frames - done, clock, done)
    return { ...carried, at: pos }
  }
}
