/**
 * Trial 17 (a test case, not a product feature): a pile. A dense tube (2880 points) falls onto a floor as a crowd
 * (mesh_view `spacing`), pushed sideways by a slow LFO; each new contact strikes a noise burst placed where the
 * pile is (centre_x). The same form in a view pinned to mesh_view 0.1.11 (the crowd before rev 1) beside it.
 * Asks:
 *   1. Cost: commands, nodes; the batch render's time for a crowd this size (the collision sound is computed
 *      on the CPU, step by step, in a grid).
 *   2. Does the pile stay a pile (0.1.12) where 0.1.11 blew apart: the motion's centre height over time.
 *   3. Is the sound where the pile is: left/right balance against the centre's side.
 *   4. Edit: a looser crowd (spacing) = one value; picture and sound follow.
 *   node scripts/trials/pile.ts <dir>
 */
import { Session } from '../../src/host/session.ts'
import { ARCHIVE } from '../../src/core/primitives-archive/index.ts'
import type { Op } from '../../src/core/types.ts'

const CR = 200, AR = 48000, DUR = 4
const s = Session.create(process.argv[2] ?? 'trial-pile', 'pile', 'Pile trial')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const old = ARCHIVE.find(a => a.manifest.module.id === 'renat.prim.mesh_view' && a.manifest.module.version === '0.1.11')!.manifest.module.hash
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio', hash?: string): Op =>
  ({ op: 'addNode', node: { id, module: hash ?? H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
let k = 0, n = 0
const edge = (a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: `e${k++}`, from: { node: a, port: ap }, to: { node: b, port: bp } } })
const commit = (ops: Op[], label: string) => { const h = s.store.current.head; const r = s.commit({ commandId: `c${n++}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label, ops }) as any; if (!r.ok) throw new Error(r.message); return ops.length }

const view = { motion: 'vec3(s1 * 2.0, 0.0, -9.8)', solid: 'p.z + 0.4', bounce: 0, friction: 0.08, damping: 0.5, motion_hz: 240, spacing: 0.25 }
const ops: Op[] = [...['sweep_tube', 'oscillator', 'mesh_view', 'envelope', 'to_audio', 'noise', 'math', 'place', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
  { op: 'pinModule', pin: s.store.registry.pinOf(old) } as Op,
  { op: 'setClock', rate_hz: CR, duration_s: DUR, audio_hz: AR } as Op,
  node('form', 'sweep_tube', { segments: 120, sides: 24, radius: 1, turns: 2, height: 1.5, tube: 0.25, depth: 0 }),
  node('push', 'oscillator', { freq: 0.5, amp: 1 }),
  node('pile', 'mesh_view', view), edge('form', 'mesh', 'pile', 'mesh'), edge('push', 'out', 'pile', 's1'),
  node('before', 'mesh_view', view, undefined, old), edge('form', 'mesh', 'before', 'mesh'), edge('push', 'out', 'before', 's1'),
  // each new contact: a burst, from where the pile is
  node('env', 'envelope', { attack_s: 0.001, decay_s: 0.02, sustain: 0, release_s: 0.01 }), edge('pile', 'hits', 'env', 'gate'),
  node('envA', 'to_audio'), edge('env', 'out', 'envA', 'in'), node('nz', 'noise', { kind: 'white' }, 'audio'),
  node('burst', 'math', { op: 'mul' }, 'audio'), edge('nz', 'out', 'burst', 'a'), edge('envA', 'out', 'burst', 'b'),
  node('cxA', 'to_audio'), edge('pile', 'centre_x', 'cxA', 'in'),
  node('at', 'place', { x: 0, y: 1.5, z: 0, glide_s: 0.005, head: 1, max_dist_m: 30 }, 'audio'),
  edge('burst', 'out', 'at', 'in'), edge('cxA', 'out', 'at', 'x'),
  node('spk', 'audio_out', { gain: 0.5 }), edge('at', 'left', 'spk', 'left'), edge('at', 'right', 'spk', 'right')]
const nOps = commit(ops, 'pile')

async function measure() {
  const t0 = performance.now()
  const r = await s.render()
  const ms = performance.now() - t0
  for (const [id, x] of Object.entries(r.nodes)) if (x.status === 'failed') throw new Error(`${id}: ${x.error}`)
  const at = (v: Float64Array, t: number) => +v[Math.min(v.length - 1, Math.round(t * CR))]!.toFixed(3)
  const traj = (id: string) => { const z = r.nodes[id]!.outputs['centre_z'] as Float64Array, x = r.nodes[id]!.outputs['centre_x'] as Float64Array; return { z_at_0_1_2_4s: [0, 1, 2, 3.99].map(t => at(z, t)), z_max_after_1s: +Math.max(...z.subarray(CR)).toFixed(3), x_at_1_2_3s: [1, 2, 3].map(t => at(x, t)) } }
  const hits = r.nodes['pile']!.outputs['hits'] as Float64Array, cx = r.nodes['pile']!.outputs['centre_x'] as Float64Array
  const L = r.nodes['at']!.outputs['left'] as Float64Array, R = r.nodes['at']!.outputs['right'] as Float64Array
  // left/right energy per second against where the centre is in that second
  const sides = [0, 1, 2, 3].map(sec => {
    let l = 0, rr = 0; for (let i = sec * AR; i < (sec + 1) * AR; i++) { l += L[i]! ** 2; rr += R[i]! ** 2 }
    let x = 0; for (let i = sec * CR; i < (sec + 1) * CR; i++) x += cx[i]!; x /= CR
    return { second: sec, centre_x: +x.toFixed(3), right_over_left: l > 0 ? +(Math.sqrt(rr / l)).toFixed(3) : null }
  })
  return { render_s: +(ms / 1000).toFixed(2), new_contacts: hits.reduce((a, b) => a + b, 0), first_contact_s: hits.findIndex(x => x > 0) / CR, now_0_1_12: traj('pile'), pinned_0_1_11: traj('before'), sides }
}
const first = await measure()
const nEdit = commit([{ op: 'setParam', node: 'pile', param: 'spacing', value: 0.12 }], 'looser crowd')
const looser = await measure()
console.log(JSON.stringify({ cost: { ops: nOps, nodes: Object.keys(s.store.current.content.nodes).length, commands: 1, edit_ops: nEdit }, points: 120 * 24, spacing_025: first, spacing_012: looser }, null, 1))
s.close()
