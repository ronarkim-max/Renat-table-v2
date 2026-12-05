/**
 * AudioWorklet processor: Table's realtime DSP path. Runs the RtGraph (shared kernels) in the audio
 * thread. Everything is allocated when a plan arrives (message handler), never inside process().
 * Messages in:  {type:'plan', plan}  {type:'param', node, id, value}  {type:'seek', t}  {type:'run', on}
 * Messages out: {type:'time', t} roughly every 100 ms of audio (one small object per ~37 callbacks).
 */
import { RtGraph, type RtPlan } from '../core/rtgraph.ts'

declare const registerProcessor: (name: string, ctor: unknown) => void
declare const sampleRate: number
declare class AudioWorkletProcessor { readonly port: MessagePort }

class RenatGraphProcessor extends AudioWorkletProcessor {
  private g: RtGraph | null = null
  private on = true
  private tick = 0
  constructor() {
    super()
    this.port.onmessage = (e: MessageEvent) => {
      const m = e.data
      if (m.type === 'plan') {
        const plan = m.plan as RtPlan
        if (plan.audio_hz !== sampleRate) this.port.postMessage({ type: 'error', message: `plan rate ${plan.audio_hz} ≠ device ${sampleRate}` })
        this.g = new RtGraph(plan, 128)
      } else if (m.type === 'param') this.g?.setParam(m.node, m.id, m.value)
      else if (m.type === 'run') this.on = m.on
    }
  }
  process(_in: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0]
    if (!out || !this.g || !this.on) return true
    this.g.process(out, out[0]!.length)
    if (++this.tick % 37 === 0) this.port.postMessage({ type: 'time', t: this.g.time_s })
    return true
  }
}
registerProcessor('renat-graph', RenatGraphProcessor)
