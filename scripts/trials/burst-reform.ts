/**
 * Trial 12 (a test case, not a product feature): a form that bursts on each kick and pulls itself back
 * together — physics as part of a piece (mesh_view 0.1.3 `motion`, a force field stepped on the GPU; here
 * its CPU reference in the Rust engine, the same steps). Asks:
 *   1. Can the form come back? A: with what the motion language had first (p, v, t, s — no memory of the
 *      form) the best is a pull toward a point; B: with `r` (the rest position, added after this trial's
 *      first run) a spring toward each point's own place.
 *   2. Does the burst follow the kick (peak displacement after each hit)?
 *   3. Same points whatever the stepping (one run vs pieces) — the view restarts on a jump back.
 *   4. What an edit costs: a stiffer form = one number in the expression.
 *   5. Half a burst (only the points with r.x > 0 kicked): does the surface tear at the boundary? Without
 *      neighbours every point moves alone; with `l` (added after this trial: the neighbour term) the
 *      surface carries the burst across. Measured as the largest edge stretch (length / rest length).
 *   node scripts/trials/burst-reform.ts <dir>
 */
import { Session } from '../../src/host/session.ts'
import type { Op } from '../../src/core/types.ts'

const CR = 200, DUR = 8, HZ = 60
const s = Session.create(process.argv[2] ?? 'trial-burst', 'br', 'Burst and reform trial')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
let k = 0
const edge = (a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: `e${k++}`, from: { node: a, port: ap }, to: { node: b, port: bp } } })
let n = 0
const commit = (ops: Op[], label: string) => { const h = s.store.current.head; const r = s.commit({ commandId: `c${n++}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label, ops }) as any; if (!r.ok) throw new Error(r.message); return ops.length }

const B = '(r - p) * 40.0 + normalize(vec3(r.x, r.y, 0.0)) * s1 * 60.0'
const A = '-p * 40.0 + normalize(vec3(p.x, p.y, 0.0)) * s1 * 60.0' // no rest position: pull toward the axis origin
const ops: Op[] = [...['oscillator', 'envelope', 'to_audio', 'math', 'audio_out', 'sweep_tube', 'mesh_view'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
  { op: 'setClock', rate_hz: CR, duration_s: DUR, audio_hz: 48000 } as Op,
  node('clk', 'oscillator', { freq: 1, shape: 'square', amp: 0.5, offset: 0.5 }),
  node('env', 'envelope', { attack_s: 0.002, decay_s: 0.12, sustain: 0, release_s: 0.02 }), edge('clk', 'out', 'env', 'gate'),
  node('kosc', 'oscillator', { freq: 48 }, 'audio'), node('envA', 'to_audio'), edge('env', 'out', 'envA', 'in'),
  node('kick', 'math', { op: 'mul' }, 'audio'), edge('kosc', 'out', 'kick', 'a'), edge('envA', 'out', 'kick', 'b'),
  node('spk', 'audio_out', { gain: 0.5 }), edge('kick', 'out', 'spk', 'left'), edge('kick', 'out', 'spk', 'right'),
  node('form', 'sweep_tube', { segments: 160, sides: 16 }), node('show', 'mesh_view', { motion: B, damping: 6, motion_hz: HZ }),
  edge('form', 'mesh', 'show', 'mesh'), edge('env', 'out', 'show', 's1')]
const nOps = commit(ops, 'burst and reform')

const r = await s.render()
const mesh = r.nodes['form']!.outputs['mesh'] as { vertices: number[][]; faces: number[][] }
const rest = Float32Array.from(mesh.vertices.flat()), nv = rest.length / 3
const tris = Uint32Array.from(mesh.faces.flatMap(f => { const o: number[] = []; for (let k = 1; k + 1 < f.length; k++) o.push(f[0]!, f[k]!, f[k + 1]!); return o }))
const s1 = r.nodes['show']!.outputs['s1_now'] as Float64Array
const steps = DUR * HZ, sig = new Float32Array(steps * 4)
for (let i = 0; i < steps; i++) sig[i * 4] = s1[Math.min(s1.length - 1, Math.floor((i / HZ) * CR))]!
const dt = Math.fround(1 / HZ), damp = Math.fround(Math.exp(-6 / HZ))
let radius = 0; for (let i = 0; i < nv; i++) radius = Math.max(radius, Math.hypot(rest[i * 3]!, rest[i * 3 + 1]!))

/** run the motion in steps of `every`, recording the mean distance from rest at each step's end */
async function trace(src: string, every = steps) {
  const dist: number[] = []
  let st: Float32Array | null = null
  for (let a = 0; a < steps; a += every) {
    const piece = sig.subarray(a * 4, Math.min(steps, a + every) * 4)
    st = st ? await s.runMotion(src, { state: st, rest }, dt, damp, a, piece, tris) : await s.runMotion(src, { positions: rest }, dt, damp, a, piece, tris)
    if (every === 1) { let d = 0; for (let i = 0; i < nv; i++) d += Math.hypot(st[i * 8]! - rest[i * 3]!, st[i * 8 + 1]! - rest[i * 3 + 1]!, st[i * 8 + 2]! - rest[i * 3 + 2]!); dist.push(d / nv) }
  }
  return { state: st!, dist }
}
const t0 = performance.now()
const a = await trace(A, 1), b = await trace(B, 1)
const ms = performance.now() - t0
// kicks: rising edges of the clock
const clk = r.nodes['clk']!.outputs['out'] as Float64Array
const hits: number[] = []
for (let i = 1; i < clk.length; i++) if (clk[i]! > 0.5 && clk[i - 1]! <= 0.5) hits.push(i / CR)
if (clk[0]! > 0.5) hits.unshift(0)
const step = (t: number) => Math.min(steps - 1, Math.round(t * HZ))
const before = (d: number[]) => hits.slice(1).map(h => +(d[step(h) - 1]! / radius).toFixed(4)) // just before the next kick, relative to the radius
const peak = (d: number[]) => hits.map(h => { let m = 0, at = 0; for (let i = step(h); i < Math.min(steps, step(h) + 30); i++) if (d[i]! > m) { m = d[i]!; at = i } return { peak: +(m / radius).toFixed(3), after_ms: Math.round((at - step(h)) * 1000 / HZ) } })
// 3. stepping: one run vs pieces of 37 steps
const one = await trace(B), pieces = await trace(B, 37)
let same = true; for (let i = 0; i < one.state.length; i++) if (one.state[i] !== pieces.state[i]) { same = false; break }
// 4. a stiffer form: one number
const stiff = B.replace('* 40.0', '* 120.0')
const editCost = commit([{ op: 'setParam', node: 'show', param: 'motion', value: stiff } as Op], 'stiffer')
const c = await trace(stiff, 1)

// 5. half a burst: the largest edge stretch over the piece (sampled each 5 steps)
const edges: [number, number, number][] = []
for (let f = 0; f < tris.length; f += 3) for (const [i, j] of [[tris[f]!, tris[f + 1]!], [tris[f + 1]!, tris[f + 2]!]] as const) edges.push([i, j, Math.hypot(rest[i * 3]! - rest[j * 3]!, rest[i * 3 + 1]! - rest[j * 3 + 1]!, rest[i * 3 + 2]! - rest[j * 3 + 2]!)])
async function stretch(src: string) {
  let st: Float32Array | null = null, worst = 1
  for (let a = 0; a < steps; a += 5) {
    const piece = sig.subarray(a * 4, Math.min(steps, a + 5) * 4)
    st = st ? await s.runMotion(src, { state: st, rest }, dt, damp, a, piece, tris) : await s.runMotion(src, { positions: rest }, dt, damp, a, piece, tris)
    for (const [i, j, L] of edges) if (L > 0) worst = Math.max(worst, Math.hypot(st[i * 8]! - st[j * 8]!, st[i * 8 + 1]! - st[j * 8 + 1]!, st[i * 8 + 2]! - st[j * 8 + 2]!) / L)
  }
  return +worst.toFixed(3)
}
const HALF = '(r - p) * 40.0 + normalize(vec3(r.x, r.y, 0.0)) * s1 * 60.0 * step(0.0, r.x)'
const HALF_L = 'l * 600.0 + ' + HALF
const half = { alone: await stretch(HALF), with_l: await stretch(HALF_L), expression_with_l: HALF_L }

console.log(JSON.stringify({
  half_burst_max_edge_stretch: half,
  build: { commands: nOps, nodes: Object.keys(s.store.current.content.nodes).length, vertices: nv, motion: B, damping: 6, steps_per_s: HZ },
  A_no_rest: { expression: A, before_next_kick_rel: before(a.dist), peaks: peak(a.dist).slice(0, 3) },
  B_rest: { before_next_kick_rel: before(b.dist), peaks: peak(b.dist).slice(0, 3) },
  stiffer: { commands: editCost, before_next_kick_rel: before(c.dist).slice(0, 3), peaks: peak(c.dist).slice(0, 3) },
  stepping: { one_run_equals_pieces_of_37: same },
  cpu_reference: { steps: steps * 2, ms: Math.round(ms) },
}, null, 1))
s.close()
