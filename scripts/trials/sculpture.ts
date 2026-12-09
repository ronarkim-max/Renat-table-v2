/**
 * Trial 11 (a test case, not a product feature): a visual piece — a tube that breathes with the kick and
 * carries a travelling ripple whose depth follows a slow swell. Built with `mesh_view` 0.1.1's `shape`
 * (a field expression compiled by rust/renat-ir; the GPU runs it, the Rust engine evaluates it on the CPU).
 * Asks:
 *   1. What does the visual cost to make (nodes, commands), and what could not be made before (swell only)?
 *   2. Does the form follow the sound: the per-frame displacement against the kick envelope (from the
 *      realtime taps the live view reads), and how large is the ripple?
 *   3. Humans and AI on the same structure: a human protects `shape`; an AI's new shape waits as a candidate;
 *      an AI's change to an unprotected value applies.
 *   4. A wrong expression: what happens when one is committed (by a person or an AI)?
 *   5. Cost of the CPU reference per frame (the GPU path does not use it).
 *   node scripts/trials/sculpture.ts <dir>
 */
import { Session } from '../../src/host/session.ts'
import { buildRtPlan } from '../../src/core/rtplan.ts'
import { RtGraph, TAP_HEADER, tapBufferSize } from '../../src/core/rtgraph.ts'
import { unitNormals } from '../../src/core/meshref.ts'
import type { Op } from '../../src/core/types.ts'

const SR = 48000, CR = 200, DUR = 16
const s = Session.create(process.argv[2] ?? 'trial-sculpture', 'sc', 'Breathing sculpture trial')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
let k = 0
const edge = (a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: `e${k++}`, from: { node: a, port: ap }, to: { node: b, port: bp } } })
let n = 0
const commit = (ops: Op[], label: string, origin = 'human') => {
  const h = s.store.current.head
  return s.commit({ commandId: `c${n++}`, expectedRevision: h.revision, expectedHash: h.hash, origin, label, ops }) as any
}

const SHAPE = 'p + n * (0.3 * s1 + 0.08 * s2 * sin(p.z * 9.0 - t * 5.0))'
const ops: Op[] = [...['oscillator', 'envelope', 'to_audio', 'math', 'audio_out', 'sweep_tube', 'mesh_view'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
  { op: 'setClock', rate_hz: CR, duration_s: DUR, audio_hz: SR } as Op,
  // sound: a 2 Hz kick
  node('clk', 'oscillator', { freq: 2, shape: 'square', amp: 0.5, offset: 0.5 }),
  node('env', 'envelope', { attack_s: 0.002, decay_s: 0.25, sustain: 0, release_s: 0.05 }), edge('clk', 'out', 'env', 'gate'),
  node('kosc', 'oscillator', { freq: 52 }, 'audio'), node('envA', 'to_audio'), edge('env', 'out', 'envA', 'in'),
  node('kick', 'math', { op: 'mul' }, 'audio'), edge('kosc', 'out', 'kick', 'a'), edge('envA', 'out', 'kick', 'b'),
  node('spk', 'audio_out', { gain: 0.5 }), edge('kick', 'out', 'spk', 'left'), edge('kick', 'out', 'spk', 'right'),
  // form: a swept tube; the view's shape moves it by the kick (s1) and a ripple whose depth is a slow swell (s2)
  node('swellLfo', 'oscillator', { freq: 1 / 8, shape: 'sine', amp: 0.5, offset: 0.5 }),
  node('form', 'sweep_tube', { segments: 240, sides: 24 }), node('show', 'mesh_view', { shape: SHAPE }), edge('form', 'mesh', 'show', 'mesh'),
  edge('env', 'out', 'show', 's1'), edge('swellLfo', 'out', 'show', 's2')]
const r0 = commit(ops, 'sculpture')
if (!r0.ok) throw new Error(r0.message)
const content = s.store.current.content
const nodes = Object.keys(content.nodes).length, visualNodes = ['swellLfo', 'form', 'show'].length

// 2. follow the sound: taps as the live view reads them, the CPU reference of the shape per frame
const r = await s.render()
const plan = buildRtPlan(content, s.store.registry, r, true)
const taps = plan.taps ?? []
const i1 = taps.findIndex(t => t.view === 'show' && t.input === 's1'), i2 = taps.findIndex(t => t.view === 'show' && t.input === 's2')
const mesh = r.nodes['form']!.outputs['mesh'] as { vertices: number[][]; faces: number[][] }
const pos = Float32Array.from(mesh.vertices.flat()), idx = Uint32Array.from(mesh.faces.flatMap(f => f.length === 3 ? f : [f[0]!, f[1]!, f[2]!, f[0]!, f[2]!, f[3]!]))
const nrm = unitNormals(pos, idx)
const g = new RtGraph(plan, 128), buf = new Float64Array(tapBufferSize(taps.length)); g.setTapBuffer(buf)
const blk = [new Float32Array(128), new Float32Array(128)]
const FPS = 30, frames: { t: number; s1: number; s2: number; mean: number; spread: number }[] = []
let nextFrame = 0, evalMs = 0
for (let i = 0; i < SR * DUR; i += 128) {
  g.process(blk, 128)
  const t = (i + 128) / SR
  if (t < nextFrame || frames.length >= 4 * FPS) continue // 4 s of frames is enough
  nextFrame += 1 / FPS
  const s1 = buf[TAP_HEADER + i1]!, s2 = buf[TAP_HEADER + i2]!
  const t0 = performance.now()
  const moved = await s.evalField(SHAPE, pos, nrm, t, [s1, s2, 0, 0])
  evalMs += performance.now() - t0
  // displacement along the normal per vertex: mean (breathing) and spread (ripple)
  let sum = 0, sq = 0
  const nv = pos.length / 3
  for (let v = 0; v < nv; v++) {
    const d = (moved[v * 3]! - pos[v * 3]!) * nrm[v * 3]! + (moved[v * 3 + 1]! - pos[v * 3 + 1]!) * nrm[v * 3 + 1]! + (moved[v * 3 + 2]! - pos[v * 3 + 2]!) * nrm[v * 3 + 2]!
    sum += d; sq += d * d
  }
  const mean = sum / nv
  frames.push({ t: +t.toFixed(4), s1: +s1.toFixed(4), s2: +s2.toFixed(4), mean: +mean.toFixed(4), spread: +Math.sqrt(Math.max(0, sq / nv - mean * mean)).toFixed(4) })
}
// the breathing is the kick envelope: mean displacement = 0.3·s1 (+ the ripple's mean, small)
const breathErr = Math.max(...frames.map(f => Math.abs(f.mean - 0.3 * f.s1)))
const corr = (() => { const a = frames.map(f => f.s1), b = frames.map(f => f.mean), ma = a.reduce((x, y) => x + y) / a.length, mb = b.reduce((x, y) => x + y) / b.length
  let c = 0, va = 0, vb = 0; a.forEach((x, i) => { c += (x - ma) * (b[i]! - mb); va += (x - ma) ** 2; vb += (b[i]! - mb) ** 2 }); return c / Math.sqrt(va * vb) })()
const rippleRatio = Math.max(...frames.map(f => f.spread / Math.max(1e-9, 0.08 * f.s2 / Math.SQRT2)).filter(Number.isFinite))

// 3. humans and AI on the same structure
const prot = commit([{ op: 'setProtected', node: 'show', params: ['shape'] } as Op], 'keep my shape')
const aiShape = commit([{ op: 'setParam', node: 'show', param: 'shape', value: 'p * (1 + s1)' } as Op], 'AI: simpler shape', 'ai:renat')
const shapeAfterAi = s.store.current.content.nodes['show']!.params['shape']
const aiDepth = commit([{ op: 'setParam', node: 'swellLfo', param: 'freq', value: 0.25 } as Op], 'AI: faster swell', 'ai:renat')

// 4. a wrong expression committed
const unprot = commit([{ op: 'setProtected', node: 'show', params: [] } as Op], 'unprotect')
const badOps = [{ op: 'setParam', node: 'show', param: 'shape', value: 'p + n * sin(' } as Op]
const hostRefuses = await s.badShapes(badOps) // what the host's /api/commit checks for an AI or tool (since this trial)
const bad = commit(badOps, 'broken shape (Session.commit: the store itself does not parse shapes)', 'ai:renat')
let badCompile: string | null = null
{ const c = await s.compileField(String(s.store.current.content.nodes["show"]!.params["shape"]), "v3"); badCompile = c.ok ? "compiles" : `at ${(c as any).at}: ${c.error}` }

console.log(JSON.stringify({
  build: { commands: ops.length, nodes, visual_nodes: visualNodes, shape: SHAPE, vertices: pos.length / 3 },
  follow: { frames: frames.length, breathing_vs_0_3_s1_max_err: +breathErr.toExponential(2), corr_mean_disp_vs_kick: +corr.toFixed(5), ripple_spread_vs_expected_max: +rippleRatio.toFixed(3), sample: frames.filter((_, i) => i % 6 === 0).slice(0, 8) },
  ai: { protect: prot.ok, ai_shape: aiShape.code ?? (aiShape.ok ? 'applied' : aiShape.message), shape_after_ai: shapeAfterAi, ai_unprotected_value: aiDepth.ok ? 'applied' : aiDepth.code },
  wrong: { unprotect: unprot.ok, host_refuses_ai: hostRefuses, store_commit: bad.ok ? 'accepted' : (bad.code ?? bad.message), compile: badCompile },
  cpu_reference_ms_per_frame: +(evalMs / frames.length).toFixed(2),
}, null, 1))
s.close()
