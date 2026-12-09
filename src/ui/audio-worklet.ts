/**
 * AudioWorklet processor: Table's realtime DSP path. Runs the RtGraph (shared kernels) in the audio
 * thread. Everything is allocated when a plan arrives (message handler), never inside process().
 * Messages in:  {type:'plan', plan, fresh?, every_s?}  {type:'param', node, id, value}  {type:'run', on}
 *   every_s: apply at the next timeline boundary that is a multiple of every_s seconds (e.g. a bar, or
 *   the loop length), sample-accurately: the callback is split there. Prepared now (allocations in this
 *   handler); at the boundary process() only copies numbers. A newer plan replaces a waiting one.
 *   A plan arriving while one runs continues from it (timeline position, kernel state and delay lines of
 *   unchanged nodes carried over: RtGraph.adopt) unless `fresh` is set — so structural edits during
 *   playback do not restart or click.
 *   {type:'taps', buffer: SharedArrayBuffer}: publish live view inputs there after every block (RtGraph
 *   taps); without one (page not cross-origin isolated) the latest values ride on the 'time' message.
 * Messages out: {type:'time', t, taps?} roughly every 100 ms of audio (one small object per ~37 callbacks);
 *   {type:'adopted', nodes, rings, at_s?} after a continued plan; {type:'scheduled', at_s} when one waits.
 */
import { RtGraph, TAP_HEADER, tapBufferSize, type AdoptPlan, type RtPlan } from '../core/rtgraph.ts'

declare const registerProcessor: (name: string, ctor: unknown) => void
declare const sampleRate: number
declare const currentTime: number
declare class AudioWorkletProcessor { readonly port: MessagePort }

class RenatGraphProcessor extends AudioWorkletProcessor {
  private g: RtGraph | null = null
  private on = true
  private tick = 0
  private taps: Float64Array | null = null
  private shared = false
  /** a plan waiting for its boundary: frames left until it, the prepared graph and copy lists */
  private pending: { left: number; next: RtGraph; prep: AdoptPlan | null } | null = null
  constructor() {
    super()
    this.port.onmessage = (e: MessageEvent) => {
      const m = e.data
      if (m.type === 'plan') {
        const plan = m.plan as RtPlan
        if (plan.audio_hz !== sampleRate) this.port.postMessage({ type: 'error', message: `plan rate ${plan.audio_hz} ≠ device ${sampleRate}` })
        const next = new RtGraph(plan, 128)
        if (this.shared && this.taps && this.taps.length < TAP_HEADER + (plan.taps?.length ?? 0)) this.port.postMessage({ type: 'error', message: 'tap buffer too small for this plan' })
        const every = Math.round(Number(m.every_s ?? 0) * sampleRate)
        if (this.g && every > 0 && !m.fresh) {
          // apply at the next boundary: the old graph keeps playing until then
          const pos = this.g.position, left = every - (pos % every)
          if (!this.shared) this.taps = this.taps && this.taps.length >= tapBufferSize(plan.taps?.length ?? 0) ? this.taps : new Float64Array(tapBufferSize(plan.taps?.length ?? 0))
          next.setTapBuffer(this.taps, false)
          this.pending = { left, next, prep: next.prepareAdopt(this.g) }
          this.port.postMessage({ type: 'scheduled', at_s: (pos + left) / sampleRate })
          return
        }
        this.pending = null
        if (this.g && !m.fresh) this.port.postMessage({ type: 'adopted', ...next.adopt(this.g) })
        this.g = next
        if (!this.shared) this.taps = new Float64Array(tapBufferSize(plan.taps?.length ?? 0))
        next.setTapBuffer(this.taps)
      } else if (m.type === 'taps') {
        this.taps = new Float64Array(m.buffer as SharedArrayBuffer); this.shared = true
        this.g?.setTapBuffer(this.taps)
        this.pending?.next.setTapBuffer(this.taps, false)
      } else if (m.type === 'param') {
        this.g?.setParam(m.node, m.id, m.value)
        // a plan waiting for its boundary must get the change too, or the value jumps back at the swap
        this.pending?.next.setParam(m.node, m.id, m.value)
      }
      else if (m.type === 'run') this.on = m.on
    }
  }
  process(_in: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0]
    if (!out || !this.g || !this.on) return true
    const frames = out[0]!.length, p = this.pending
    if (p && p.left < frames) {
      // split this callback at the boundary: before it the old graph, from it the new one
      if (p.left > 0) this.g.process(out, p.left, currentTime, 0)
      const carried = p.prep ? p.next.finishAdopt(p.prep) : { nodes: 0, rings: 0 }
      const at = p.next.position
      this.g = p.next; this.pending = null
      this.g.process(out, frames - p.left, currentTime + p.left / sampleRate, p.left)
      this.port.postMessage({ type: 'adopted', nodes: carried.nodes, rings: carried.rings, at_s: at / sampleRate })
    } else {
      if (p) p.left -= frames
      this.g.process(out, frames, currentTime)
    }
    if (++this.tick % 37 === 0) this.port.postMessage(this.shared || !this.taps ? { type: 'time', t: this.g.time_s } : { type: 'time', t: this.g.time_s, taps: Array.from(this.taps) })
    return true
  }
}
registerProcessor('renat-graph', RenatGraphProcessor)
