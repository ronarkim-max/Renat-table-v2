/**
 * Rigid pieces (mesh_view 0.1.20 `bodies: pieces`, V2-IMPL-32): the connected parts of a form fall as solid
 * bodies (Rapier, deterministic build, in the Rust engine), land on the motion's own solid, strike each other,
 * and give the motion's own answers (hits, impact, centre) — so a sound wired to a point motion works unchanged.
 * The workspace draws them from /api/motion-poses (the same run); the audience's live run gives the same
 * answers as the render, step for step. Two renders give the same bits.
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { Session } from '../src/host/session.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { motionSignals } from '../src/core/engine.ts'
import { startServer } from '../src/host/server.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

// three balls of one field (pieces the field decides), at different heights over a floor at z = −1.2
const FIELD = 'min(min(length(p - vec3(-0.6, 0, -0.3)) - 0.28, length(p - vec3(0.1, 0, 0.3)) - 0.28), length(p - vec3(0.65, 0.1, 0.9)) - 0.28)'

test('mesh_view bodies: pieces — rigid parts fall, land, strike; the same answers live and in the render', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const s = Session.create(join(tmp(t), 'w'), 'rig', 'Rigid'); t.after(() => s.close())
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const node = (id: string, m: string, params: object): Op => ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  const h = s.store.current.head
  const ops: Op[] = [...['field_mesh', 'mesh_view'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
    { op: 'setClock', rate_hz: 200, duration_s: 3 } as Op,
    node('form', 'field_mesh', { field: FIELD, size: 1.4, res: 28 }),
    node('show', 'mesh_view', { motion: 'vec3(0.0, 0.0, -9.8)', solid: 'p.z + 1.2', bounce: 0.3, friction: 0.6, damping: 0.05, motion_hz: 120, bodies: 'pieces' }),
    { op: 'connect', edge: { id: 'm', from: { node: 'form', port: 'mesh' }, to: { node: 'show', port: 'mesh' } } }]
  const r0 = s.commit({ commandId: 'c1', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'pieces', ops })
  assert.ok(r0.ok, JSON.stringify(r0))
  const r = await s.render()
  for (const [id, n] of Object.entries(r.nodes)) assert.equal(n.status, 'ok', `${id}: ${n.error}`)
  const hits = r.nodes['show']!.outputs['hits'] as Float64Array, impact = r.nodes['show']!.outputs['impact'] as Float64Array
  const cz = r.nodes['show']!.outputs['centre_z'] as Float64Array
  const first = hits.findIndex(x => x > 0)
  // the lowest ball (bottom at −0.58) falls 0.62 m: √(2·0.62/9.8) ≈ 0.356 s
  assert.ok(Math.abs(first / 200 - Math.sqrt(2 * 0.62 / 9.8)) < 0.03, `first landing at ${first / 200} s`)
  assert.ok(impact[first]! > 2.5 && impact[first]! < 4.5, `into the floor at ${impact[first]} m/s (physics ${Math.sqrt(2 * 9.8 * 0.62).toFixed(2)})`)
  assert.ok(hits.reduce((a, b) => a + b, 0) >= 3, 'every ball lands')
  assert.ok(cz[cz.length - 1]! < -0.6, `at the end they lie low: centre z ${cz[cz.length - 1]}`)
  // the workspace's poses: three pieces, the same steps; the last rests near the floor, turned or not
  const { server, token, ready } = startServer(s, 0)
  const { url: base } = await ready
  t.after(() => server.close())
  const res = await fetch(`${base}/api/motion-poses?node=show`, { headers: { 'x-renat-token': token } })
  assert.equal(res.status, 200)
  const hb = Number(res.headers.get('x-head-bytes')), buf = await res.arrayBuffer()
  const head = JSON.parse(new TextDecoder().decode(buf.slice(0, hb))) as { hz: number; bodies: number; steps: number; owner: number[]; origin: number[] }
  const poses = new Float32Array(buf.slice(hb))
  assert.equal(head.bodies, 3); assert.equal(head.hz, 120); assert.equal(head.steps, 360)
  assert.equal(poses.length, 360 * 3 * 7)
  const zEnd = [0, 1, 2].map(b => poses[(359 * 3 + b) * 7 + 2]!)
  assert.ok(zEnd.every(z => z < -0.85 && z > -0.97), `each ball rests on the floor (centre 0.28 above −1.2): ${zEnd}`)
  const qn = [0, 1, 2].map(b => Math.hypot(...poses.slice((359 * 3 + b) * 7 + 3, (359 * 3 + b) * 7 + 7)))
  assert.ok(qn.every(x => Math.abs(x - 1) < 1e-4), 'rotations are unit quaternions')
  // the same bits again (a new engine call, not a memo)
  const s2 = Session.create(join(tmp(t), 'w2'), 'rig2', 'Rigid again'); t.after(() => s2.close())
  const h2 = s2.store.current.head
  assert.ok(s2.commit({ commandId: 'c1', expectedRevision: h2.revision, expectedHash: h2.hash, origin: 'human', label: 'pieces', ops }).ok)
  const r2 = await s2.render()
  assert.deepEqual(Array.from(r2.nodes['show']!.outputs['impact'] as Float64Array), Array.from(impact))
  // live: the audience's run, fed the render's own signals in pieces, answers as the render did
  const out = r.nodes['show']!.outputs, sig = motionSignals(out, 600, 200, 120)
  const live: number[] = []
  for (let k = 0; k < 360; k += 90) {
    const a = await s.liveMotion('show', k, Array.from(sig.subarray(k * 4, (k + 90) * 4)))
    assert.ok(a, 'a live run'); live.push(...a!.hits)
  }
  assert.equal(live.reduce((x, y) => x + y, 0), hits.reduce((x, y) => x + y, 0), 'the live run lands as often as the render')
  // a force of neighbours is refused with a reason
  const h3 = s.store.current.head
  assert.ok(s.commit({ commandId: 'c3', expectedRevision: h3.revision, expectedHash: h3.hash, origin: 'human', label: 'l', ops: [{ op: 'setParam', node: 'show', param: 'motion', value: 'l - p' }] }).ok)
  const r3 = await s.render()
  assert.notEqual(r3.nodes['show']!.status, 'ok')
  assert.match(r3.nodes['show']!.error ?? '', /not l/)
})
