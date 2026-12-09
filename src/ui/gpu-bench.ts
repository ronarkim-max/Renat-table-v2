/**
 * PC measurement page (scripts/gpu-bench.ts serves it and collects the result).
 * Phases: GPU compute, GPU render alone, audio DSP offline load, realtime audio on the real output device
 * alone, then realtime audio + GPU render together. The realtime audio runs Table's production worklet
 * (worklet.js, RtGraph + shared kernels) into the default output device through a zero-gain node, so the
 * device path is real but nothing is heard. Each phase start is posted to /mark so the host can line up
 * GPU memory/utilisation samples taken outside the browser.
 */
import { gpuDevice, gpuMap, MeshRenderer } from './gpu.ts'

const med = (a: number[]) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)]!
const pct = (a: number[], p: number) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))]!
const R: any = {}
/** Phase start mark + the result so far (the host keeps the latest, so a hang still leaves evidence). */
const mark = (phase: string) => fetch('/mark', { method: 'POST', body: JSON.stringify({ phase, partial: R }) })
/** Animation frame, or 250 ms if the browser withholds frames (hidden/occluded window). */
const frame = () => new Promise<number>(res => { const t = setTimeout(() => res(-1), 250); requestAnimationFrame(x => { clearTimeout(t); res(x) }) })
function timed<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${what}: no answer in ${ms} ms`)), ms))])
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const plan = async (voices: number) => (await fetch(`/plan?voices=${voices}`)).json()

/** Every numeric field of the browser's playback statistics, if it offers any (name differs across versions). */
function stats(ctx: AudioContext): Record<string, number> | null {
  const s: any = (ctx as any).playbackStats ?? (ctx as any).playoutStats
  if (!s) return null
  const o: Record<string, number> = {}
  for (const k in s) if (typeof s[k] === 'number') o[k] = s[k]
  return o
}

async function realtime(voices: number, secs: number, during?: (stop: () => boolean) => Promise<any>) {
  const step = (x: string) => mark(`realtime:${voices}:${x}`)
  const p = await plan(voices)
  await step('context')
  const ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: p.audio_hz })
  R.audio_device = { state_at_create: ctx.state, sink: (ctx as any).sinkId ?? null }
  await step(`addModule state=${ctx.state}`)
  await timed(ctx.audioWorklet.addModule('worklet.js'), 10000, 'addModule')
  const node = new AudioWorkletNode(ctx, 'renat-graph', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] })
  const mute = new GainNode(ctx, { gain: 0 })
  node.connect(mute).connect(ctx.destination)
  const msgs: number[] = []
  let err: string | null = null
  node.port.onmessage = e => { if (e.data.type === 'time') msgs.push(performance.now()); else if (e.data.type === 'error') err = e.data.message }
  node.port.postMessage({ type: 'plan', plan: p })
  await step('resume')
  await timed(ctx.resume(), 5000, 'AudioContext.resume')
  await step(`running state=${ctx.state}`)
  await sleep(500) // settle
  const s0 = stats(ctx)
  const t0 = performance.now(), c0 = ctx.currentTime
  msgs.length = 0
  let stopped = false
  const work = during ? during(() => stopped) : null
  await sleep(secs * 1000)
  stopped = true
  const extra = work ? await work : undefined
  const wall = (performance.now() - t0) / 1000, audio = ctx.currentTime - c0
  const s1 = stats(ctx)
  const gaps = msgs.slice(1).map((t, i) => t - msgs[i]!)
  const r = {
    voices, nodes: p.nodes.length, state: ctx.state, sample_rate: ctx.sampleRate, base_latency_ms: +(ctx.baseLatency * 1000).toFixed(2),
    output_latency_ms: +(((ctx as any).outputLatency ?? NaN) * 1000).toFixed(2), wall_s: +wall.toFixed(3), audio_clock_s: +audio.toFixed(3),
    clock_ratio: +(audio / wall).toFixed(5), worklet_reports: msgs.length, expected_reports: Math.floor((audio * ctx.sampleRate) / 128 / 37),
    report_gap_ms_median: gaps.length ? +med(gaps).toFixed(1) : null, report_gap_ms_max: gaps.length ? +Math.max(...gaps).toFixed(1) : null,
    playback_stats_before: s0, playback_stats_after: s1, worklet_error: err, during: extra,
  }
  await step('close')
  await timed(ctx.close(), 5000, 'AudioContext.close').catch(e => { (r as any).close_error = String(e) })
  return r
}

async function run() {
  const r = R
  r.ua = navigator.userAgent; r.started = Date.now()
  const dev = await gpuDevice()
  r.adapter = dev ? dev.__info : null
  let mr: MeshRenderer | null = null
  if (dev) {
    await mark('gpu-compute')
    const N = 1 << 20
    const input = new Float32Array(N * 4)
    for (let i = 0; i < input.length; i++) input[i] = Math.sin(i * 12.9898) * 0.5
    const body = 'vec4f(sin(x.x * 3.1 + fi * 0.001) * cos(x.y * 2.7), x.y * x.z, sqrt(abs(x.w)), x.x + x.y)'
    await gpuMap(dev, input.subarray(0, 4096), body)
    const g: number[] = []
    let gout: Float32Array = new Float32Array(0)
    for (let k = 0; k < 5; k++) { const t = performance.now(); gout = await gpuMap(dev, input, body); g.push(performance.now() - t) }
    const c: number[] = []
    const cout = new Float32Array(input.length)
    for (let k = 0; k < 5; k++) {
      const t = performance.now()
      for (let i = 0; i < N; i++) {
        const x = input[i * 4]!, y = input[i * 4 + 1]!, z = input[i * 4 + 2]!, w = input[i * 4 + 3]!
        cout[i * 4] = Math.sin(x * 3.1 + i * 0.001) * Math.cos(y * 2.7); cout[i * 4 + 1] = y * z; cout[i * 4 + 2] = Math.sqrt(Math.abs(w)); cout[i * 4 + 3] = x + y
      }
      c.push(performance.now() - t)
    }
    let err = 0
    for (let i = 0; i < cout.length; i++) err = Math.max(err, Math.abs(cout[i]! - gout[i]!))
    r.compute = { items: N, gpu_ms_median_incl_transfer: +med(g).toFixed(2), cpu_js_ms_median: +med(c).toFixed(2), max_abs_diff: err }

    await mark('gpu-render')
    const seg = 2000, sides = 256
    const pos = new Float32Array(seg * sides * 3), idx = new Uint32Array((seg - 1) * sides * 6)
    for (let i = 0; i < seg; i++) for (let j = 0; j < sides; j++) {
      const u = i / (seg - 1), th = 12 * Math.PI * u, a = (2 * Math.PI * j) / sides, rr = 0.2 * (1 + 0.5 * Math.sin(40 * u))
      const o = (i * sides + j) * 3
      pos[o] = Math.cos(th) * (1 + rr * Math.cos(a)); pos[o + 1] = Math.sin(th) * (1 + rr * Math.cos(a)); pos[o + 2] = 2 * u + rr * Math.sin(a)
    }
    let q = 0
    for (let i = 0; i < seg - 1; i++) for (let j = 0; j < sides; j++) {
      const a0 = i * sides + j, a1 = i * sides + ((j + 1) % sides)
      idx.set([a0, a0 + sides, a1, a1, a0 + sides, a1 + sides], q); q += 6
    }
    const cv = document.getElementById('cv') as HTMLCanvasElement
    mr = (await MeshRenderer.create(cv))!
    let t = performance.now()
    mr.setMesh(pos, idx)
    await mr.done()
    r.render = { triangles: idx.length / 3, vertices: pos.length / 3, upload_ms: +(performance.now() - t).toFixed(1) }
    const frames: number[] = []
    for (let f = 0; f < 120; f++) { t = performance.now(); mr.draw(f * 0.03, 0.5); await mr.done(); frames.push(performance.now() - t) }
    r.render.frame_ms_median = +med(frames).toFixed(2)
    r.render.frame_ms_p95 = +pct(frames, 0.95).toFixed(2)
  }

  // Audio DSP throughput with the production worklet (offline: as fast as the CPU allows).
  await mark('audio-offline')
  r.audio_offline = []
  for (const voices of [16, 64, 256]) {
    const p = await plan(voices)
    p.loop = false
    const secs = 4, ctx = new OfflineAudioContext(2, p.audio_hz * secs, p.audio_hz)
    await ctx.audioWorklet.addModule('worklet.js')
    const node = new AudioWorkletNode(ctx, 'renat-graph', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] })
    node.connect(ctx.destination)
    node.port.postMessage({ type: 'plan', plan: p })
    await sleep(50)
    const t0 = performance.now()
    const buf = await timed(ctx.startRendering(), 60000, `offline render ${voices} voices`)
    const ms = performance.now() - t0
    let peak = 0
    for (const x of buf.getChannelData(0)) peak = Math.max(peak, Math.abs(x))
    r.audio_offline.push({ voices, nodes: p.nodes.length, audio_s: secs, render_ms: +ms.toFixed(1), load_pct_of_realtime: +((ms / (secs * 1000)) * 100).toFixed(2), peak: +peak.toFixed(4) })
  }

  // Realtime on the real output device, alone, then with GPU rendering every animation frame.
  await mark('audio-realtime')
  try { r.audio_realtime = await realtime(64, 10) } catch (e) { r.audio_realtime = { error: String(e) } }
  if (mr) {
    await mark('audio+gpu')
    const m = mr
    r.audio_with_gpu = await realtime(64, 10, async stop => {
      const ft: number[] = []
      let last = performance.now(), f = 0, withheld = 0
      while (!stop()) {
        if ((await frame()) < 0) withheld++
        const now = performance.now(); ft.push(now - last); last = now
        m.draw(f++ * 0.03, 0.5)
      }
      await m.done()
      return { frames: ft.length, frames_withheld: withheld, frame_interval_ms_median: +med(ft).toFixed(2), frame_interval_ms_p95: +pct(ft, 0.95).toFixed(2), frame_interval_ms_max: +Math.max(...ft).toFixed(2), triangles: r.render.triangles }
    }).catch(e => ({ error: String(e) }))
  }
  await mark('end')
  await fetch('/result', { method: 'POST', body: JSON.stringify(r) })
  document.body.append(JSON.stringify(r))
}
run().catch(e => { R.error = String(e?.stack ?? e); return fetch('/result', { method: 'POST', body: JSON.stringify(R) }) })
