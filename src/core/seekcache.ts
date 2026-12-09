/**
 * Off-thread jump targets with checkpoints (used by the page's seek worker, src/ui/seek-worker.ts).
 * A graph of the plan runs at full speed to the position; its whole running state is the answer
 * (RtGraph.exportState), which the audio thread imports. While running, the state is kept every
 * `cpS` seconds of the piece (up to a memory budget); `ahead()` keeps running in small slices to fill
 * them for the rest of the piece. A later jump starts from the nearest checkpoint before its target, so
 * once a piece has been run through, any jump costs at most `cpS` seconds of fast-forward. A different
 * plan (an edit) starts over. Starting from a checkpoint is exact (imported states continue exactly).
 */
import { RtGraph, type GraphState, type RtPlan } from './rtgraph.ts'

/** Same plan ⇔ same key (externals by length and a weighted sum, not value by value). */
export function planKey(p: RtPlan): string {
  const ext = p.externals.map(x => { let s = 0; const d = x.data; for (let i = 0; i < d.length; i++) s += d[i]! * ((i % 7) + 1); return `${x.node}.${x.port}:${d.length}:${s}` })
  return JSON.stringify({ ...p, externals: ext })
}
const stateBytes = (s: GraphState) => s.rings.reduce((a, r) => a + r.buf.byteLength, 0) +
  s.kernels.reduce((a, k) => a + Object.values(k.v).reduce<number>((b, v) => b + (v instanceof Float64Array ? v.byteLength : 8), 0), 0)

export class SeekCache {
  private cur: { key: string; plan: RtPlan; g: RtGraph; cps: Map<number, GraphState>; bytes: number; full: boolean } | null = null
  private scratch = [new Float32Array(128), new Float32Array(128)]
  readonly cpS: number
  readonly budget: number
  constructor(cpS = 5, budget = 128 * 1024 * 1024) { this.cpS = cpS; this.budget = budget }
  get checkpoints(): number { return this.cur?.cps.size ?? 0 }
  get bytes(): number { return this.cur?.bytes ?? 0 }

  use(plan: RtPlan) {
    const key = planKey(plan)
    if (this.cur?.key !== key) this.cur = { key, plan, g: new RtGraph(plan, 128), cps: new Map(), bytes: 0, full: false }
    return this.cur
  }
  /** Advance the running graph to `to` (samples), keeping a checkpoint at every boundary it reaches. */
  private advance(to: number) {
    const c = this.cur!, L = Math.round(this.cpS * c.plan.audio_hz)
    while (c.g.position < to) {
      const next = Math.min(to, Math.floor(c.g.position / L + 1) * L)
      while (c.g.position < next) c.g.process(this.scratch, Math.min(128, next - c.g.position))
      if (c.g.position % L === 0 && !c.cps.has(c.g.position) && !c.full) {
        const st = c.g.exportState(), b = stateBytes(st)
        if (c.bytes + b > this.budget) c.full = true
        else { c.cps.set(c.g.position, st); c.bytes += b }
      }
    }
  }
  /** The state at `at_s` (same clamp as LiveGraph.seek) and where the run started from. */
  seek(plan: RtPlan, at_s: number): { state: GraphState; from: number; target: number } {
    const c = this.use(plan)
    const L = c.g.loopLen, raw = Math.max(0, Math.round(at_s * plan.audio_hz))
    const target = plan.loop && L > 0 ? Math.min(raw, L - 1) : raw
    let from = 0
    for (const pos of c.cps.keys()) if (pos <= target && pos > from) from = pos
    if (c.g.position <= target && c.g.position >= from) {
      const start = c.g.position
      this.advance(target)
      return { state: c.g.exportState(), from: start, target }
    }
    const g = new RtGraph(plan, 128)
    if (from > 0) g.importState(structuredClone(c.cps.get(from)!))
    while (g.position < target) g.process(this.scratch, Math.min(128, target - g.position))
    return { state: g.exportState(), from, target }
  }
  /** Run ahead for about `ms` (filling checkpoints); false when there is nothing left to do. */
  ahead(ms: number): boolean {
    const c = this.cur
    if (!c || c.full) return false
    const end = c.g.loopLen - 1 // a repeating piece wraps to 0 at loopLen: stop one sample short
    const t0 = performance.now()
    while (performance.now() - t0 < ms && c.g.position < end) this.advance(Math.min(end, c.g.position + 1024))
    return c.g.position < end && !c.full
  }
}
