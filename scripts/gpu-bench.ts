/**
 * PC measurement on this machine's browser: `node scripts/gpu-bench.ts [--out file] [--port 4891]`
 * Serves dist/ui/gpu-bench.html (+ worklet.js) on 127.0.0.1, waits for the page to POST its result, writes it, exits.
 * GET /plan?voices=N returns a realtime plan built by Table's own path (WorkStore → buildRtPlan) for a generic
 * load graph: N × (saw → biquad with LFO cutoff → soft clip) summed into audio_out. Native primitives only,
 * so no Python worker is involved. It is a load fixture, not a product feature. Nothing is sent anywhere else.
 */
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { gunzipSync, gzipSync } from 'node:zlib'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkStore } from '../src/core/store.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { Engine } from '../src/core/engine.ts'
import type { Op, ParamValue } from '../src/core/types.ts'
import { RustEngine } from '../src/host/rust-engine.ts'

const args = process.argv.slice(2)
const out = args.includes('--out') ? args[args.indexOf('--out') + 1]! : 'gpu-bench.json'
const port = args.includes('--port') ? Number(args[args.indexOf('--port') + 1]) : 4891
const dir = new URL('../dist/ui/', import.meta.url)
const RECORDING = new URL('./fixtures/gpu-bench-rust.json.gz', import.meta.url)

/**
 * With `view`: the same load graph plus a live mesh view — an LFO turns a swept tube (1M triangles at
 * the default size) and the loudness of the mix (to_control RMS) swells it. Returns the realtime plan
 * (with taps) and the mesh from the batch run.
 */
export async function loadPlan(voices: number, view = false, audioHz = 48000) {
  const tmp = mkdtempSync(join(tmpdir(), 'renat-bench-'))
  try {
    const s = WorkStore.create(join(tmp, 'w'), 'bench', 'bench load')
    const P = (id: string) => s.registry.native(`renat.prim.${id}`)
    const osc = P('oscillator'), filt = P('filter'), shp = P('shaper'), math = P('math'), toA = P('to_audio'), outp = P('audio_out')
    const toC = P('to_control'), tube = P('sweep_tube'), mview = P('mesh_view')
    const ops: Op[] = [osc, filt, shp, math, toA, outp, toC, tube, mview].map(e => ({ op: 'pinModule', pin: s.registry.pinOf(e.manifest.module.hash) }) as Op)
    ops.push({ op: 'setClock', rate_hz: 100, duration_s: 8, audio_hz: audioHz })
    const node = (id: string, e: typeof osc, params: Record<string, ParamValue>, domain?: 'audio'): Op => ({ op: 'addNode', node: { id, module: e.manifest.module.hash, label: id, params, seed: 7, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
    let k = 0
    const edge = (a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: `e${k++}`, from: { node: a, port: ap }, to: { node: b, port: bp } } })
    let prev = ''
    for (let v = 0; v < voices; v++) {
      ops.push(node(`saw${v}`, osc, { freq: 55 * (1 + v * 0.13), shape: 'saw', bandlimit: true, amp: 0.5 / voices }, 'audio'),
        node(`lfo${v}`, osc, { freq: 0.2 + v * 0.01, amp: 2 }), node(`lfa${v}`, toA, {}),
        node(`f${v}`, filt, { freq: 800, q: 4 }, 'audio'), node(`c${v}`, shp, { drive: 1.5 }, 'audio'),
        edge(`saw${v}`, 'out', `f${v}`, 'in'), edge(`lfo${v}`, 'out', `lfa${v}`, 'in'), edge(`lfa${v}`, 'out', `f${v}`, 'cutoff_mod'), edge(`f${v}`, 'out', `c${v}`, 'in'))
      if (prev) { ops.push(node(`m${v}`, math, { op: 'add' }, 'audio'), edge(prev, 'out', `m${v}`, 'a'), edge(`c${v}`, 'out', `m${v}`, 'b')); prev = `m${v}` } else prev = `c${v}`
    }
    ops.push(node('spk', outp, { gain: 1 }), edge(prev, 'out', 'spk', 'left'), edge(prev, 'out', 'spk', 'right'))
    if (view) {
      ops.push(node('vlfo', osc, { freq: 0.25, amp: 0.5 }), node('vlevel', toC, { mode: 'rms' }), node('vamt', math, { op: 'mul', b: 2 }),
        node('vform', tube, { segments: 4000, sides: 64, turns: 6 }), node('vshow', mview, { swell: 0 }),
        edge(prev, 'out', 'vlevel', 'in'), edge('vlevel', 'out', 'vamt', 'a'), edge('vamt', 'out', 'vshow', 'swell'),
        edge('vlfo', 'out', 'vshow', 'turn'), edge('vform', 'mesh', 'vshow', 'mesh'))
    }
    for (let i = 0; i < ops.length; i += 400) { // a command carries at most 500 ops
      const h = s.current.head
      const r = s.commit({ commandId: `bench-${voices}-${i}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'tool:bench', label: 'bench load', ops: ops.slice(i, i + 400) })
      if (!r.ok) throw new Error(r.message)
    }
    let mesh: { vertices: number[]; faces: number[] } | null = null
    let rendered = null
    if (view) {
      const eng = new Engine(s.registry)
      rendered = await eng.render(s.current.content)
      eng.dispose()
      const m = rendered.nodes['vform']?.outputs['mesh'] as { vertices: number[][]; faces: number[][] } | undefined
      if (m) mesh = { vertices: m.vertices.flat(), faces: m.faces.flat() }
    }
    const plan = buildRtPlan(s.current.content, s.registry, rendered, true)
    s.close()
    return { ...plan, externals: plan.externals.map(x => ({ ...x, data: Array.from(x.data) })), ...(mesh ? { mesh } : {}) }
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('gpu-bench.ts')) {
  const marks: { t: number; phase: string }[] = []
  const srv = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    if (req.method === 'POST' && (url.pathname === '/result' || url.pathname === '/mark')) {
      let b = ''
      req.on('data', c => (b += c)).on('end', () => {
        if (url.pathname === '/mark') {
          const m = JSON.parse(b); marks.push({ t: Date.now(), phase: m.phase })
          writeFileSync(out + '.partial', JSON.stringify({ ...m.partial, marks, partial: true }, null, 1)); return res.end('ok')
        }
        const r = JSON.parse(b); r.marks = marks
        writeFileSync(out, JSON.stringify(r, null, 1)); res.end('ok'); console.log(b); srv.close(); process.exit(0)
      })
      return
    }
    if (req.method === 'POST' && url.pathname === '/rust') {
      // shape fields, colours, lights and motions for the pixel check: compiled (WGSL) and evaluated (the CPU
      // reference) by the Rust engine. A machine without it (the PC has no Rust build) answers from the
      // answers recorded where it ran: scripts/fixtures/gpu-bench-rust.json.gz (`--record` writes it).
      let b = ''
      req.on('data', c => (b += c)).on('end', () => {
        const key = createHash('sha256').update(b).digest('hex')
        const eng = (globalThis as any).__rust ??= RustEngine.find()
        if (!eng) {
          const rec = (globalThis as any).__rec ??= (() => { try { return JSON.parse(gunzipSync(readFileSync(RECORDING)).toString('utf8')) } catch { return {} } })()
          const hit = rec[key]
          if (!hit) { res.writeHead(503); return res.end(`no Rust engine here and no recorded answer (${RustEngine.whyNot ?? ''})`) }
          res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ...hit, recorded: true }))
        }
        eng.request(JSON.parse(b)).then((r: any) => {
          if (process.argv.includes('--record')) { const rec = (globalThis as any).__recOut ??= {}; const { id: _i, ...keep } = r; void _i; rec[key] = keep; writeFileSync(RECORDING, gzipSync(JSON.stringify(rec))) }
          res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(r))
        }, (e: any) => { res.writeHead(422); res.end(String(e)) })
      })
      return
    }
    if (url.pathname === '/plan') {
      const v = Math.max(1, Math.min(512, Number(url.searchParams.get('voices') ?? 16)))
      loadPlan(v, url.searchParams.get('view') === '1').then(p => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(p)) },
        e => { console.error(e); res.writeHead(500); res.end(String(e)) })
      return
    }
    // ?hands (V2-IMPL-79): a still photograph of a hand named by RENAT_HAND_IMAGE (a local file), moved on a canvas
    if (url.pathname === '/hand.jpg') {
      const img = process.env['RENAT_HAND_IMAGE']
      if (!img) { res.writeHead(404); return res.end() }
      res.writeHead(200, { 'content-type': 'image/jpeg', 'cross-origin-resource-policy': 'same-origin' }); return res.end(readFileSync(img))
    }
    const f = url.pathname === '/' ? 'gpu-bench.html' : url.pathname.slice(1)
    const media = ['mediapipe/vision_wasm_internal.js', 'mediapipe/vision_wasm_internal.wasm', 'mediapipe/hand_landmarker.task']
    if (!['gpu-bench.html', 'gpu-bench.js', 'worklet.js', 'seek-worker.js', 'hand-worker.js', ...media].includes(f)) { res.writeHead(404); return res.end() }
    // cross-origin isolated like the workspace, so the page can share the tap buffer with the audio thread
    const type = f.endsWith('.js') ? 'text/javascript' : f.endsWith('.wasm') ? 'application/wasm' : f.endsWith('.task') ? 'application/octet-stream' : 'text/html'
    res.writeHead(200, { 'content-type': type, 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' })
    res.end(readFileSync(new URL(f, dir)))
  })
  srv.listen(port, '127.0.0.1', () => console.log(`open http://127.0.0.1:${port}/`))
  setTimeout(() => { console.error('timeout'); process.exit(2) }, 600_000) // SwiftShader (no GPU) needs minutes for the crowds
}
