/**
 * PC measurement page (scripts/gpu-bench.ts serves it and collects the result).
 * Phases: GPU compute, GPU render alone, audio DSP offline load, realtime audio on the real output device
 * alone, then realtime audio + GPU render together. The realtime audio runs Table's production worklet
 * (worklet.js, RtGraph + shared kernels) into the default output device through a zero-gain node, so the
 * device path is real but nothing is heard. Each phase start is posted to /mark so the host can line up
 * GPU memory/utilisation samples taken outside the browser.
 */
import { gpuDevice, gpuMap, hueTint, MeshRenderer } from './gpu.ts'
import { tapBufferSize, tapsAt } from '../core/rtgraph.ts'
import { comparePixels, rasterize, unitNormals } from '../core/meshref.ts'

const med = (a: number[]) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)]!
const pct = (a: number[], p: number) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))]!
const R: any = {}
/** Phase start mark + the result so far (the host keeps the latest, so a hang still leaves evidence). */
const mark = (phase: string) => fetch('/mark', { method: 'POST', body: JSON.stringify({ phase, partial: R }) })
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

async function realtime(voices: number, secs: number, during?: (stop: () => boolean, node: AudioWorkletNode, plan: any) => Promise<any>) {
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
  const work = during ? during(() => stopped, node, p) : null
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

/**
 * Live view, the workspace's own path: the audio thread publishes the mesh_view inputs (taps) into a
 * SharedArrayBuffer after every block; each display frame reads them and draws the mesh on the GPU.
 * Measures frame pacing, how many frames saw new audio data, and how far the drawn audio time is ahead
 * of what the speaker is playing (tap time − getOutputTimestamp().contextTime).
 */
async function liveView(canvas: HTMLCanvasElement, voices: number, secs: number, studio: false | 'full' | 'no-ao' | 'no-ao-no-shadow' | 'sky-still' | 'sky-moving' | 'lens' | true = false) {
  const p = await (await fetch(`/plan?voices=${voices}&view=1`)).json()
  if (!p.mesh) return { error: 'no mesh in plan' }
  const isolated = (globalThis as any).crossOriginIsolated === true
  if (!isolated) return { error: 'page is not cross-origin isolated: no SharedArrayBuffer' }
  const mr = await MeshRenderer.create(canvas)
  if (!mr) return { error: 'no WebGPU' }
  const t0 = performance.now()
  mr.setMesh(new Float32Array(p.mesh.vertices), new Uint32Array(p.mesh.faces))
  await mr.done()
  // studio: the same form drawn by the studio renderer (Three.js on this device) every frame while the audio plays
  let sr: any = null
  if (studio) {
    const { StudioRenderer } = await import('./studio.ts')
    const c2 = document.createElement('canvas'); c2.style.width = `${canvas.clientWidth || 640}px`; c2.style.height = `${canvas.clientHeight || 400}px`; document.body.append(c2)
    sr = new StudioRenderer(c2, undefined, mr.gpuDevice)
    sr.setMesh(new Float32Array(p.mesh.vertices), new Uint32Array(p.mesh.faces))
    await sr.whenReady()
    if (studio === 'lens') sr.setLens(2, 0, 'agx') // depth of field on (mesh_view 0.1.19)
    if (studio === 'no-ao' || studio === 'no-ao-no-shadow') sr.setPost('smaa')
    if (studio === 'no-ao-no-shadow') sr.setShadows(false)
  }
  const upload_ms = performance.now() - t0
  const triangles = p.mesh.faces.length / 3
  const taps: { view: string; input: string }[] = p.taps ?? []
  const iTurn = taps.findIndex(x => x.input === 'turn'), iSwell = taps.findIndex(x => x.input === 'swell')
  const ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: p.audio_hz })
  await timed(ctx.audioWorklet.addModule('worklet.js'), 10000, 'addModule')
  const node = new AudioWorkletNode(ctx, 'renat-graph', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] })
  node.connect(new GainNode(ctx, { gain: 0 })).connect(ctx.destination)
  const sab = new SharedArrayBuffer(8 * tapBufferSize(64)), tb = new Float64Array(sab), cur = new Float64Array(64)
  node.port.postMessage({ type: 'taps', buffer: sab })
  delete p.mesh
  node.port.postMessage({ type: 'plan', plan: p })
  await timed(ctx.resume(), 5000, 'AudioContext.resume')
  await sleep(500)
  const frames: number[] = [], draw: number[] = [], lead: number[] = [], drawnLead: number[] = []
  let outsideHistory = 0
  let fresh = 0, lastSeq = tb[0]!, last = performance.now(), withheld = 0, swellMax = 0
  const end = performance.now() + secs * 1000
  while (performance.now() < end) {
    const got = await new Promise<boolean>(res => { const t = setTimeout(() => res(false), 100); requestAnimationFrame(() => { clearTimeout(t); res(true) }) })
    if (!got) withheld++
    const now = performance.now(); frames.push(now - last); last = now
    const seq = tb[0]!
    if (seq !== lastSeq) fresh++
    lastSeq = seq
    // audible moment = output timestamp advanced to now; draw the tap values recorded for that moment
    const ts = ctx.getOutputTimestamp?.()
    const audible = ts?.contextTime ? ts.contextTime + (performance.now() - ts.performanceTime!) / 1000 : NaN
    const newestClock = tb[(tb[3]!) + (((tb[0]! - 1) % tb[2]!) * (2 + taps.length))]!
    if (Number.isFinite(audible)) lead.push((newestClock - audible) * 1000)
    const oldestIdx = tb[0]! >= tb[2]! ? (tb[0]! % tb[2]!) : 0, oldestClock = tb[tb[3]! + oldestIdx * (2 + taps.length)]!
    if (Number.isFinite(audible) && (audible < oldestClock || audible > newestClock)) outsideHistory++
    tapsAt(tb, taps.length, Number.isFinite(audible) ? audible : Infinity, cur)
    drawnLead.push(Number.isFinite(audible) ? (Math.min(Math.max(audible, oldestClock), newestClock) - audible) * 1000 : NaN)
    const turn = cur[iTurn]!, swell = cur[iSwell]!
    swellMax = Math.max(swellMax, swell)
    const d0 = performance.now()
    // the sky: still (built once), or a sun moving every frame (its environment map rebuilt each time)
    if (sr && studio === 'sky-still') sr.setEnvironment('sky', 35, -40)
    if (sr && studio === 'sky-moving') sr.setEnvironment('sky', 5 + 40 * (0.5 + 0.5 * Math.sin(performance.now() / 1500)), -40)
    if (sr) await sr.draw(0.6 + turn * 2 * Math.PI, 0.5, hueTint(0.47), 1)
    else mr.draw(0.6 + turn * 2 * Math.PI, 0.5, hueTint(0.47), 1, swell)
    await mr.done()
    draw.push(performance.now() - d0)
  }
  await timed(ctx.close(), 5000, 'close').catch(() => undefined)
  const f = frames.slice(1)
  return {
    renderer: studio ? `studio ${studio === true ? 'full' : studio} (Three.js, shared device)` : 'plain', voices, triangles, upload_ms: +upload_ms.toFixed(1), taps: taps.length, frames: f.length, frames_withheld: withheld,
    frame_interval_ms_median: +med(f).toFixed(2), frame_interval_ms_p95: +pct(f, 0.95).toFixed(2), frame_interval_ms_max: +Math.max(...f).toFixed(2),
    frames_with_new_audio_data_pct: +((fresh / f.length) * 100).toFixed(1), draw_ms_median: +med(draw).toFixed(2), draw_ms_p95: +pct(draw, 0.95).toFixed(2),
    newest_block_lead_over_output_ms_median: lead.length ? +med(lead).toFixed(1) : null, newest_block_lead_over_output_ms_p95: lead.length ? +pct(lead, 0.95).toFixed(1) : null,
    drawn_lead_over_output_ms_median: +med(drawnLead.filter(Number.isFinite)).toFixed(2), drawn_lead_over_output_ms_max: +Math.max(...drawnLead.filter(Number.isFinite).map(Math.abs)).toFixed(2),
    frames_outside_history: outsideHistory, sync: 'draw the tap values recorded for the audible moment (tap history, getOutputTimestamp)',
    output_latency_ms: +(((ctx as any).outputLatency ?? NaN) * 1000).toFixed(1), swell_max: +swellMax.toFixed(3),
  }
}

async function run() {
  const r = R
  r.ua = navigator.userAgent; r.started = Date.now()
  // ?audio skips every GPU phase (machines without a usable WebGPU device still measure the audio phases)
  // ?pixels runs only the pixel check (GPU drawing against the CPU reference)
  const qs = new URLSearchParams(location.search), only = qs.has('pixels')
  const dev = qs.has('audio') ? null : await gpuDevice()
  const info = dev?.__info
  r.adapter = info ? { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description } : null
  let mr: MeshRenderer | null = null
  // ?studio: the studio renderer (Three.js) drawing RENAT's deformed form from the compute's own buffers on the
  // same device, against the read-back path: the same picture? how long a frame takes each way?
  // ?studio-live: where the studio's frame time goes while 64 voices play (the full chain, without occlusion, without
  // occlusion and shadows, and the plain view)
  // ?hands: what reading hands costs the page's thread, on this machine's GPU — inline against the worker (V2-IMPL-79)
  if (qs.has('hands')) {
    const { handCost } = await import('./hands.ts')
    for (const how of ['inline', 'worker', 'inline', 'worker'] as const) { const k = `hands_${how}`; try { (r[k] ??= []).push(await handCost('hand.jpg', how, 8)) } catch (e) { (r[k] ??= []).push({ error: String(e) }) } }
    await fetch('/result', { method: 'POST', body: JSON.stringify(r) }); return
  }
  if (dev && qs.has('studio-live')) {
    for (const v of ['full', 'lens', 'sky-still', 'sky-moving', 'no-ao', 'no-ao-no-shadow', false] as const) {
      const k = `live_${v === false ? 'plain' : v}`
      try { r[k] = await liveView(document.getElementById('cv') as HTMLCanvasElement, 64, 10, v) } catch (e) { r[k] = { error: String(e) } }
    }
    await fetch('/result', { method: 'POST', body: JSON.stringify(r) }); return
  }
  if (dev && qs.has('studio')) {
    try { r.studio = await studioCheck(dev) } catch (e) { r.studio = { error: String((e as Error)?.stack ?? e) } }
    // and the studio while 64 voices play (frames, draw time, A/V sync), beside the plain view's same measurement
    try { r.live_view_studio = await liveView(document.getElementById('cv') as HTMLCanvasElement, 64, 10, true) } catch (e) { r.live_view_studio = { error: String(e) } }
    try { r.live_view_plain = await liveView(document.getElementById('cv') as HTMLCanvasElement, 64, 10) } catch (e) { r.live_view_plain = { error: String(e) } }
    await fetch('/result', { method: 'POST', body: JSON.stringify(r) }); return
  }
  if (dev && !only) {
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

  // Pixels: the GPU's drawing of two meshes (a cube, a small twisted tube) against the CPU reference
  // (src/core/meshref.ts: same camera, transform, shading), at 320 × 200, several views.
  if (dev) {
    await mark('render-pixels')
    try {
      const cubeV: number[] = []
      for (let i = 0; i < 8; i++) cubeV.push(i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1)
      const cubeF = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]].flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!])
      const seg = 120, sides = 24, tp = new Float32Array(seg * sides * 3), ti = new Uint32Array((seg - 1) * sides * 6)
      for (let i = 0; i < seg; i++) for (let j = 0; j < sides; j++) {
        const u = i / (seg - 1), th = 4 * Math.PI * u, a = (2 * Math.PI * j) / sides, rr = 0.25 * (1 + 0.4 * Math.sin(10 * u)), o = (i * sides + j) * 3
        tp[o] = Math.cos(th) * (1 + rr * Math.cos(a)); tp[o + 1] = Math.sin(th) * (1 + rr * Math.cos(a)); tp[o + 2] = 1.5 * u + rr * Math.sin(a)
      }
      let q = 0
      for (let i = 0; i < seg - 1; i++) for (let j = 0; j < sides; j++) { const a0 = i * sides + j, a1 = i * sides + ((j + 1) % sides); ti.set([a0, a0 + sides, a1, a1, a0 + sides, a1 + sides], q); q += 6 }
      const pc = document.createElement('canvas'); pc.width = 8; pc.height = 8
      const pr = (await MeshRenderer.create(pc))!
      const cases: any[] = []
      for (const [name, pos, idx] of [['cube', new Float32Array(cubeV), new Uint32Array(cubeF)], ['tube', tp, ti]] as const) {
        pr.setMesh(pos, idx)
        for (const [yaw, pitch, scale, swell] of [[0, 0, 1, 0], [0.6, 0.5, 1, 0], [2.1, 0.9, 0.8, 0.05]] as const) {
          const tint = [0.5, 0.82, 0.78]
          const g = await pr.pixels(320, 200, yaw, pitch, tint, scale, swell)
          const c = rasterize(pos, idx, 320, 200, { yaw, pitch, tint, scale, swell })
          cases.push({ mesh: name, triangles: idx.length / 3, yaw, pitch, scale, swell, ...comparePixels(g, c) })
        }
      }
      // shapes: the GPU runs the field compiled to WGSL; the reference moves the vertices with the Rust engine's
      // CPU evaluation of the same expression (rust/renat-ir), then rasterizes them
      const rust = async (q: any) => { const x = await fetch('rust', { method: 'POST', body: JSON.stringify(q) }); if (!x.ok) throw new Error(await x.text()); return x.json() }
      const shaped: any[] = []
      try {
        pr.setMesh(tp, ti)
        const un = unitNormals(tp, ti)
        for (const [src, t, s] of [['p + n * 0.15 * (1 + s1)', 0, [0.5, 0, 0, 0]], ['p + n * 0.1 * sin(p.z * 8.0 + t * 3.0)', 0.7, [0, 0, 0, 0]],
          ['p + n * 0.12 * noise(p * 3.0 + vec3(t, t, t))', 1.3, [0, 0, 0, 0]], ['mix(p, normalize(p) * 1.2, s2)', 0, [0, 0.6, 0, 0]]] as const) {
          const f = await rust({ cmd: 'field', src, type: 'v3' })
          const m = await rust({ cmd: 'field_eval', src, vertices: Array.from(tp), normals: Array.from(un), t, s })
          const moved = Float32Array.from(m.vertices)
          for (const [yaw, pitch] of [[0.6, 0.5], [2.1, 0.9]] as const) {
            const tint = [0.5, 0.82, 0.78]
            const g = await pr.pixels(320, 200, yaw, pitch, tint, 1, 0, { wgsl: f.wgsl, t, s: [...s] })
            const c = rasterize(tp, ti, 320, 200, { yaw, pitch, tint, scale: 1, swell: 0, moved })
            const plain = rasterize(tp, ti, 320, 200, { yaw, pitch, tint, scale: 1, swell: 0 })
            shaped.push({ shape: src, t, s, yaw, pitch, ...comparePixels(g, c), moved_vs_plain_coverage_diff: comparePixels(c, plain).coverage_diff })
          }
        }
        // colours: the same, a colour field per vertex (with and without a shape, noise shared)
        for (const [shape, colour, t, s] of [['', 'vec3(0.5 + 0.5 * sin(p.z * 6.0 + t), 0.4, 0.5 + 0.5 * cos(p.x * 4.0))', 0.9, [0, 0, 0, 0]],
          ['p + n * 0.1 * noise(p * 3.0)', 'mix(vec3(1.0, 0.3, 0.1), vec3(0.1, 0.5, 1.0), noise(p * 5.0 + vec3(t, 0.0, 0.0)) * s3)', 0.4, [0, 0, 0.8, 0]]] as const) {
          const cf = await rust({ cmd: 'field', src: colour, type: 'v3', name: 'colour' })
          const cv = Float32Array.from((await rust({ cmd: 'field_eval', src: colour, vertices: Array.from(tp), normals: Array.from(un), t, s })).vertices)
          const sf = shape ? await rust({ cmd: 'field', src: shape, type: 'v3' }) : null
          const moved = shape ? Float32Array.from((await rust({ cmd: 'field_eval', src: shape, vertices: Array.from(tp), normals: Array.from(un), t, s })).vertices) : undefined
          for (const [yaw, pitch] of [[0.6, 0.5], [2.1, 0.9]] as const) {
            const tint = [0.5, 0.82, 0.78]
            const g = await pr.pixels(320, 200, yaw, pitch, tint, 1, 0, { wgsl: sf?.wgsl ?? '', colour: cf.wgsl, t, s: [...s] })
            const c = rasterize(tp, ti, 320, 200, { yaw, pitch, tint, scale: 1, swell: 0, ...(moved ? { moved } : {}), colours: cv })
            const plainColour = rasterize(tp, ti, 320, 200, { yaw, pitch, tint, scale: 1, swell: 0, ...(moved ? { moved } : {}) })
            shaped.push({ shape, colour, t, s, yaw, pitch, ...comparePixels(g, c), colour_vs_tint_mean: comparePixels(c, plainColour).colour_mean })
          }
        }
        // light fields: a vector toward the light per vertex (at the drawn position, with the drawn surface's normal)
        for (const [shape, light, t] of [['', 'normalize(vec3(2.0, 0.0, 1.0) - p) * 1.2', 0], ['', 'vec3(sin(t * 2.0), cos(t * 2.0), 0.5)', 0.8],
          ['p + n * 0.1 * sin(p.z * 8.0)', '(vec3(0.0, 0.0, 3.0) - p) * 0.4', 0]] as const) {
          const lf = await rust({ cmd: 'field', src: light, type: 'v3', name: 'light' })
          const sf = shape ? await rust({ cmd: 'field', src: shape, type: 'v3' }) : null
          const moved = shape ? Float32Array.from((await rust({ cmd: 'field_eval', src: shape, vertices: Array.from(tp), normals: Array.from(un), t, s: [0, 0, 0, 0] })).vertices) : undefined
          const drawnN = unitNormals(moved ?? tp, ti)
          const lv = Float32Array.from((await rust({ cmd: 'field_eval', src: light, vertices: Array.from(moved ?? tp), normals: Array.from(drawnN), t, s: [0, 0, 0, 0] })).vertices)
          for (const [yaw, pitch] of [[0.6, 0.5], [2.1, 0.9]] as const) {
            const tint = [0.5, 0.82, 0.78]
            const g = await pr.pixels(320, 200, yaw, pitch, tint, 1, 0, { wgsl: sf?.wgsl ?? '', light: lf.wgsl, t, s: [0, 0, 0, 0] })
            const c = rasterize(tp, ti, 320, 200, { yaw, pitch, tint, scale: 1, swell: 0, ...(moved ? { moved } : {}), lights: lv })
            const fixed = rasterize(tp, ti, 320, 200, { yaw, pitch, tint, scale: 1, swell: 0, ...(moved ? { moved } : {}) })
            shaped.push({ shape, light, t, yaw, pitch, ...comparePixels(g, c), light_vs_fixed_mean: comparePixels(c, fixed).colour_mean })
          }
        }
      } catch (e) { shaped.push({ skipped: String(e) }) }
      // motions: the vertices stepped by the GPU kernel against the Rust CPU reference of the same steps
      // (state after 2 s at 60 Hz, then 2 s more continued), then the drawing of the moved mesh
      const motions: any[] = []
      try {
        pr.setMesh(tp, ti)
        const hz = 60, dt = Math.fround(1 / hz)
        for (const row of [['l * 60.0 + (r - p) * 4.0 + normalize(r) * s1 * 20.0 * step(0.0, r.x)', 3.0], ['(r - p) * 30.0 + normalize(r) * s1 * 20.0', 3.0], ['-p * 2.0 - v * 0.3 + vec3(0.0, 0.0, s1)', 0.5], ['cross(v, vec3(0.0, 0.0, 1.0)) * 2.0 - p * 0.5 + n3', 0.2],
          ['vec3(noise(p * 2.0 + vec3(t, 0.0, 0.0)), noise(p * 2.0 + vec3(0.0, t, 0.0)), -0.5) * (1.0 + s2)', 1.0],
          // mesh_view 0.1.6 solids: falling onto a floor that rises with s2 (bounce 0.4), and a ball the form is pushed into
          ['vec3(0.0, 0.0, -9.8) + vec3(s1, 0.0, 0.0) * 3.0', 0.2, 'p.z + 0.6 - s2 * 0.3', 0.4], ['(r - p) * 6.0 - normalize(r) * s1 * 30.0 + l * 40.0', 1.0, '0.35 - length(p)', 0.0],
          // 0.1.11 a crowd: the form falls onto a floor and piles instead of flattening through itself
          ['vec3(0.0, 0.0, -9.8)', 0.5, 'p.z + 0.4', 0.0, 0.06],
          // 0.1.12 (rev 1): a wider spacing, pushed sideways by s1 — a dense pile (many points per cell, the 27 cells
          // overlap on hash slots) that blew apart before rev 1
          ['vec3(s1, 0.0, -9.8)', 0.5, 'p.z + 0.4', 0.0, 0.25, 1],
          // 0.1.13 (rev 2): the same pile, the crowd's sums in fixed point and the cells walked one after another
          ['vec3(s1, 0.0, -9.8)', 0.5, 'p.z + 0.4', 0.0, 0.25, 2]] as const) {
          const [src, damping] = row, solid = (row as readonly unknown[])[2] as string | undefined, bounce = (row as readonly unknown[])[3] as number | undefined
          const spacing = (row as readonly unknown[])[4] as number | undefined
          const rev = (row as readonly unknown[])[5] as number | undefined
          const sx = solid ? { solid, bounce, moving: true, friction: 0.08, ...(spacing ? { spacing } : {}), ...(rev ? { rev } : {}) } : {}
          const code = src.replace('n3', 'vec3(0.0, 0.0, 0.0)'), damp = Math.fround(Math.exp(-damping / hz))
          const k = await rust({ cmd: 'motion', src: code, ...sx })
          const sig = new Float32Array(240 * 4)
          for (let i = 0; i < 240; i++) { sig[i * 4] = Math.fround(Math.sin(i / 20)); sig[i * 4 + 1] = Math.fround(0.5 + 0.5 * Math.cos(i / 33)) }
          pr.resetMotion()
          await pr.stepMotion(k.wgsl, 0, sig.subarray(0, 480), dt, damp)
          const g1 = await pr.motionState()
          await pr.stepMotion(k.wgsl, 120, sig.subarray(480), dt, damp, sig.subarray(476, 480))
          const g2 = await pr.motionState()
          const c1 = Float32Array.from((await rust({ cmd: 'motion_run', src: code, ...sx, positions: Array.from(tp), faces: Array.from(ti), dt, damp, from: 0, sig: Array.from(sig.subarray(0, 480)) })).state)
          const c2 = Float32Array.from((await rust({ cmd: 'motion_run', src: code, ...sx, prev: Array.from(sig.subarray(476, 480)), state: Array.from(c1), rest: Array.from(tp), faces: Array.from(ti), dt, damp, from: 120, sig: Array.from(sig.subarray(480)) })).state)
          const diff = (a: Float32Array, b: Float32Array) => { let m = 0, moved = 0; for (let i = 0; i < a.length; i += 8) for (let c = 0; c < 3; c++) { m = Math.max(m, Math.abs(a[i + c]! - b[i + c]!)); moved = Math.max(moved, Math.abs(b[i + c]! - tp[(i / 8) * 3 + c]!)) } return { max_abs: m, moved_max: moved } }
          const pos2 = new Float32Array(tp.length); for (let i = 0; i < tp.length / 3; i++) for (let c = 0; c < 3; c++) pos2[i * 3 + c] = c2[i * 8 + c]!
          const tint = [0.5, 0.82, 0.78]
          const g = await pr.pixels(320, 200, 0.6, 0.5, tint, 1, 0, { wgsl: '', t: 4, s: [0, 0, 0, 0], motion: true })
          const c = rasterize(tp, ti, 320, 200, { yaw: 0.6, pitch: 0.5, tint, scale: 1, swell: 0, moved: pos2 })
          // a crowd: the same steps with the kernel forced to compare all pairs (the grid should change nothing)
          let grid_vs_all_pairs: unknown
          if (spacing) {
            const all = String(k.wgsl).replace('if (cc.w == 1) {', 'if (true) {')
            pr.resetMotion()
            await pr.stepMotion(all, 0, sig.subarray(0, 480), dt, damp)
            const a1 = await pr.motionState()
            await pr.stepMotion(all, 120, sig.subarray(480), dt, damp, sig.subarray(476, 480))
            const a2 = await pr.motionState()
            // and the grid once more: the same GPU gives the same steps (no race in the bins)
            pr.resetMotion()
            await pr.stepMotion(k.wgsl, 0, sig.subarray(0, 480), dt, damp)
            await pr.stepMotion(k.wgsl, 120, sig.subarray(480), dt, damp, sig.subarray(476, 480))
            const r2 = await pr.motionState()
            grid_vs_all_pairs = all === k.wgsl ? 'kernel not recognised' : { after_2s: diff(g1, a1), after_4s: diff(g2, a2), grid_again_4s: diff(g2, r2) }
          }
          motions.push({ motion: code, ...sx, damping, steps: '120 + 120', after_2s: diff(g1, c1), after_4s: diff(g2, c2), pixels: comparePixels(g, c), ...(spacing ? { grid_vs_all_pairs } : {}) })
        }
      } catch (e) { motions.push({ skipped: String(e) }) }
      // ?motions: stop after the motion checks (GPU against the CPU reference), e.g. on a software GPU
      if (qs.has('motions')) { r.motions = motions; await fetch('/result', { method: 'POST', body: JSON.stringify(r) }); return }
      // a large crowd's step time on this GPU (the grid: count, scan, fill, sort, step): points in a box at a density
      // of about 15 neighbours within the spacing, falling onto a floor (SwiftShader: a small one, few steps)
      try {
        const soft = /swiftshader/i.test(JSON.stringify(r.adapter ?? {}))
        const sizes = soft ? [2048] : [4096, 16384, 32768], steps = soft ? 4 : 60
        const sp = 0.05, hz = 60, dt = Math.fround(1 / hz), damp = Math.fround(Math.exp(-0.5 / hz))
        const falling = await rust({ cmd: 'motion', src: 'vec3(0.0, 0.0, -9.8)', solid: 'p.z + 1.0', bounce: 0, moving: true, friction: 0.1, spacing: sp, rev: 1 })
        // and held still (no force, no solid): the density stays what it was, so the cost per point should not grow
        const still = await rust({ cmd: 'motion', src: 'vec3(0.0, 0.0, 0.0)', spacing: sp, rev: 1 })
        // rev 2 (mesh_view 0.1.13): the sums in fixed point, the cells walked without the merge
        const falling2 = await rust({ cmd: 'motion', src: 'vec3(0.0, 0.0, -9.8)', solid: 'p.z + 1.0', bounce: 0, moving: true, friction: 0.1, spacing: sp, rev: 2 })
        const still2 = await rust({ cmd: 'motion', src: 'vec3(0.0, 0.0, 0.0)', spacing: sp, rev: 2 })
        const crowd_timing: unknown[] = []
        for (const [what, k] of [['falling onto a floor', falling], ['still', still], ['falling onto a floor (rev 2)', falling2], ['still (rev 2)', still2]] as const) for (const n of sizes) {
          const side = Math.cbrt(n * (4 / 3) * Math.PI * sp ** 3 / 15)
          let seed = n
          const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
          const pts = new Float32Array(n * 3)
          for (let i = 0; i < n; i++) { pts[i * 3] = Math.fround((rnd() - 0.5) * side); pts[i * 3 + 1] = Math.fround((rnd() - 0.5) * side); pts[i * 3 + 2] = Math.fround(rnd() * side - 0.9) }
          pr.setMesh(pts, new Uint32Array([0, 0, 0])); pr.resetMotion()
          const sig = new Float32Array(steps * 4)
          await pr.stepMotion(k.wgsl, 0, sig.subarray(0, 4), dt, damp) // the pipelines built
          const t0 = performance.now()
          await pr.stepMotion(k.wgsl, 1, sig, dt, damp)
          const ms = (performance.now() - t0) / steps
          crowd_timing.push({ what, points: n, steps, ms_per_step: Math.round(ms * 1000) / 1000, steps_per_60hz_frame: Math.floor(1000 / 60 / ms) })
        }
        r.crowd_timing = crowd_timing
        // where a crowd step's time goes: each pass left out in turn (the motion is then wrong; only the time is read)
        const crowd_profile: unknown[] = []
        for (const n of sizes) {
          const side = Math.cbrt(n * (4 / 3) * Math.PI * sp ** 3 / 15)
          let seed = n
          const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
          const pts = new Float32Array(n * 3)
          for (let i = 0; i < n; i++) { pts[i * 3] = Math.fround((rnd() - 0.5) * side); pts[i * 3 + 1] = Math.fround((rnd() - 0.5) * side); pts[i * 3 + 2] = Math.fround(rnd() * side - 0.9) }
          const time = async (skip: string[]) => {
            pr.setMesh(pts, new Uint32Array([0, 0, 0])); pr.resetMotion()
            ;(pr as any).skipPasses = skip.length ? new Set(skip) : null
            const sig = new Float32Array(steps * 4)
            await pr.stepMotion(falling.wgsl, 0, sig.subarray(0, 4), dt, damp)
            const t0 = performance.now(); await pr.stepMotion(falling.wgsl, 1, sig, dt, damp)
            ;(pr as any).skipPasses = null
            return (performance.now() - t0) / steps
          }
          const full = await time([]), row: Record<string, number> = { points: n, full_ms: Math.round(full * 1000) / 1000 }
          for (const p of ['clear', 'count', 'scan', 'fill', 'sort', 'step']) row[`without_${p}_ms`] = Math.round((await time([p])) * 1000) / 1000
          // the step pass itself: the 27-cell merge (kept for the all-pairs sum order) against walking the cells one
          // after another (same pairs, other order: bit-identity lost, a measurement only), and the pair loop with
          // the pair arithmetic taken out
          const seq = falling.wgsl.replace('    var jall = 0u;', '    var jall = 0u; var seqr = 0u;').replace(
            /for \(var r = 0u; r < nr; r\+\+\) \{ j = min\(j, head\[r\]\); \}[\s\S]*?cur\[r\] < end\[r\]\); \}\n\s*\}/,
            'if (seqr >= nr) { break; } jx = cur[seqr]; j = citem(jx); cur[seqr]++; if (cur[seqr] >= end[seqr]) { seqr++; }')
          const nomath = falling.wgsl.replace('      let dvec = q - pj;', '      cnt += u32(pj.x > 1e30); continue;\n      let dvec = q - pj;')
          const timeK = async (code: string) => {
            pr.setMesh(pts, new Uint32Array([0, 0, 0])); pr.resetMotion()
            const sig = new Float32Array(steps * 4)
            await pr.stepMotion(code, 0, sig.subarray(0, 4), dt, damp)
            const t0 = performance.now(); await pr.stepMotion(code, 1, sig, dt, damp)
            return Math.round(((performance.now() - t0) / steps) * 1000) / 1000
          }
          row.seq_cells_ms = seq !== falling.wgsl ? await timeK(seq) : -1
          row.no_pair_math_ms = nomath !== falling.wgsl ? await timeK(nomath) : -1
          crowd_profile.push(row)
        }
        r.crowd_profile = crowd_profile
      } catch (e) { r.crowd_timing = { skipped: String(e) } }
      // division and square root on this GPU: the raw WGSL operators and the corrected ones (motion.rs EXACT_WGSL)
      // against IEEE f32 (JavaScript's double result rounded to f32 is exactly rounded for f32 operands)
      try {
        const x = await rust({ cmd: 'exact_wgsl' }), N = 1 << 18, dev = (pr as any).device
        let seed = 12345
        const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296 }
        const a = new Float32Array(N), b = new Float32Array(N)
        for (let i = 0; i < N; i++) { a[i] = Math.fround((rnd() * 2 - 1) * 10 ** (rnd() * 8 - 4)); b[i] = Math.fround((rnd() * 2 - 1) * 10 ** (rnd() * 8 - 4)) }
        const code = x.wgsl + `
@group(0) @binding(0) var<storage, read> ia: array<f32>;
@group(0) @binding(1) var<storage, read> ib: array<f32>;
@group(0) @binding(2) var<storage, read_write> o: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> o2: array<vec2f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= arrayLength(&ia)) { return; }
  let aa = ia[i]; let bb = ib[i];
  o[i] = vec4f(aa / bb, xdiv(aa, bb), sqrt(abs(aa)), xsqrt(abs(aa)));
  // the correction from guesses up to 4 ulp off (as a less exact GPU would give)
  let off = i32(i % 9u) - 4;
  let q0 = bitcast<f32>(u32(i32(bitcast<u32>(aa / bb)) + off)); let y0 = bitcast<f32>(u32(i32(bitcast<u32>(sqrt(abs(aa)))) + off));
  o2[i] = vec2f(xdiv_from(aa, bb, q0), xsqrt_from(abs(aa), y0));
}`
        const G = (globalThis as any).GPUBufferUsage
        const mk = (data: Float32Array) => { const buf = dev.createBuffer({ size: data.byteLength, usage: G.STORAGE | G.COPY_DST }); dev.queue.writeBuffer(buf, 0, data); return buf }
        const ba = mk(a), bb = mk(b), bo = dev.createBuffer({ size: N * 16, usage: G.STORAGE | G.COPY_SRC }), rd = dev.createBuffer({ size: N * 16, usage: G.MAP_READ | G.COPY_DST })
        const bo2 = dev.createBuffer({ size: N * 8, usage: G.STORAGE | G.COPY_SRC }), rd2 = dev.createBuffer({ size: N * 8, usage: G.MAP_READ | G.COPY_DST })
        const pipe = dev.createComputePipeline({ layout: 'auto', compute: { module: dev.createShaderModule({ code }), entryPoint: 'main' } })
        const bg = dev.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [ba, bb, bo, bo2].map((buffer, binding) => ({ binding, resource: { buffer } })) })
        const enc = dev.createCommandEncoder(), pass = enc.beginComputePass(); pass.setPipeline(pipe); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(Math.ceil(N / 64)); pass.end()
        enc.copyBufferToBuffer(bo, 0, rd, 0, N * 16); enc.copyBufferToBuffer(bo2, 0, rd2, 0, N * 8); dev.queue.submit([enc.finish()])
        await rd.mapAsync(1); const o = new Float32Array(rd.getMappedRange().slice(0)); rd.unmap()
        await rd2.mapAsync(1); const o2 = new Float32Array(rd2.getMappedRange().slice(0)); rd2.unmap()
        let fromOff = [0, 0]
        const bad = [0, 0, 0, 0], worst = [0, 0, 0, 0], ulps = (u: number, v: number) => { const f = new Float32Array([u, v]), i = new Int32Array(f.buffer); return Math.abs(i[0]! - i[1]!) }
        for (let i = 0; i < N; i++) {
          const ref = [Math.fround(a[i]! / b[i]!), Math.fround(a[i]! / b[i]!), Math.fround(Math.sqrt(Math.abs(a[i]!))), Math.fround(Math.sqrt(Math.abs(a[i]!)))]
          for (let c = 0; c < 4; c++) if (o[i * 4 + c] !== ref[c]) { bad[c]!++; worst[c] = Math.max(worst[c]!, ulps(o[i * 4 + c]!, ref[c]!)) }
          if (o2[i * 2] !== ref[0]) fromOff[0]!++
          if (o2[i * 2 + 1] !== ref[2]) fromOff[1]!++
        }
        r.exact_arith = { n: N, div_raw_wrong: bad[0], div_raw_worst_ulp: worst[0], div_exact_wrong: bad[1], div_exact_worst_ulp: worst[1], sqrt_raw_wrong: bad[2], sqrt_raw_worst_ulp: worst[2], sqrt_exact_wrong: bad[3], sqrt_exact_worst_ulp: worst[3], from_4_ulp_off_div_wrong: fromOff[0], from_4_ulp_off_sqrt_wrong: fromOff[1] }
      } catch (e) { r.exact_arith = { skipped: String(e) } }
      r.render_pixels = { size: '320x200', reference: 'CPU (src/core/meshref.ts), pixel centres', cases, shaped, motions }
    } catch (e) { r.render_pixels = { error: String(e) } }
  }
  if (only) { await fetch('/result', { method: 'POST', body: JSON.stringify(r) }); return }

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
      // Saturating GPU load: draw the 1M-triangle mesh again as soon as the queue finishes the last one.
      // Not paced by requestAnimationFrame, which a background/occluded window withholds.
      const ft: number[] = []
      let f = 0
      while (!stop()) {
        const t = performance.now()
        m.draw(f++ * 0.03, 0.5)
        await m.done()
        ft.push(performance.now() - t)
      }
      return { pacing: 'queue-done (saturating)', draws: ft.length, draw_ms_median: +med(ft).toFixed(2), draw_ms_p95: +pct(ft, 0.95).toFixed(2), draw_ms_max: +Math.max(...ft).toFixed(2), triangles: r.render.triangles }
    }).catch(e => ({ error: String(e) }))
  }
  // Jumps and repeats on the real device (the 2026-12-10 sound features): 16 voices; a seek (wait for arrival, then 0.3 s) to a varying
  // position (fresh graph fast-forwarded silently, budgeted per callback, then a 5 ms cross-fade), then a
  // 1 s repeat for 10 s (2 ms fade at every wrap). Underruns come from playback statistics before/after.
  // jumps the workspace's way (seek worker: full-speed fast-forward off the audio thread, the worklet
  // imports the state), for a light and a heavy work; then the in-worklet path (fallback) on the light one
  const seekPhase = (voices: number, viaWorker: boolean) => realtime(voices, 10, async (stop, node, p) => {
    const got: any[] = [], waits: number[] = [], workerMs: number[] = []
    let arrived: (() => void) | null = null
    node.port.addEventListener('message', e => { if (e.data.type === 'sought') { got.push(e.data); arrived?.() } })
    const w = viaWorker ? new Worker('seek-worker.js') : null
    let k = 0
    while (!stop()) {
      const at = 1 + ((k++ * 7.3) % Math.max(1, p.duration_s - 2)), t = performance.now()
      let state: unknown = undefined
      if (w) {
        const r: any = await new Promise(res => { w.onmessage = e => res(e.data); w.postMessage({ id: k, plan: p, at_s: at }) })
        if (r.error) throw new Error(r.error)
        state = r.state; workerMs.push(r.ms)
      }
      node.port.postMessage({ type: 'seek', plan: p, at_s: at, ...(state ? { state } : {}) })
      const ok = await new Promise<boolean>(res => { const to = setTimeout(() => res(false), 3000); arrived = () => { clearTimeout(to); res(true) } })
      arrived = null
      if (ok) waits.push(performance.now() - t)
      await sleep(300)
    }
    w?.terminate()
    const calls = got.map(x => x.ff_calls), mx = got.map(x => x.ff_ms_max)
    return { path: viaWorker ? 'seek worker' : 'in the worklet', seeks_sent: k, seeks_arrived: got.length,
      arrival_ms_median: waits.length ? +med(waits).toFixed(1) : null, arrival_ms_max: waits.length ? +Math.max(...waits).toFixed(1) : null,
      worker_ms_median: workerMs.length ? +med(workerMs).toFixed(1) : null,
      ff_callbacks_median: calls.length ? med(calls) : null, ff_callbacks_max: calls.length ? Math.max(...calls) : null,
      slowest_ff_callback_ms_median: mx.length ? med(mx) : null, slowest_ff_callback_ms_max: mx.length ? Math.max(...mx) : null,
      callback_budget_ms: +((128 / p.audio_hz) * 1000).toFixed(3), ff_rate_last: got.at(-1)?.ff_rate ?? null, clock: got.at(-1)?.clock ?? null }
  })
  await mark('audio-seek')
  try { r.audio_seek = await seekPhase(16, true) } catch (e) { r.audio_seek = { error: String(e) } }
  await mark('audio-seek-heavy')
  try { r.audio_seek_heavy = await seekPhase(64, true) } catch (e) { r.audio_seek_heavy = { error: String(e) } }
  await mark('audio-seek-inworklet')
  try { r.audio_seek_inworklet = await seekPhase(16, false) } catch (e) { r.audio_seek_inworklet = { error: String(e) } }
  await mark('audio-loop')
  try {
    r.audio_loop = await realtime(16, 10, async (stop, node, p) => {
      const got: any[] = []
      node.port.addEventListener('message', e => { if (e.data.type === 'loop' || e.data.type === 'loop-ready') got.push(e.data) })
      const a = Math.min(2, p.duration_s / 3), b = a + 1
      node.port.postMessage({ type: 'loop', plan: p, a_s: a, b_s: b })
      while (!stop()) await sleep(100)
      return { a_s: a, b_s: b, loop_answers: got }
    })
  } catch (e) { r.audio_loop = { error: String(e) } }
  // Edits while playing (the worklet's plan swap with state carried over): 64 voices, a new plan every
  // 0.5 s, cycling now / at the next 0.25 s boundary / held then fired ("보류된 변경 반영").
  await mark('audio-swap')
  try {
    r.audio_swap = await realtime(64, 10, async (stop, node, p) => {
      const kinds: Record<string, number> = {}
      node.port.addEventListener('message', e => { const t = e.data.type; if (t !== 'time') kinds[t] = (kinds[t] ?? 0) + 1 })
      let k = 0
      while (!stop()) {
        const mode = k++ % 3
        if (mode === 0) node.port.postMessage({ type: 'plan', plan: p })
        else if (mode === 1) node.port.postMessage({ type: 'plan', plan: p, every_s: 0.25 })
        else { node.port.postMessage({ type: 'plan', plan: p, hold: true }); await sleep(200); node.port.postMessage({ type: 'fire' }) }
        await sleep(mode === 2 ? 300 : 500)
      }
      await sleep(300)
      return { plans_sent: k, answers: kinds }
    })
  } catch (e) { r.audio_swap = { error: String(e) } }
  // a long piece (the same 64-voice load stretched to 120 s): the worker runs through it in the background
  // (half a core) while the sound plays; does that cost underruns, and how quick is a jump to 100 s then?
  await mark('audio-warm')
  try {
    r.audio_warm = await realtime(64, 12, async (stop, _node, p0) => {
      const w = new Worker('seek-worker.js')
      w.postMessage({ warm: { ...p0, duration_s: 120 } })
      while (!stop()) await sleep(100)
      w.terminate()
      return { piece_s: 120, warm_s: 12, what: 'background run-through only (10 ms work, 10 ms rest)' }
    })
  } catch (e) { r.audio_warm = { error: String(e) } }
  // then, separately, the worst case it leaves: a jump 100 s into the long piece computed at full speed
  // (one core busy for ~20 s) while 64 voices play
  await mark('audio-farjump')
  try {
    r.audio_farjump = await realtime(64, 1, async (_stop, _node, p0) => {
      const p = { ...p0, duration_s: 120 }, w = new Worker('seek-worker.js'), t = performance.now()
      const res: any = await new Promise(rs => { w.onmessage = e => rs(e.data); w.postMessage({ id: 1, plan: p, at_s: 100 }) })
      w.terminate()
      return { piece_s: 120, jump_to_s: 100, jump_ms: +(performance.now() - t).toFixed(1), worker_ms: res.ms, from_s: res.from_s, error: res.error ?? null }
    })
  } catch (e) { r.audio_farjump = { error: String(e) } }
  if (dev) {
    await mark('live-view')
    try { r.live_view = await liveView(document.getElementById('cv') as HTMLCanvasElement, 64, 10) } catch (e) { r.live_view = { error: String(e) } }
  }
  await mark('end')
  await fetch('/result', { method: 'POST', body: JSON.stringify(r) })
  document.body.append(JSON.stringify(r))
}
run().catch(e => { R.error = String(e?.stack ?? e); return fetch('/result', { method: 'POST', body: JSON.stringify(R) }) })

/** ?studio (see run): zero-copy (shared device) against read-back, the same deformed tube, the same camera. */
async function studioCheck(dev: any): Promise<unknown> {
  const { StudioRenderer } = await import('./studio.ts')
  const rust = async (q: any) => { const x = await fetch('rust', { method: 'POST', body: JSON.stringify(q) }); if (!x.ok) throw new Error(await x.text()); return x.json() }
  const mk = (w: number, h: number) => { const c = document.createElement('canvas'); c.style.width = `${w}px`; c.style.height = `${h}px`; c.width = w; c.height = h; document.body.append(c); return c }
  // a tube of 160 × 32 (5120 points) bent by a moving shape field
  const seg = 160, sides = 32, verts: number[][] = [], faces: number[][] = []
  for (let i = 0; i < seg; i++) { const u = i / (seg - 1), th = 2 * Math.PI * 2.5 * u, c = [Math.cos(th), Math.sin(th), 1.4 * u]; for (let j = 0; j < sides; j++) { const a = (2 * Math.PI * j) / sides, n = [Math.cos(th) * Math.cos(a), Math.sin(th) * Math.cos(a), Math.sin(a)]; verts.push([c[0]! + 0.22 * n[0]!, c[1]! + 0.22 * n[1]!, c[2]! + 0.22 * n[2]!]) } }
  for (let i = 0; i < seg - 1; i++) for (let j = 0; j < sides; j++) { const a0 = i * sides + j, a1 = i * sides + ((j + 1) % sides); faces.push([a0, a0 + sides, a1], [a1, a0 + sides, a1 + sides]) }
  const f = await rust({ cmd: 'field', src: 'p + n * 0.08 * sin(p.z * 9.0 + t * 4.0)', type: 'v3' })
  // and the work's colour expression, computed in the same pass (vertex colours of the physical material)
  const cf = await rust({ cmd: 'field', src: 'vec3(0.55 + 0.45 * sin(p.z * 6.0), 0.35, 0.75 - 0.3 * sin(p.z * 6.0))', type: 'v3', name: 'colour' })
  const out: any = { points: verts.length }
  // shareDevice: the studio on RENAT's device; zeroCopy: drawing its buffers as they are (else read back and uploaded)
  const run = async (zeroCopy: boolean, shareDevice = zeroCopy, oneSize = false) => {
    const st = (await MeshRenderer.create(mk(320, 200)))!
    // errors the device reports without throwing (a pass that silently does nothing shows up here)
    const errs: string[] = []
    st.gpuDevice.addEventListener?.('uncapturederror', (e: any) => { if (errs.length < 5) errs.push(String(e.error?.message ?? e)) })
    st.setMesh(verts, faces)
    const sr = new StudioRenderer(mk(640, 400), undefined, shareDevice ? st.gpuDevice : undefined)
    sr.setMesh(verts, faces)
    await sr.whenReady()
    const shared = sr.sharesDevice(st.gpuDevice)
    const times: number[] = []
    let pic = ''
    for (let k = 0; k < 40; k++) {
      const field = { wgsl: f.wgsl, colour: cf.wgsl, t: k / 60, s: [0, 0, 0, 0] }
      const t0 = performance.now()
      if (zeroCopy && shared) { const g = st.deformInPlace(field); if (g) sr.bindGpuForm(g.pos, g.nrm, g.count, g.col) }
      else { const d = await st.deformed(field); if (d) sr.setDeformed(d.pos, d.nrm, d.col) }
      if (oneSize) await sr.capture(0.6, 0.5, undefined, 1, 640, 400); else await sr.draw(0.6, 0.5)
      await dev.queue.onSubmittedWorkDone()
      times.push(performance.now() - t0)
      // read in the same task as drawn (a shown WebGPU canvas can be empty)
      if (k === 39) pic = await sr.capture(0.6, 0.5, undefined, 1, 640, 400)
    }
    times.sort((a, b) => a - b)
    // the same last frame through each stage of the post chain (which stage makes the shared device differ)
    const stages: Record<string, string> = {}
    for (const m of ['none', 'smaa', 'full'] as const) { sr.setPost(m); stages[m] = await sr.capture(0.6, 0.5, undefined, 1, 640, 400) }
    // which adapter each device came from (Chrome may give Three.js's compatibility-level request another backend)
    const info = (d: any) => { const i = d?.adapterInfo ?? d?.__info ?? {}; return { vendor: i.vendor, architecture: i.architecture, description: i.description, device: i.device, maxStorageBuffersPerShaderStage: d?.limits?.maxStorageBuffersPerShaderStage, maxColorAttachments: d?.limits?.maxColorAttachments } }
    const adapters = { renat: info(st.gpuDevice), studio: info((sr as any).renderer?.backend?.device) }
    const backendName = await sr.backend
    sr.dispose(); st.dispose() // each run gives its GPU memory back (the live measurement after them is not burdened)
    return { adapters, compat: sr.compatibilityMode, stages, shared, backend: backendName, frame_ms_p50: +times[20]!.toFixed(2), frame_ms_p95: +times[38]!.toFixed(2), picture: pic, device_errors: errs, features: [...(st.gpuDevice.features ?? [])].length }
  }
  const zc = await run(true), rb = await run(false)
  // which part makes a difference: the shared device (read back, drawn on RENAT's device), or the zero-copy
  // binding (the same again, done last, so the order is not the cause)
  const rbShared = await run(false, true), zcLast = await run(true)
  // the renderer resized between its view size and the capture size every frame (draw, then capture): is that it?
  const zcOneSize = await run(true, true, true), rbOneSize = await run(false, false, true)
  // a single resize (as a window resize does): drawn at another size for a few frames, then 40 at the capture size
  const resizedOnce = await (async () => {
    const st = (await MeshRenderer.create(mk(320, 200)))!
    st.setMesh(verts, faces)
    const sr = new StudioRenderer(mk(640, 400), undefined)
    sr.setMesh(verts, faces); await sr.whenReady()
    let pic = ''
    for (let k = 0; k < 44; k++) {
      const field = { wgsl: f.wgsl, colour: cf.wgsl, t: (k - 4) / 60, s: [0, 0, 0, 0] }
      const d = await st.deformed(field); if (d) sr.setDeformed(d.pos, d.nrm, d.col)
      if (k < 4) await sr.capture(0.6, 0.5, undefined, 1, 960, 600) // the other size first
      else pic = await sr.capture(0.6, 0.5, undefined, 1, 640, 400)
    }
    sr.dispose(); st.dispose()
    return pic
  })()
  // the same picture both ways (decoded and compared pixel by pixel)
  const px = async (u: string) => { const im = new Image(); im.src = u; await im.decode(); const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const g = c.getContext('2d')!; g.drawImage(im, 0, 0); return g.getImageData(0, 0, c.width, c.height).data }
  const a = await px(zc.picture), b = await px(rb.picture)
  let worst = 0, differ = 0, lit = 0
  for (let i = 0; i < a.length; i += 4) { const d = Math.max(Math.abs(a[i]! - b[i]!), Math.abs(a[i + 1]! - b[i + 1]!), Math.abs(a[i + 2]! - b[i + 2]!)); worst = Math.max(worst, d); if (d > 2) differ++; if (a[i]! + a[i + 1]! + a[i + 2]! > 120) lit++ }
  out.zero_copy = { ...zc, picture: undefined, stages: undefined }; out.readback = { ...rb, picture: undefined, stages: undefined }
  // where they differ: a picture of |a − b| ×4 (for finding the cause, e.g. bounds, normals, colour)
  const dc = document.createElement('canvas'); dc.width = 640; dc.height = 400
  const dg = dc.getContext('2d')!, di = dg.createImageData(640, 400)
  let sumDiffX = 0, sumDiffY = 0
  for (let i = 0; i < a.length; i += 4) {
    for (let c = 0; c < 3; c++) di.data[i + c] = Math.min(255, Math.abs(a[i + c]! - b[i + c]!) * 4)
    di.data[i + 3] = 255
    if (Math.max(Math.abs(a[i]! - b[i]!), Math.abs(a[i + 1]! - b[i + 1]!), Math.abs(a[i + 2]! - b[i + 2]!)) > 2) { sumDiffX += (i / 4) % 640; sumDiffY += Math.floor(i / 4 / 640) }
  }
  dg.putImageData(di, 0, 0)
  out.compare = { pixels: a.length / 4, worst_channel_diff: worst, pixels_differing_over_2: differ, lit_pixels: lit, differing_centre: differ ? [Math.round(sumDiffX / differ), Math.round(sumDiffY / differ)] : null }
  const pairDiff = async (u: string, v: string) => { const x = await px(u), y = await px(v); let n = 0; for (let i = 0; i < x.length; i += 4) if (Math.max(Math.abs(x[i]! - y[i]!), Math.abs(x[i + 1]! - y[i + 1]!), Math.abs(x[i + 2]! - y[i + 2]!)) > 2) n++; return n }
  const differs = async (u: string) => { const x = await px(u); let n = 0; for (let i = 0; i < x.length; i += 4) if (Math.max(Math.abs(x[i]! - b[i]!), Math.abs(x[i + 1]! - b[i + 1]!), Math.abs(x[i + 2]! - b[i + 2]!)) > 2) n++; return n }
  out.isolate = { resized_once_vs_one_size: await pairDiff(resizedOnce, rbOneSize.picture), zero_copy_one_size_vs_separate_one_size: await pairDiff(zcOneSize.picture, rbOneSize.picture), separate_one_size_vs_separate: await differs(rbOneSize.picture), readback_on_shared_device: await differs(rbShared.picture), zero_copy_again_last: await differs(zcLast.picture), zero_copy_vs_itself: await (async () => { const x = await px(zc.picture), y = await px(zcLast.picture); let n = 0; for (let i = 0; i < x.length; i += 4) if (Math.max(Math.abs(x[i]! - y[i]!), Math.abs(x[i + 1]! - y[i + 1]!), Math.abs(x[i + 2]! - y[i + 2]!)) > 2) n++; return n })() }
  out.stages = { compat_shared: zc.compat, compat_separate: rb.compat } as Record<string, unknown>
  for (const m of ['none', 'smaa', 'full']) (out.stages as any)[`shared_vs_separate_${m}`] = await pairDiff((zc.stages as any)[m], (rb.stages as any)[m])
  out.picture_stage_none_shared = (zc.stages as any).none; out.picture_stage_none_separate = (rb.stages as any).none
  zc.stages = rb.stages = rbShared.stages = zcLast.stages = zcOneSize.stages = rbOneSize.stages = undefined as any
  out.picture_resized_once = resizedOnce; out.picture_one_size = rbOneSize.picture
  // what a lane shows: 40 frames drawn at its own size, then read; and the same after a priming resize first
  const laneLike = async (prime: boolean, noAo = false) => {
    const st = (await MeshRenderer.create(mk(320, 200)))!
    st.setMesh(verts, faces)
    const sr = new StudioRenderer(mk(640, 400), undefined)
    sr.setMesh(verts, faces); await sr.whenReady()
    if (noAo) sr.setPost('smaa')
    if (prime) for (let k = 0; k < 4; k++) await sr.capture(0.6, 0.5, undefined, 1, 1280, 800)
    let pic = ''
    for (let k = 0; k < 40; k++) {
      const d = await st.deformed({ wgsl: f.wgsl, colour: cf.wgsl, t: k / 60, s: [0, 0, 0, 0] }); if (d) sr.setDeformed(d.pos, d.nrm, d.col)
      if (k < 39) await sr.draw(0.6, 0.5); else pic = await sr.drawAndRead(0.6, 0.5)
    }
    sr.dispose(); st.dispose()
    return pic
  }
  const laneA = await laneLike(false), laneB = await laneLike(true)
  const laneC = await laneLike(false, true), laneD = await laneLike(true, true)
  out.lane = { device_pixel_ratio: devicePixelRatio, lane_vs_lane_primed: await pairDiff(laneA, laneB), without_occlusion: await pairDiff(laneC, laneD) }
  out.picture_lane = laneA; out.picture_lane_primed = laneB
  out.picture_readback_shared = rbShared.picture
  out.picture_zero_copy = zc.picture
  out.picture_readback = rb.picture
  out.picture_difference = dc.toDataURL('image/png')
  // the cost of the round trip by size: the same deforming tube at 5k, 41k and 164k points, studio frames with the
  // form drawn in place against read back and uploaded (frame time includes the deform and the draw)
  try {
    const sweep: unknown[] = []
    for (const [sg, sd] of [[160, 32], [640, 64], [1280, 128]] as const) {
      const vs: number[][] = [], fs: number[][] = []
      for (let i = 0; i < sg; i++) { const u = i / (sg - 1), th = 2 * Math.PI * 2.5 * u, c = [Math.cos(th), Math.sin(th), 1.4 * u]; for (let j = 0; j < sd; j++) { const a = (2 * Math.PI * j) / sd, n = [Math.cos(th) * Math.cos(a), Math.sin(th) * Math.cos(a), Math.sin(a)]; vs.push([c[0]! + 0.22 * n[0]!, c[1]! + 0.22 * n[1]!, c[2]! + 0.22 * n[2]!]) } }
      for (let i = 0; i < sg - 1; i++) for (let j = 0; j < sd; j++) { const a0 = i * sd + j, a1 = i * sd + ((j + 1) % sd); fs.push([a0, a0 + sd, a1], [a1, a0 + sd, a1 + sd]) }
      const row: Record<string, unknown> = { points: vs.length }
      for (const zero of [true, false]) {
        const st = (await MeshRenderer.create(mk(320, 200)))!
        st.setMesh(vs, fs)
        const sr = new StudioRenderer(mk(640, 400), undefined, zero ? st.gpuDevice : undefined)
        sr.setMesh(vs, fs); await sr.whenReady()
        const ts: number[] = []
        for (let k = 0; k < 24; k++) {
          const field = { wgsl: f.wgsl, colour: cf.wgsl, t: k / 60, s: [0, 0, 0, 0] }
          const t0 = performance.now()
          if (zero) { const g = st.deformInPlace(field); if (g) sr.bindGpuForm(g.pos, g.nrm, g.count, g.col) }
          else { const d = await st.deformed(field); if (d) sr.setDeformed(d.pos, d.nrm, d.col) }
          await sr.draw(0.6, 0.5)
          await st.gpuDevice.queue.onSubmittedWorkDone()
          if (!zero) await (sr as any).renderer.backend.device.queue.onSubmittedWorkDone()
          ts.push(performance.now() - t0)
        }
        ts.splice(0, 4); ts.sort((a, b) => a - b)
        row[zero ? 'zero_copy_ms_p50' : 'readback_ms_p50'] = +ts[Math.floor(ts.length / 2)]!.toFixed(2)
        // the round trip alone (no drawing): deform and hand the form to the studio, until the GPU is done
        const tx: number[] = []
        for (let k = 0; k < 24; k++) {
          const field = { wgsl: f.wgsl, colour: cf.wgsl, t: k / 60, s: [0, 0, 0, 0] }
          const t0 = performance.now()
          if (zero) { const g = st.deformInPlace(field); if (g) sr.bindGpuForm(g.pos, g.nrm, g.count, g.col) }
          else { const d = await st.deformed(field); if (d) sr.setDeformed(d.pos, d.nrm, d.col) }
          await st.gpuDevice.queue.onSubmittedWorkDone()
          tx.push(performance.now() - t0)
        }
        tx.splice(0, 4); tx.sort((a, b) => a - b)
        row[zero ? 'zero_copy_transfer_ms_p50' : 'readback_transfer_ms_p50'] = +tx[Math.floor(tx.length / 2)]!.toFixed(3)
        sr.dispose()
      }
      sweep.push(row)
    }
    out.size_sweep = sweep
  } catch (e) { out.size_sweep = { error: String((e as Error)?.stack ?? e) } }
  // the work's light expression in the studio (a light from above): the values drawn in place equal the read-back
  // ones, and faces turned away from it (sideways) are darker than faces along it (|n·l|, as in the plain view)
  try {
    const lf = await rust({ cmd: 'field', src: 'vec3(0.0, 0.0, 1.0)', type: 'v3', name: 'light' })
    const st = (await MeshRenderer.create(mk(320, 200)))!
    st.setMesh(verts, faces)
    const field = { wgsl: '', light: lf.wgsl, t: 0, s: [0, 0, 0, 0] }
    const g = st.deformInPlace(field)!
    const rb2 = dev.createBuffer({ size: g.count * 16, usage: 1 | 8 }) // MAP_READ | COPY_DST
    const enc = st.gpuDevice.createCommandEncoder(); enc.copyBufferToBuffer(g.lit, 0, rb2, 0, g.count * 16); st.gpuDevice.queue.submit([enc.finish()])
    await rb2.mapAsync(1); const inPlace = new Float32Array(rb2.getMappedRange().slice(0)); rb2.unmap()
    const d = (await st.deformed(field))!
    // the light vector per vertex (both paths the same bytes); the brightness the plain view's rule gives at each vertex
    let same = 0, top = 0, nt = 0, bottom = 0, nb = 0, side = 0, ns = 0
    for (let i = 0; i < g.count; i++) {
      if (inPlace[i * 4] === d.lit![i * 4] && inPlace[i * 4 + 1] === d.lit![i * 4 + 1] && inPlace[i * 4 + 2] === d.lit![i * 4 + 2]) same++
      const nl = Math.hypot(d.nrm[i * 4]!, d.nrm[i * 4 + 1]!, d.nrm[i * 4 + 2]!) || 1
      const b = 0.25 + 0.75 * Math.abs((d.nrm[i * 4]! * d.lit![i * 4]! + d.nrm[i * 4 + 1]! * d.lit![i * 4 + 1]! + d.nrm[i * 4 + 2]! * d.lit![i * 4 + 2]!) / nl)
      const nz = d.nrm[i * 4 + 2]! / nl
      if (nz > 0.7) { top += b; nt++ } else if (nz < -0.7) { bottom += b; nb++ } else if (Math.abs(nz) < 0.2) { side += b; ns++ }
    }
    const sr = new StudioRenderer(mk(640, 400), undefined, st.gpuDevice)
    sr.setMesh(verts, faces); await sr.whenReady()
    sr.bindGpuForm(g.pos, g.nrm, g.count, g.col, g.lit)
    const pic = await sr.capture(0.6, 0.5, undefined, 1, 640, 400)
    out.light = { vertices: g.count, in_place_equals_read_back: same, facing_up_mean: +(top / nt).toFixed(3), facing_down_mean: +(bottom / nb).toFixed(3), sideways_mean: +(side / ns).toFixed(3), expected: 'up and down near 1 (|n·l| lights both faces, as the plain view), sideways near 0.25-0.4' }
    out.picture_light = pic
  } catch (e) { out.light = { error: String((e as Error)?.stack ?? e) } }
  // grains: a crowd falls on a floor (motion rev 2, as mesh_view 0.1.13+); the grains drawn from the GPU state
  // buffer as it is, against grains placed from the read-back state — the same picture?
  const hz = 240, dt = Math.fround(1 / hz), damp = Math.fround(Math.exp(-0.5 / hz))
  const tp = Float32Array.from(verts.flat()), ti = Uint32Array.from(faces.flat())
  const k = await rust({ cmd: 'motion', src: 'vec3(0.0, 0.0, -9.8)', solid: 'p.z + 0.2', bounce: 0, moving: true, friction: 0.08, spacing: 0.08, rev: 2 })
  const grainsRun = async (zeroCopy: boolean) => {
    const st = (await MeshRenderer.create(mk(320, 200)))!
    st.setMesh(verts, faces)
    st.resetMotion()
    await st.stepMotion(k.wgsl, 0, new Float32Array(240 * 4), dt, damp)
    const sr = new StudioRenderer(mk(640, 400), undefined, st.gpuDevice)
    sr.setMesh(tp, ti)
    await sr.whenReady()
    const ms = st.motionBuffer()!
    const t0 = performance.now()
    if (zeroCopy) sr.showGrains(0.04, ms.count, ms.buf)
    else { sr.showGrains(0.04, ms.count, null); sr.setGrainsFrom(await st.motionState()) }
    await sr.draw(0.6, 0.35)
    await dev.queue.onSubmittedWorkDone()
    const ms1 = performance.now() - t0
    const pic = await sr.capture(0.6, 0.35, undefined, 1, 640, 400)
    return { ms: +ms1.toFixed(2), picture: pic }
  }
  try {
    const gz = await grainsRun(true), gr = await grainsRun(false)
    const a2 = await px(gz.picture), b2 = await px(gr.picture)
    let w2 = 0, d2 = 0, l2 = 0
    for (let i = 0; i < a2.length; i += 4) { const d = Math.max(Math.abs(a2[i]! - b2[i]!), Math.abs(a2[i + 1]! - b2[i + 1]!), Math.abs(a2[i + 2]! - b2[i + 2]!)); w2 = Math.max(w2, d); if (d > 8) d2++; if (a2[i]! + a2[i + 1]! + a2[i + 2]! > 120) l2++ }
    out.grains = { points: verts.length, zero_copy_ms: gz.ms, readback_ms: gr.ms, worst_channel_diff: w2, pixels_differing_over_8: d2, lit_pixels: l2, note: 'colour by speed only in the zero-copy path (read-back grains take the tint): differences expected in colour, not placement' }
    out.picture_grains = gz.picture
  } catch (e) { out.grains = { error: String((e as Error)?.stack ?? e) } }
  return out
}
