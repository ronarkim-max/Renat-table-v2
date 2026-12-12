/**
 * A form that changes over time in the studio: two copper blobs drift together under a sky and merge into one
 * (field_mesh 0.1.2: a field that reads t; its topology changes), a tone gliding up as they meet. For films:
 * each frame's form at that frame's own time, the camera not jumping with each new form.
 *   node scripts/trials/merge.ts <dir>
 */
import { Session } from '../../src/host/session.ts'
import type { Op } from '../../src/core/types.ts'

const DUR = 6
const s = Session.create(process.argv[2] ?? 'trial-merge', 'merge', 'Merge')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
const edge = (k: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: k, from: { node: a, port: ap }, to: { node: b, port: bp } } })
// the gap closes as t goes 0..6 (centres from ±1.1 to ±0.35); a soft minimum melts them together
const field = 'min(length(p - vec3(1.1 - 0.125 * t, 0.0, 0.0)) - 0.5, length(p + vec3(1.1 - 0.125 * t, 0.0, 0.0)) - 0.5)'
const ops: Op[] = [...['field_mesh', 'mesh_view', 'oscillator', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
  { op: 'setClock', rate_hz: 100, duration_s: DUR, audio_hz: 48000 } as Op,
  node('form', 'field_mesh', { field, size: 2, res: 56 }),
  node('show', 'mesh_view', { render: 'studio', environment: 'sky', sun_elevation: 28, sun_azimuth: -50, metalness: 0.9, roughness: 0.22, hue: 0.07 }),
  edge('e0', 'form', 'mesh', 'show', 'mesh'),
  node('tone', 'oscillator', { freq: 160, amp: 0.15 }, 'audio'),
  { op: 'setRegions', node: 'tone', param: 'freq', regions: [{ from_s: 0, to_s: DUR, mode: 'ramp', amount: 160, to: 320, curve: 'exp' }] } as Op,
  node('spk', 'audio_out', { gain: 0.5 }), edge('e1', 'tone', 'out', 'spk', 'left'), edge('e2', 'tone', 'out', 'spk', 'right')]
const h = s.store.current.head
const r = s.commit({ commandId: 'c0', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'merge', ops }) as any
if (!r.ok) throw new Error(r.message)
console.log('ok', s.store.current.head.hash)
