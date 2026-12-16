/**
 * Voice off the page's thread (V2-IMPL-80): one classic worker per side, the pinned sherpa-onnx WebAssembly builds
 * (vendor/voice, fetched once by scripts/fetch-voice.ts; served with the page) — nothing leaves this machine.
 * - `listen`: microphone frames (from the voice tap worklet, straight over a MessagePort — the page's thread never
 *   carries audio) → Silero VAD → the moment speech starts (`speech`, for barge-in) → each finished utterance through
 *   SenseVoice → its text. While speaking, a partial text of what was said so far every ~0.6 s.
 * - `speak`: text → Supertonic 3 (Korean and 30 other languages), chunk by chunk as it is made (`chunk`), stopped
 *   mid-sentence when the page sets the shared cancel flag (the generation callback returns 0: the model stops).
 */
declare const importScripts: (...u: string[]) => void
const ctx = self as unknown as { Module: any; onmessage: (e: MessageEvent) => void; postMessage: (m: unknown, t?: Transferable[]) => void }
const G = globalThis as any

let role: 'listen' | 'speak' | null = null
let vad: any = null, vadStream: any = null, rec: any = null, vadRate = 16000
let tts: any = null, cancel: Int32Array | null = null
let speaking = false, sinceT = 0, lastPartial = 0
const heard: Float32Array[] = []

function boot(base: string, r: 'listen' | 'speak', lang: string) {
  role = r
  const dir = new URL(`voice/${r === 'listen' ? 'asr' : 'tts'}/`, base).href
  ctx.Module = {
    locateFile: (p: string) => dir + p,
    setStatus: (s: string) => { const m = /\((\d+)\/(\d+)\)/.exec(s); if (m) ctx.postMessage({ loading: Number(m[1]) / Math.max(1, Number(m[2])) }) },
    onRuntimeInitialized: () => {
      try {
        if (r === 'listen') {
          vad = G[Symbol.for('sherpaOnnx.createVad')](ctx.Module, { sileroVad: { model: 'silero_vad.onnx', threshold: 0.5, minSilenceDuration: 0.35, minSpeechDuration: 0.12, windowSize: 512 }, numThreads: 1, provider: 'cpu', bufferSizeInSeconds: 30 })
          vadStream = vad.createStream(); vadRate = vad.getSampleRate()
          rec = new G[Symbol.for('sherpaOnnx.OfflineRecognizer')]({ modelConfig: { tokens: './tokens.txt', senseVoice: { model: './sense-voice.onnx', language: lang, useInverseTextNormalization: 1 }, numThreads: 1, debug: 0 } }, ctx.Module)
        } else {
          tts = G.createOfflineTts(ctx.Module)
        }
        ctx.postMessage({ ready: true, ...(tts ? { rate: tts.sampleRate } : { rate: vadRate }) })
      } catch (e) { ctx.postMessage({ ready: false, error: String(e) }) }
    },
  }
  if (r === 'listen') importScripts(dir + 'sherpa-onnx-online-stream.js', dir + 'sherpa-onnx-asr.js', dir + 'sherpa-onnx-vad.js', dir + 'sherpa-onnx-wasm-main-vad-asr.js')
  else importScripts(dir + 'sherpa-onnx-wasm-main-tts.js', dir + 'sherpa-onnx-tts.js')
}

function decode(samples: Float32Array): { text: string; ms: number } {
  const t0 = performance.now(), s = rec.createStream()
  s.acceptWaveform(vadRate, samples); rec.decode(s)
  const text = String(rec.getResult(s).text ?? '').trim(); s.free()
  return { text, ms: performance.now() - t0 }
}

/** microphone frames: `rate` Hz mono, `t` the audio clock (s) at the frame's end */
function hear(pcm: Float32Array, rate: number, t: number) {
  if (!vad || !vadStream || !rec) return
  vadStream.acceptWaveform(rate, pcm)
  while (vad.isReady(vadStream)) {
    vad.process(vadStream)
    const on = vad.isDetected(vadStream)
    if (on && !speaking) { speaking = true; sinceT = t; heard.length = 0; lastPartial = performance.now(); ctx.postMessage({ speech: true, t }) }
    if (!on && speaking) { speaking = false; ctx.postMessage({ speech: false, t }) }
    while (!vad.isEmpty(vadStream)) {
      const seg = vad.front(vadStream); vad.pop(vadStream)
      const r = decode(seg.samples)
      ctx.postMessage({ text: r.text, final: true, seconds: seg.samples.length / vadRate, ms: r.ms, t, from: sinceT })
    }
  }
  // partial text while speaking (the sound so far, resampled crudely to the model's rate)
  if (speaking) {
    heard.push(rate === vadRate ? pcm.slice() : resample(pcm, rate, vadRate))
    if (performance.now() - lastPartial > 600) {
      lastPartial = performance.now()
      const n = heard.reduce((a, b) => a + b.length, 0), all = new Float32Array(n); let o = 0
      for (const b of heard) { all.set(b, o); o += b.length }
      const r = decode(all)
      if (speaking) ctx.postMessage({ text: r.text, final: false, ms: r.ms, t })
    }
  }
}
function resample(x: Float32Array, from: number, to: number): Float32Array {
  const n = Math.floor(x.length * to / from), y = new Float32Array(n), k = from / to
  for (let i = 0; i < n; i++) { const p = i * k, j = Math.floor(p), f = p - j; y[i] = (x[j] ?? 0) * (1 - f) + (x[j + 1] ?? x[j] ?? 0) * f }
  return y
}

function speak(id: number, text: string, lang: string, speed: number) {
  if (!tts) return
  if (cancel) Atomics.store(cancel, 0, 0)
  const t0 = performance.now(); let first = -1, stopped = false
  try {
    const audio = tts.generateWithConfig(text, {
      sid: 0, speed, numSteps: 8, extra: { lang },
      callback: (samples: Float32Array, n: number) => {
        if (cancel && Atomics.load(cancel, 0)) { stopped = true; return 0 }
        if (first < 0) first = performance.now() - t0
        const c = new Float32Array(samples.subarray(0, n)); ctx.postMessage({ id, chunk: c }, [c.buffer])
        return 1
      },
    })
    ctx.postMessage({ id, done: true, stopped, first_ms: first, ms: performance.now() - t0, seconds: (audio?.samples?.length ?? 0) / tts.sampleRate })
  } catch (e) { ctx.postMessage({ id, done: true, error: String(e) }) }
}

ctx.onmessage = (e: MessageEvent) => {
  const m = e.data
  if (m.init) { cancel = m.init.cancel ? new Int32Array(m.init.cancel) : null; try { boot(m.init.base, m.init.role, m.init.lang ?? 'auto') } catch (err) { ctx.postMessage({ ready: false, error: String(err) }) } return }
  if (m.port) { (m.port as MessagePort).onmessage = (ev: MessageEvent) => hear(ev.data.pcm, ev.data.rate, ev.data.t); return }
  if (m.pcm) { hear(m.pcm, m.rate, m.t ?? 0); return }
  if (m.say && role === 'speak') speak(m.id, m.say, m.lang ?? 'ko', m.speed ?? 1)
}
