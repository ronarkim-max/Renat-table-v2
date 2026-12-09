/**
 * Jump target computed off the audio thread: a fresh graph of the plan runs at full speed to the
 * position and its whole running state goes back (RtGraph.exportState). The audio thread imports it
 * and takes over at the next callback, so a jump no longer competes with playback for the callback's
 * time. Same graph code as the audio thread, so the result is the same as running there (exact).
 * Messages: { id, plan, at_s } → { id, state, ms } or { id, error }.
 */
import { RtGraph, type RtPlan } from '../core/rtgraph.ts'

declare const self: { onmessage: ((e: MessageEvent) => void) | null; postMessage(m: unknown, transfer?: Transferable[]): void }

self.onmessage = (e: MessageEvent) => {
  const { id, plan, at_s } = e.data as { id: number; plan: RtPlan; at_s: number }
  try {
    const g = new RtGraph(plan, 128)
    // the same clamp as LiveGraph.seek: a repeating piece's last sample at most
    const L = g.loopLen, raw = Math.max(0, Math.round(at_s * plan.audio_hz)), target = plan.loop && L > 0 ? Math.min(raw, L - 1) : raw
    const o = [new Float32Array(128), new Float32Array(128)], t0 = performance.now()
    while (g.position < target) g.process(o, Math.min(128, target - g.position))
    const state = g.exportState()
    self.postMessage({ id, state, ms: performance.now() - t0 }, [...state.rings.map(r => r.buf.buffer)])
  } catch (err) {
    self.postMessage({ id, error: String((err as Error)?.message ?? err) })
  }
}
