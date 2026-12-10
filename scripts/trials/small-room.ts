/**
 * Trial 16 (a test case, not a product feature): a small room, everything at once. A shape from a field (two
 * blobs, field_mesh) falls onto a floor (mesh_view motion + solid); each new contact strikes a noise burst; the
 * burst sounds from where the shape is, in a room, through a head (place: room, head, tail). One work, today's
 * pieces together. The sound's position is the view's motion centre (mesh_view 0.1.10), so it follows the shape.
 * Asks:
 *   1. Cost: commands and nodes.
 *   2. Does it all run: batch render (time), the realtime plan (which nodes run live, which come from the batch
 *      side), a jump computed by the host's Rust engine continuing exactly in the TypeScript graph.
 *   3. Is the sound where the picture is: the room tail after the last contact, the left/right balance with
 *      the shape's side.
 *   node scripts/trials/small-room.ts <dir>
 */
import { Session } from '../../src/host/session.ts'
import { buildRtPlan, realtimeBatchNodes } from '../../src/core/rtplan.ts'
import { RtGraph } from '../../src/core/rtgraph.ts'
import { RustEngine } from '../../src/host/rust-engine.ts'
import type { Op } from '../../src/core/types.ts'

const CR = 200, AR = 48000, DUR = 6
const s = Session.create(process.argv[2] ?? 'trial-small-room', 'sr', 'Small room trial')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
let k = 0, n = 0
const edge = (a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: `e${k++}`, from: { node: a, port: ap }, to: { node: b, port: bp } } })
const commit = (ops: Op[], label: string) => { const h = s.store.current.head; const r = s.commit({ commandId: `c${n++}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label, ops }) as any; if (!r.ok) throw new Error(r.message); return ops.length }

const ops: Op[] = [...['field_mesh', 'mesh_view', 'envelope', 'to_audio', 'noise', 'math', 'place', 'oscillator', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
  { op: 'setClock', rate_hz: CR, duration_s: DUR, audio_hz: AR } as Op,
  // the shape: two blobs, 1.5 m to the right
  node('blob', 'field_mesh', { field: 'min(length(p - vec3(1.85, 0.0, 0.0)) - 0.3, length(p - vec3(1.15, 0.0, 0.0)) - 0.25)', size: 2.4, res: 60 }),
  node('show', 'mesh_view', { motion: 'vec3(0.0, 0.0, -9.8)', solid: 'p.z + 1.2', bounce: 0.5, friction: 0.1, damping: 0, motion_hz: 240 }),
  edge('blob', 'mesh', 'show', 'mesh'),
  // each new contact: a burst
  node('env', 'envelope', { attack_s: 0.001, decay_s: 0.03, sustain: 0, release_s: 0.01 }), edge('show', 'hits', 'env', 'gate'),
  node('envA', 'to_audio'), edge('env', 'out', 'envA', 'in'), node('nz', 'noise', { kind: 'white' }, 'audio'),
  node('burst', 'math', { op: 'mul' }, 'audio'), edge('nz', 'out', 'burst', 'a'), edge('envA', 'out', 'burst', 'b'),
  // from the shape's side, in a 5 × 7 × 3 m room, through a head
  // where the shape is (mesh_view 0.1.10 centre): the sound follows the picture
  node('cxA', 'to_audio'), node('czA', 'to_audio'), edge('show', 'centre_x', 'cxA', 'in'), edge('show', 'centre_z', 'czA', 'in'),
  node('at', 'place', { x: 0, y: 1, z: 0, glide_s: 0.005, room_w: 5, room_d: 7, room_h: 3, absorb: 0.35, head: 1, tail: 0.6, max_dist_m: 30 }, 'audio'),
  edge('burst', 'out', 'at', 'in'), edge('cxA', 'out', 'at', 'x'), edge('czA', 'out', 'at', 'z'),
  node('spk', 'audio_out', { gain: 0.5 }), edge('at', 'left', 'spk', 'left'), edge('at', 'right', 'spk', 'right')]
const nOps = commit(ops, 'small room')

const t0 = performance.now()
const r = await s.render()
const renderMs = performance.now() - t0
for (const [id, x] of Object.entries(r.nodes)) if (x.status === 'failed') throw new Error(`${id}: ${x.error}`)
const c = s.store.current.content
const batch = [...realtimeBatchNodes(c, s.store.registry)].sort()
const plan = buildRtPlan(c, s.store.registry, r, false)
const live = plan.nodes.map(x => x.id).sort()
// the whole piece in the TypeScript realtime graph
const N = DUR * AR, g = new RtGraph(plan, 128), L = new Float32Array(N), R = new Float32Array(N)
for (let i = 0; i < N; i += 128) g.process([L.subarray(i, i + 128), R.subarray(i, i + 128)], 128)
// a jump to 3 s computed by the Rust engine, continued in TypeScript
let jump: unknown = 'no Rust engine'
if (RustEngine.locate()) {
  const eng = RustEngine.find()!
  const at = 128 * Math.floor((3 * AR) / 128)
  const { state } = await eng.seekState(plan, at / AR)
  const ts = new RtGraph(plan, 128); ts.importState({ ...state, rings: state.rings.map((x: any) => ({ ...x, buf: Float64Array.from(x.buf) })) })
  const o = [new Float32Array(128), new Float32Array(128)]; let d = 0
  for (let i = 0; i < 40; i++) { ts.process(o, 128); for (let j = 0; j < 128; j++) d = Math.max(d, Math.abs(o[0]![j]! - L[at + i * 128 + j]!), Math.abs(o[1]![j]! - R[at + i * 128 + j]!)) }
  jump = { at_s: at / AR, max_diff: d }
  eng.close()
}
const hits = r.nodes['show']!.outputs['hits'] as Float64Array
const lastHit = (() => { for (let i = hits.length - 1; i >= 0; i--) if (hits[i]! > 0) return i / CR; return -1 })()
const rms = (a: Float32Array, t0: number, t1: number) => { let e = 0; const i0 = Math.round(t0 * AR), i1 = Math.round(t1 * AR); for (let i = i0; i < i1; i++) e += a[i]! ** 2; return Math.sqrt(e / Math.max(1, i1 - i0)) }
const verts = (r.nodes['blob']!.outputs['mesh'] as { vertices: unknown[] }).vertices.length
const czv = r.nodes['show']!.outputs['centre_z'] as Float64Array, cxv = r.nodes['show']!.outputs['centre_x'] as Float64Array
console.log(JSON.stringify({
  cost: { ops: nOps, nodes: Object.keys(c.nodes).length, commands: 1 },
  run: { render_ms: Math.round(renderMs), shape_vertices: verts, batch_side: batch, live, jump },
  sound: { first_contact_s: hits.findIndex(x => x > 0) / CR, last_contact_s: lastHit, new_contacts: hits.reduce((a, b) => a + b, 0),
    centre_at_0_and_3s: { x: [+cxv[0]!.toFixed(3), +cxv[3 * CR]!.toFixed(3)], z: [+czv[0]!.toFixed(3), +czv[3 * CR]!.toFixed(3)] },
    rms_during: { left: +rms(L, 0.4, 1.5).toFixed(5), right: +rms(R, 0.4, 1.5).toFixed(5) },
    tail_after_last_contact: { left_0_100ms: +rms(L, lastHit + 0.05, lastHit + 0.15).toFixed(6), left_400_500ms: +rms(L, lastHit + 0.4, lastHit + 0.5).toFixed(6) } },
}, null, 1))
s.close()
