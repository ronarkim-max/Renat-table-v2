/**
 * The studio's sky (mesh_view 0.1.16): a copper coil under a physical sky whose sun sinks from 50 to 2 degrees and
 * swings round over the piece (time ranges on sun_elevation and sun_azimuth). The low tone fades with the work's
 * own daylight (mesh_view 0.1.18 daylight_now): one sun for the light and the sound, no second ramp to keep in step. For a film: one sun lights, reflects and stands behind the form.
 *   node scripts/trials/sunset.ts <dir> [seconds] [still]   (still: no sun ramps, the sun where it is put)
 */
import { Session } from '../../src/host/session.ts'
import type { Op } from '../../src/core/types.ts'

const DUR = Number(process.argv[3] ?? 6)
const s = Session.create(process.argv[2] ?? 'trial-sunset', 'sunset', 'Sunset')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
const edge = (k: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: k, from: { node: a, port: ap }, to: { node: b, port: bp } } })
const ops: Op[] = [...['sweep_tube', 'mesh_view', 'oscillator', 'filter', 'to_audio', 'math', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
  { op: 'setClock', rate_hz: 100, duration_s: DUR, audio_hz: 48000 } as Op,
  node('form', 'sweep_tube', { segments: 160, sides: 32, radius: 1, turns: 2.5, height: 1.6, tube: 0.24, depth: 0 }),
  node('show', 'mesh_view', { render: 'studio', environment: 'sky', metalness: 0.95, roughness: 0.16, clearcoat: 0.1, hue: 0.07 }),
  edge('e0', 'form', 'mesh', 'show', 'mesh'),
  ...(process.argv[4] === 'still' ? [] : [
    { op: 'setRegions', node: 'show', param: 'sun_elevation', regions: [{ from_s: 0, to_s: DUR, mode: 'ramp', amount: 50, to: 2 }] } as Op,
    { op: 'setRegions', node: 'show', param: 'sun_azimuth', regions: [{ from_s: 0, to_s: DUR, mode: 'ramp', amount: -40, to: -110 }] } as Op]),
  node('tone', 'oscillator', { freq: 110, amp: 0.25, shape: 'saw' }, 'audio'),
  node('dark', 'filter', { type: 'lowpass', freq: 900, q: 0.7 }, 'audio'), edge('e1', 'tone', 'out', 'dark', 'in'),
  // as loud as the daylight: the view's sun, not a copy of its ramp
  node('day', 'to_audio'), edge('e4', 'show', 'daylight_now', 'day', 'in'),
  node('lit', 'math', { op: 'mul' }, 'audio'), edge('e5', 'dark', 'out', 'lit', 'a'), edge('e6', 'day', 'out', 'lit', 'b'),
  node('spk', 'audio_out', { gain: 0.5 }), edge('e2', 'lit', 'out', 'spk', 'left'), edge('e3', 'lit', 'out', 'spk', 'right')]
const h = s.store.current.head
const r = s.commit({ commandId: 'c0', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'sunset', ops }) as any
if (!r.ok) throw new Error(r.message)
console.log('ok', s.store.current.head.hash)
