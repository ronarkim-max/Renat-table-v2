/**
 * AudioWorklet processor: Table's realtime DSP path. Runs the RtGraph (shared kernels) in the audio
 * thread. Everything is allocated when a plan arrives (message handler), never inside process().
 * Messages in:  {type:'plan', plan, fresh?}  {type:'param', node, id, value}  {type:'run', on}
 *   A plan arriving while one runs continues from it (timeline position, kernel state and delay lines of
 *   unchanged nodes carried over: RtGraph.adopt) unless `fresh` is set — so structural edits during
 *   playback do not restart or click.
 *   {type:'taps', buffer: SharedArrayBuffer}: publish live view inputs there after every block (RtGraph
 *   taps); without one (page not cross-origin isolated) the latest values ride on the 'time' message.
 * Messages out: {type:'time', t, taps?} roughly every 100 ms of audio (one small object per ~37 callbacks);
 *   {type:'adopted', nodes, rings} after a continued plan.
 */
import { RtGraph, TAP_HEADER, tapBufferSize, type RtPlan } from '../core/rtgraph.ts'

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
  constructor() {
    super()
    this.port.onmessage = (e: MessageEvent) => {
      const m = e.data
      if (m.type === 'plan') {
        const plan = m.plan as RtPlan
        if (plan.audio_hz !== sampleRate) this.port.postMessage({ type: 'error', message: `plan rate ${plan.audio_hz} ≠ device ${sampleRate}` })
        const next = new RtGraph(plan, 128)
        if (this.g && !m.fresh) this.port.postMessage({ type: 'adopted', ...next.adopt(this.g) })
        this.g = next
        if (!this.shared) this.taps = new Float64Array(tapBufferSize(plan.taps?.length ?? 0))
        else if (this.taps && this.taps.length < TAP_HEADER + (plan.taps?.length ?? 0)) this.port.postMessage({ type: 'error', message: 'tap buffer too small for this plan' })
        next.setTapBuffer(this.taps)
      } else if (m.type === 'taps') {
        this.taps = new Float64Array(m.buffer as SharedArrayBuffer); this.shared = true
        this.g?.setTapBuffer(this.taps)
      } else if (m.type === 'param') this.g?.setParam(m.node, m.id, m.value)
      else if (m.type === 'run') this.on = m.on
    }
  }
  process(_in: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0]
    if (!out || !this.g || !this.on) return true
    this.g.process(out, out[0]!.length, currentTime)
    if (++this.tick % 37 === 0) this.port.postMessage(this.shared || !this.taps ? { type: 'time', t: this.g.time_s } : { type: 'time', t: this.g.time_s, taps: Array.from(this.taps) })
    return true
  }
}
registerProcessor('renat-graph', RenatGraphProcessor)
