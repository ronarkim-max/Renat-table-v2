/**
 * Trial 13 (a test case, not a product feature): a visual arc over 20 s — the form is calm, then the kick's
 * bursts grow and the colour heats up, then it cools. Form, colour and motion are one mesh_view
 * (shape / colour / motion expressions); the arc is the timeline automation of one view control (s2).
 * Asks:
 *   1. What does the arc cost? Before mesh_view 0.1.4 a view control could not take time ranges: the arc
 *      needed a constant source with the ranges and a connection into s2. Now: one setRegions.
 *   2. Do the bursts and the colour follow the arc (per kick: burst size against s2; colour against s2)?
 *   3. Edit cost: a longer build = one range's ends.
 *   node scripts/trials/visual-arc.ts <dir>
 */
import { Session } from '../../src/host/session.ts'
import { unitNormals } from '../../src/core/meshref.ts'
import type { Op } from '../../src/core/types.ts'

const CR = 200, DUR = 20, HZ = 60
const s = Session.create(process.argv[2] ?? 'trial-visual-arc', 'va', 'Visual arc trial')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 } , ...(domain ? { domain } : {}) } })
let k = 0, n = 0
const edge = (a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: `e${k++}`, from: { node: a, port: ap }, to: { node: b, port: bp } } })
const commit = (ops: Op[], label: string) => { const h = s.store.current.head; const r = s.commit({ commandId: `c${n++}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label, ops }) as any; if (!r.ok) throw new Error(r.message); return ops.length }

const MOTION = '(r - p) * 40.0 + normalize(vec3(r.x, r.y, 0.0)) * s1 * s2 * 60.0 + l * 200.0'
const COLOUR = 'mix(vec3(0.2, 0.5, 0.9), vec3(1.0, 0.35, 0.1), s2)'
const ARC = [{ from_s: 6, to_s: 14, mode: 'ramp', amount: 0, to: 1, curve: 'smooth' }, { from_s: 14, to_s: 18, mode: 'set', amount: 1 }, { from_s: 18, to_s: 20, mode: 'ramp', amount: 1, to: 0 }]
const build: Op[] = [...['oscillator', 'envelope', 'to_audio', 'math', 'audio_out', 'sweep_tube', 'mesh_view'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
  { op: 'setClock', rate_hz: CR, duration_s: DUR, audio_hz: 48000 } as Op,
  node('clk', 'oscillator', { freq: 1, shape: 'square', amp: 0.5, offset: 0.5 }),
  node('env', 'envelope', { attack_s: 0.002, decay_s: 0.12, sustain: 0, release_s: 0.02 }), edge('clk', 'out', 'env', 'gate'),
  node('kosc', 'oscillator', { freq: 48 }, 'audio'), node('envA', 'to_audio'), edge('env', 'out', 'envA', 'in'),
  node('kick', 'math', { op: 'mul' }, 'audio'), edge('kosc', 'out', 'kick', 'a'), edge('envA', 'out', 'kick', 'b'),
  node('spk', 'audio_out', { gain: 0.5 }), edge('kick', 'out', 'spk', 'left'), edge('kick', 'out', 'spk', 'right'),
  node('form', 'sweep_tube', { segments: 120, sides: 16 }), node('show', 'mesh_view', { motion: MOTION, colour: COLOUR, damping: 6, motion_hz: HZ }),
  edge('form', 'mesh', 'show', 'mesh'), edge('env', 'out', 'show', 's1')]
const nBuild = commit(build, 'piece')
const nArc = commit([{ op: 'setRegions', node: 'show', param: 's2', regions: ARC } as Op], 'arc')
// the way it had to be done before (for the count): a constant source carrying the ranges, into s2
const before = { extra_nodes: 1, extra_edges: 1, commands: 3 }

const r = await s.render()
const s2 = r.nodes['show']!.outputs['s2_now'] as Float64Array, s1 = r.nodes['show']!.outputs['s1_now'] as Float64Array
const arcAt = (t: number) => t < 6 ? 0 : t < 14 ? (u => u * u * (3 - 2 * u))((Math.floor(t * CR + 1e-9) / CR - 6) / 8) : t < 18 ? 1 : t < 20 ? 1 - (Math.floor(t * CR + 1e-9) / CR - 18) / 2 : 0
let arcErr = 0; for (let i = 0; i < s2.length; i++) arcErr = Math.max(arcErr, Math.abs(s2[i]! - arcAt(i / CR)))

// motion through the piece (Rust CPU reference, same steps the GPU takes), burst size after each kick
const mesh = r.nodes['form']!.outputs['mesh'] as { vertices: number[][]; faces: number[][] }
const rest = Float32Array.from(mesh.vertices.flat()), nv = rest.length / 3
const tris = Uint32Array.from(mesh.faces.flatMap(f => { const o: number[] = []; for (let q = 1; q + 1 < f.length; q++) o.push(f[0]!, f[q]!, f[q + 1]!); return o }))
const steps = DUR * HZ, sig = new Float32Array(steps * 4)
for (let i = 0; i < steps; i++) { const c = Math.min(s1.length - 1, Math.floor((i / HZ) * CR)); sig[i * 4] = s1[c]!; sig[i * 4 + 1] = s2[c]! }
const dt = Math.fround(1 / HZ), damp = Math.fround(Math.exp(-6 / HZ))
let radius = 0; for (let i = 0; i < nv; i++) radius = Math.max(radius, Math.hypot(rest[i * 3]!, rest[i * 3 + 1]!))
const per: { t: number; s2: number; burst: number }[] = []
let st: Float32Array | null = null
for (let kick = 0; kick < DUR; kick++) {
  const a = kick * HZ, piece = sig.subarray(a * 4, (a + HZ) * 4)
  let peak = 0
  for (let j = 0; j < HZ; j += 6) {
    const sub = piece.subarray(j * 4, Math.min(HZ, j + 6) * 4)
    st = st ? await s.runMotion(MOTION, { state: st, rest }, dt, damp, a + j, sub, tris) : await s.runMotion(MOTION, { positions: rest }, dt, damp, a + j, sub, tris)
    let d = 0; for (let i = 0; i < nv; i++) d += Math.hypot(st[i * 8]! - rest[i * 3]!, st[i * 8 + 1]! - rest[i * 3 + 1]!, st[i * 8 + 2]! - rest[i * 3 + 2]!)
    peak = Math.max(peak, d / nv / radius)
  }
  per.push({ t: kick, s2: +s2[Math.round((kick + 0.05) * CR)]!.toFixed(3), burst: +peak.toFixed(4) })
}
const corr = (() => { const a = per.map(p => p.s2), b = per.map(p => p.burst), ma = a.reduce((x, y) => x + y) / a.length, mb = b.reduce((x, y) => x + y) / b.length
  let c = 0, va = 0, vb = 0; a.forEach((x, i) => { c += (x - ma) * (b[i]! - mb); va += (x - ma) ** 2; vb += (b[i]! - mb) ** 2 }); return c / Math.sqrt(va * vb) })()
// colour: the red channel of the vertex colours at a few moments (Rust evaluation of the colour expression)
const nrm = unitNormals(rest, tris)
const colour: { t: number; s2: number; red: number }[] = []
for (const t of [3, 8, 10, 12, 16, 19]) {
  const c = await s.evalField(COLOUR, rest, nrm, t, [0, s2[t * CR]!, 0, 0])
  colour.push({ t, s2: +s2[t * CR]!.toFixed(3), red: +c[0]!.toFixed(3) })
}
// 3. a longer build: 4–14 s instead of 6–14 s = the first range's start
const nEdit = commit([{ op: 'setRegions', node: 'show', param: 's2', regions: [{ ...ARC[0]!, from_s: 4 }, ARC[1], ARC[2]] } as Op], 'longer build')
const s2b = (await s.render()).nodes['show']!.outputs['s2_now'] as Float64Array

console.log(JSON.stringify({
  build: { commands: nBuild, nodes: Object.keys(s.store.current.content.nodes).length, motion: MOTION, colour: COLOUR },
  arc: { commands: nArc, before_0_1_4: before, s2_vs_drawn_arc_max_err: arcErr },
  bursts: { corr_burst_vs_s2: +corr.toFixed(4), calm_first_6_kicks_max: Math.max(...per.slice(0, 6).map(p => p.burst)), at_full: per.filter(p => p.s2 === 1).map(p => p.burst), per_kick: per },
  colour,
  edit: { commands: nEdit, s2_at_5s_before: +s2[5 * CR]!.toFixed(3), s2_at_5s_after: +s2b[5 * CR]!.toFixed(3) },
}, null, 1))
s.close()
