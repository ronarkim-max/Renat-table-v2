/**
 * Grains (mesh_view 0.1.15): a crowd falls on a floor and is drawn in the studio as grains read from the motion's
 * own state (a work made for the browser check, scripts/verify-studio-ui.py --work-studio).
 *   node scripts/trials/grain-pile.ts <dir>
 */
import { Session } from '../../src/host/session.ts'
import type { Op } from '../../src/core/types.ts'

const s = Session.create(process.argv[2] ?? 'trial-grain', 'grain', 'Grain pile')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const node = (id: string, m: string, params: Record<string, unknown> = {}): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 } } })
const edge = (k: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: k, from: { node: a, port: ap }, to: { node: b, port: bp } } })
const ops: Op[] = [...['sweep_tube', 'oscillator', 'mesh_view'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
  { op: 'setClock', rate_hz: 200, duration_s: 4, audio_hz: 48000 } as Op,
  node('form', 'sweep_tube', { segments: 120, sides: 24, radius: 1, turns: 2, height: 1.5, tube: 0.25, depth: 0 }),
  node('push', 'oscillator', { freq: 0.5, amp: 1 }),
  node('pile', 'mesh_view', { motion: 'vec3(s1 * 2.0, 0.0, -9.8)', solid: 'p.z + 0.4', bounce: 0, friction: 0.08, damping: 0.5, motion_hz: 240, spacing: 0.25,
    render: 'studio', grain: 0.07, roughness: 0.3, metalness: 0.6, hue: 0.08 }),
  edge('e0', 'form', 'mesh', 'pile', 'mesh'), edge('e1', 'push', 'out', 'pile', 's1')]
const h = s.store.current.head
const r = s.commit({ commandId: 'c0', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'grain pile', ops }) as any
if (!r.ok) throw new Error(r.message)
console.log('ok', s.store.current.head.hash)
