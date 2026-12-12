/**
 * A short work for the film check: a coil in the studio turning once (a time-range ramp on turn) over a tone.
 *   node scripts/trials/film-turn.ts <dir>
 */
import { Session } from '../../src/host/session.ts'
import type { Op } from '../../src/core/types.ts'

const s = Session.create(process.argv[2] ?? 'trial-film', 'film', 'Film turn')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
const edge = (k: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: k, from: { node: a, port: ap }, to: { node: b, port: bp } } })
const ops: Op[] = [...['sweep_tube', 'mesh_view', 'oscillator', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
  { op: 'setClock', rate_hz: 100, duration_s: 1, audio_hz: 48000 } as Op,
  node('form', 'sweep_tube', { segments: 120, sides: 24, radius: 1, turns: 2, height: 1.5, tube: 0.25, depth: 0 }),
  node('show', 'mesh_view', { render: 'studio', metalness: 0.9, roughness: 0.2, hue: 0.08 }), edge('e0', 'form', 'mesh', 'show', 'mesh'),
  { op: 'setRegions', node: 'show', param: 'turn', regions: [{ from_s: 0, to_s: 1, mode: 'ramp', amount: 0, to: 1 }] } as Op,
  node('tone', 'oscillator', { freq: 220, amp: 0.2 }, 'audio'), node('spk', 'audio_out', {}), edge('e1', 'tone', 'out', 'spk', 'left'), edge('e2', 'tone', 'out', 'spk', 'right')]
const h = s.store.current.head
const r = s.commit({ commandId: 'c0', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'film turn', ops }) as any
if (!r.ok) throw new Error(r.message)
console.log('ok')
