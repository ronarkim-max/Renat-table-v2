/**
 * Talking with the agent, locally (V2-IMPL-80). Listening and speaking each run in a worker (src/ui/voice-worker.ts:
 * sherpa-onnx — Silero VAD + SenseVoice; Supertonic 3), the microphone reaches the listening worker straight from
 * an AudioWorklet; nothing goes to any other machine. What this page does with them:
 * - the person starts to speak → the agent's voice stops at once (the synthesis is cancelled mid-sentence and what was
 *   already scheduled is cut), and if the agent was speaking or at work, it is interrupted (the host's fence: what it
 *   prepared before is refused, V2-IMPL-76);
 * - what they said → an utterance to the host, with what they were pointing at or had selected when they began
 *   ("this" means that, V2-IMPL-78);
 * - the agent's utterances marked to be spoken are spoken, chunk by chunk as they are made.
 */
export type Heard = { text: string; final: boolean; seconds?: number; ms: number }

export class Voice {
  private listenW: Worker | null = null
  private speakW: Worker | null = null
  private cancel = typeof SharedArrayBuffer !== 'undefined' ? new Int32Array(new SharedArrayBuffer(4)) : null
  private ctx: AudioContext | null = null
  private stream: MediaStream | null = null
  private tap: AudioWorkletNode | null = null
  private playing: AudioBufferSourceNode[] = []
  private playEnd = 0
  private sayId = 0
  private speakRate = 44100
  onSpeech: (on: boolean) => void = () => {}
  onHeard: (h: Heard) => void = () => {}
  onSpoken: (info: Record<string, unknown>) => void = () => {}
  onLoading: (what: string, f: number) => void = () => {}

  private worker(role: 'listen' | 'speak', lang: string): Promise<Worker> {
    const w = new Worker('voice-worker.js')
    return new Promise((res, rej) => {
      w.onmessage = e => {
        const m = e.data
        if ('loading' in m) { this.onLoading(role, m.loading); return }
        if ('ready' in m) { if (m.ready) { if (role === 'speak') this.speakRate = m.rate; res(w) } else rej(new Error(m.error)); return }
      }
      w.onerror = e => rej(new Error(e.message || 'voice worker failed'))
      w.postMessage({ init: { base: location.href, role, lang, cancel: this.cancel?.buffer } })
    })
  }
  /** the listening side; `mic` false: frames are fed by `feed` (checks) instead of the microphone */
  async listen(mic = true, lang = 'auto'): Promise<void> {
    const w = this.listenW = await this.worker('listen', lang)
    w.onmessage = e => {
      const m = e.data
      if ('speech' in m) { if (m.speech) this.hush('speech'); this.onSpeech(m.speech) }
      else if ('text' in m) this.onHeard(m)
    }
    if (!mic) return
    this.ctx ??= new AudioContext()
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } })
    await this.ctx.audioWorklet.addModule('voice-tap.js')
    this.tap = new AudioWorkletNode(this.ctx, 'renat-voice-tap', { numberOfInputs: 1, numberOfOutputs: 0 })
    const ch = new MessageChannel()
    this.tap.port.postMessage({ port: ch.port1 }, [ch.port1])
    w.postMessage({ port: ch.port2 }, [ch.port2])
    this.ctx.createMediaStreamSource(this.stream).connect(this.tap)
  }
  /** for checks: sound as if from the microphone (mono, `rate` Hz), in frames of 2,048 */
  feed(pcm: Float32Array, rate: number, t0 = 0): void {
    for (let i = 0; i < pcm.length; i += 2048) { const f = pcm.slice(i, i + 2048); this.listenW?.postMessage({ pcm: f, rate, t: t0 + (i + f.length) / rate }, [f.buffer]) }
  }
  private speakLang = 'ko'
  /** what is being made: its clauses still to come back, and how to finish it */
  private making: { id: number; left: number; t0: number; first: number; seconds: number; done: (m: Record<string, unknown>) => void } | null = null
  async speaker(lang = 'ko'): Promise<void> {
    this.speakLang = lang
    const w = this.speakW = await this.worker('speak', lang)
    w.onmessage = e => this.made(e.data)
  }
  private made(m: { id: number; chunk?: Float32Array; done?: boolean; seconds?: number; stopped?: boolean; error?: string }) {
    const k = this.making
    if (!k || Math.floor(m.id / 1000) !== k.id) return // a clause of something hushed meanwhile
    const ctx = this.ctx!
    if (m.chunk) {
      if (k.first < 0) k.first = performance.now() - k.t0
      const b = ctx.createBuffer(1, m.chunk.length, this.speakRate); b.copyToChannel(m.chunk as Float32Array<ArrayBuffer>, 0)
      const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination)
      const at = Math.max(ctx.currentTime + 0.02, this.playEnd); s.start(at); this.playEnd = at + b.duration
      this.playing.push(s); s.onended = () => { this.playing = this.playing.filter(x => x !== s) }
    }
    if (m.done) {
      k.seconds += m.seconds ?? 0
      if (--k.left === 0 || m.error) { this.making = null; const r = { first_ms: k.first, ms: performance.now() - k.t0, seconds: k.seconds, ...(m.error ? { error: m.error } : {}) }; this.onSpoken(r); k.done(r) }
    }
  }
  get speaking(): boolean { return !!this.making || (!!this.ctx && this.ctx.currentTime < this.playEnd) }
  /**
   * Speak `text`, clause by clause (split at sentence ends and commas: the first sound comes after the first clause is
   * made, not the whole text); each is played as it comes. Resolves when all is made, or when hushed.
   */
  say(text: string, lang = this.speakLang, speed = 1): Promise<Record<string, unknown>> {
    const w = this.speakW
    if (!w) return Promise.resolve({ error: 'no speaker' })
    if (this.making) this.hush('new line')
    this.ctx ??= new AudioContext()
    const clauses = text.split(/(?<=[.!?。…,])\s+/).map(c => c.trim()).filter(Boolean)
    const id = ++this.sayId
    if (this.cancel) Atomics.store(this.cancel, 0, 0)
    return new Promise(res => {
      this.making = { id, left: clauses.length, t0: performance.now(), first: -1, seconds: 0, done: res }
      clauses.forEach((c, k) => w.postMessage({ say: c, id: id * 1000 + k, lang, speed }))
    })
  }
  /**
   * Stop the agent's voice now: what was scheduled is cut and, if it is still being made, the making is stopped —
   * the speaking worker is ended (its computation with it: a model mid-sentence does not finish the sentence) and a
   * fresh one is started for the next line. Returns how much scheduled sound was cut (s).
   */
  hush(_why = ''): number {
    if (this.cancel) Atomics.store(this.cancel, 0, 1)
    this.sayId++
    const cut = this.ctx ? Math.max(0, this.playEnd - this.ctx.currentTime) : 0
    for (const s of this.playing) { try { s.stop() } catch { /* ended */ } }
    this.playing = []; if (this.ctx) this.playEnd = this.ctx.currentTime
    const k = this.making
    if (k) {
      this.making = null
      this.speakW?.terminate(); this.speakW = null; this.respawns++
      void this.speaker(this.speakLang).catch(() => { /* no voice until the next start */ })
      k.done({ stopped: true, ended_worker: true, first_ms: k.first, ms: performance.now() - k.t0 })
    }
    return cut
  }
  respawns = 0
  close(): void { this.hush(); this.listenW?.terminate(); this.speakW?.terminate(); this.stream?.getTracks().forEach(t => t.stop()); this.tap?.disconnect(); void this.ctx?.close() }
}

/** for checks: what Voice does, from text to sound and back, timed (no microphone: the sound is fed as frames) */
export async function voiceRoundTrip(text: string, lang = 'ko', keep = false): Promise<Record<string, unknown>> {
  const v = new Voice(), t0 = performance.now()
  await v.speaker(lang); const speakReady = performance.now() - t0
  const chunks: Float32Array[] = []; let rate = 44100
  // capture the made sound instead of playing it (the same worker messages)
  const made = await new Promise<Record<string, unknown>>(res => {
    const w = (v as any).speakW as Worker
    rate = (v as any).speakRate
    w.onmessage = e => { if (e.data.chunk) chunks.push(e.data.chunk); if (e.data.done) res(e.data) }
    w.postMessage({ say: text, id: 1, lang, speed: 1 })
  })
  const n = chunks.reduce((a, b) => a + b.length, 0), lead = Math.round(rate * 0.8), all = new Float32Array(lead + n + Math.round(rate * 1.2))
  let o = lead; for (const c of chunks) { all.set(c, o); o += c.length }
  const t1 = performance.now(); await v.listen(false, lang); const listenReady = performance.now() - t1
  const heard: Heard[] = [], onsets: number[] = [], onsetT: number[] = []
  // where the sound truly begins in what is fed (the first sample above −40 dBFS)
  let first = all.findIndex(x => Math.abs(x) > 0.01); if (first < 0) first = 0
  v.onSpeech = on => { if (on) onsets.push(performance.now()) }
  ;((v as any).listenW as Worker).addEventListener('message', e => { if (e.data.speech === true) onsetT.push(e.data.t) })
  const done = new Promise<void>(res => { v.onHeard = h => { heard.push(h); if (h.final) res() } })
  const fedAt = performance.now(); v.feed(all, rate)
  await Promise.race([done, new Promise(r => setTimeout(r, 120000))])
  v.close()
  const out: Record<string, unknown> = { text, made, speak_ready_ms: Math.round(speakReady), listen_ready_ms: Math.round(listenReady), sound_s: n / rate, rate, heard,
    sound_begins_s: first / rate, vad_onset_s: onsetT[0] ?? null, vad_onset_after_sound_ms: onsetT.length ? Math.round((onsetT[0]! - first / rate) * 1000) : null, onset_after_feed_ms: onsets.length ? Math.round(onsets[0]! - fedAt) : null }
  if (keep) out['pcm'] = Array.from(all, x => Math.round(x * 32767))
  return out
}

/** for checks: the agent's voice cut by the person beginning to speak, while it is heard and more is being made */
export async function voiceBargeIn(text: string, lang = 'ko', _after_ms = 0): Promise<Record<string, unknown>> {
  const v = new Voice()
  await v.speaker(lang)
  const t0 = performance.now(), spoken = v.say(text, lang)
  const ctx = () => (v as any).ctx as AudioContext
  // wait until the first clause is playing and the rest is still being made
  while (performance.now() - t0 < 120000 && !((v as any).making && (v as any).playEnd - ctx().currentTime > 0.3)) await new Promise(r => setTimeout(r, 20))
  const scheduledAhead = Math.max(0, (v as any).playEnd - ctx().currentTime), heardFor = (performance.now() - t0) / 1000
  const h0 = performance.now(), cut = v.hush('test'), silentIn = performance.now() - h0
  const m = await spoken, endedIn = performance.now() - h0
  const sourcesLeft = (v as any).playing.length
  const r0 = performance.now(); while (!(v as any).speakW && performance.now() - r0 < 60000) await new Promise(r => setTimeout(r, 20))
  const again = performance.now() - r0
  v.close()
  return { hushed_after_s: heardFor, scheduled_ahead_s: scheduledAhead, cut_s: cut, silent_ms: silentIn, synthesis_stopped: !!m['stopped'], worker_ended: !!m['ended_worker'], synthesis_ended_ms: endedIn, sources_left: sourcesLeft, speaker_ready_again_ms: Math.round(again), made: m }
}
