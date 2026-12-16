/**
 * The voice tap (V2-IMPL-80): an AudioWorklet that hands microphone frames straight to the listening worker over a
 * MessagePort (the page's thread never carries audio). 2,048 samples a message (~43 ms at 48 kHz), copied once.
 */
declare const sampleRate: number
declare const currentTime: number
declare function registerProcessor(name: string, ctor: unknown): void
declare class AudioWorkletProcessor { readonly port: MessagePort }
class VoiceTap extends AudioWorkletProcessor {
  private out: MessagePort | null = null
  private buf = new Float32Array(2048)
  private n = 0
  constructor() { super(); this.port.onmessage = e => { if (e.data.port) this.out = e.data.port } }
  process(inputs: Float32Array[][]): boolean {
    const ch = inputs[0]?.[0]
    if (!ch || !this.out) return true
    for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i]!
      if (this.n === this.buf.length) { const pcm = this.buf; this.out.postMessage({ pcm, rate: sampleRate, t: currentTime }, [pcm.buffer]); this.buf = new Float32Array(2048); this.n = 0 }
    }
    return true
  }
}
registerProcessor('renat-voice-tap', VoiceTap)
