/**
 * Trial 15 (a test case, not a product feature): a falling drum. The points of a helix (heights 0…2 m) fall onto
 * a floor that rises and sinks with a slow LFO (s1); every new contact strikes a noise burst. What is seen (the
 * view's motion, mesh_view 0.1.7) and what is heard (its `hits`) come from the same steps.
 * Asks:
 *   1. What does it cost to make the physics sound?
 *   2. Are the strikes where the contacts are (onsets in the sound against contact samples)?
 *   3. Does the moving floor shape the rhythm (contacts while it rises against while it sinks)?
 *   4. Edit cost: a livelier bounce = one value, and both picture and sound follow.
 *   node scripts/trials/falling-drum.ts <dir>
 */
import { Session } from '../../src/host/session.ts'
import type { Op } from '../../src/core/types.ts'

const CR = 200, AR = 48000, DUR = 12
const s = Session.create(process.argv[2] ?? 'trial-falling-drum', 'fd', 'Falling drum trial')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
let k = 0, n = 0
const edge = (a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: `e${k++}`, from: { node: a, port: ap }, to: { node: b, port: bp } } })
const commit = (ops: Op[], label: string) => { const h = s.store.current.head; const r = s.commit({ commandId: `c${n++}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label, ops }) as any; if (!r.ok) throw new Error(r.message); return ops.length }

const picture: Op[] = [...['oscillator', 'sweep_tube', 'mesh_view', 'envelope', 'to_audio', 'noise', 'math', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
  { op: 'setClock', rate_hz: CR, duration_s: DUR, audio_hz: AR } as Op,
  node('form', 'sweep_tube', { segments: 40, sides: 4, radius: 0.6, turns: 2, height: 2, tube: 0.05, depth: 0 }),
  node('lfo', 'oscillator', { freq: 0.25, amp: 0.5, offset: 0.5 }),
  node('show', 'mesh_view', { motion: 'vec3(0.0, 0.0, -9.8)', solid: 'p.z + 0.5 - s1 * 0.4', bounce: 0.55, damping: 0, motion_hz: 240 }),
  edge('form', 'mesh', 'show', 'mesh'), edge('lfo', 'out', 'show', 's1')]
// the sound of it: each new contact opens a short envelope on a noise burst
const sound: Op[] = [node('env', 'envelope', { attack_s: 0.001, decay_s: 0.04, sustain: 0, release_s: 0.01 }), edge('show', 'hits', 'env', 'gate'),
  node('envA', 'to_audio'), edge('env', 'out', 'envA', 'in'), node('nz', 'noise', { kind: 'white' }, 'audio'), node('burst', 'math', { op: 'mul' }, 'audio'),
  edge('nz', 'out', 'burst', 'a'), edge('envA', 'out', 'burst', 'b'), node('spk', 'audio_out', { gain: 0.5 }), edge('burst', 'out', 'spk', 'left'), edge('burst', 'out', 'spk', 'right')]
const nPic = commit(picture, 'falling form'), nSound = commit(sound, 'its sound')

async function measure() {
  const r = await s.render()
  for (const [id, x] of Object.entries(r.nodes)) if (x.status !== 'ok' && x.status !== 'cached') throw new Error(`${id}: ${x.error}`)
  const hits = r.nodes['show']!.outputs['hits'] as Float64Array, lfo = r.nodes['lfo']!.outputs['out'] as Float64Array
  const out = r.nodes['burst']!.outputs['out'] as Float64Array
  // contact moments: control samples with hits, merged when closer than 10 ms
  const contacts: number[] = []
  for (let i = 0; i < hits.length; i++) if (hits[i]! > 0 && (!contacts.length || i - contacts.at(-1)! > 2)) contacts.push(i)
  // onsets in the sound: the 2 ms peak envelope crossing 0.05 upward
  const onsets: number[] = []
  let m = 0, above = false
  const c = Math.exp(-1 / (0.002 * AR))
  for (let i = 0; i < out.length; i++) { m = Math.max(Math.abs(out[i]!), m * c); if (!above && m > 0.05) { onsets.push(i / AR); above = true } else if (above && m < 0.01) above = false }
  // each contact heard within 15 ms after it (one control period of to_audio latency + attack)
  const matched = contacts.filter(ci => onsets.some(t => t >= ci / CR - 1e-9 && t - ci / CR < 0.015)).length
  const rising = (i: number) => i + 1 < lfo.length && lfo[i + 1]! > lfo[i]!
  const totalHits = hits.reduce((a, b) => a + b, 0)
  const upHits = [...hits.keys()].filter(i => rising(i)).reduce((a, i) => a + hits[i]!, 0)
  return { points: (r.nodes['form']!.outputs['mesh'] as { vertices: unknown[] }).vertices.length, contacts: contacts.length, onsets: onsets.length, contacts_heard_within_15ms: matched,
    first_contact_s: contacts[0]! / CR, last_contact_s: contacts.at(-1)! / CR, new_contacts: totalHits, while_floor_rises: upHits, while_floor_sinks: totalHits - upHits }
}
const before = await measure()
const nEdit = commit([{ op: 'setParam', node: 'show', param: 'bounce', value: 0.8 }], 'livelier')
const after = await measure()
console.log(JSON.stringify({ cost: { picture_ops: nPic, sound_ops: nSound, sound_nodes: 6, edit_ops: nEdit }, bounce_055: before, bounce_08: after }, null, 1))
s.close()
