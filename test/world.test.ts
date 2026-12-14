/**
 * One world of things (mesh_view 0.1.35, V2-IMPL-38): views joined to a view (`with1`..`with4`, each another view's
 * `thing`) are one world — one mesh whose `parts` say whose vertices and faces are whose, each part keeping its own
 * view's matter, laws and way of moving, and all of them in one physical world (Rapier): a still bowl (a view
 * without a motion), balls that fall as pieces under their own force, a box that falls as one body. The world's
 * hits are the root view's (its sound); its poses are the workspace's.
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { Session } from '../src/host/session.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

test('mesh_view with1..with4 — a world of things: parts, one physical world, each its own force', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const s = Session.create(join(tmp(t), 'w'), 'world', 'World'); t.after(() => s.close())
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const node = (id: string, m: string, params: object): Op => ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  const edge = (id: string, a: string, pa: string, b: string, pb: string): Op => ({ op: 'connect', edge: { id, from: { node: a, port: pa }, to: { node: b, port: pb } } })
  const h = s.store.current.head
  const ops: Op[] = [...['field_mesh', 'mesh_view'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
    { op: 'setClock', rate_hz: 200, duration_s: 3 } as Op,
    // a bowl (still: no motion of its own), a floor under it
    node('bowlm', 'field_mesh', { field: 'max(abs(length(p - vec3(0.0, 0.0, 0.6)) - 0.6) - 0.03, p.z - 0.25)', size: 0.7, res: 40 }),
    node('bowl', 'mesh_view', { solid: 'p.z + 0.05', bounce: 0.2, friction: 0.7 }),
    // two balls, pieces, falling
    node('ballsm', 'field_mesh', { field: 'min(length(p - vec3(0.08, 0.0, 0.2)) - 0.06, length(p - vec3(-0.08, 0.02, 0.4)) - 0.06)', size: 0.5, res: 32 }),
    node('balls', 'mesh_view', { motion: 'vec3(0.0, 0.0, -9.8)', bodies: 'pieces', bounce: 0.3, friction: 0.5, motion_hz: 120 }),
    // a box, one body, falling with a push sideways (its own force: the balls' does not move it)
    node('boxm', 'field_mesh', { field: 'max(max(abs(p.x - 1.2) - 0.07, abs(p.y) - 0.07), abs(p.z - 0.5) - 0.07)', size: 1.4, res: 40 }),
    node('box', 'mesh_view', { motion: 'vec3(-6.0, 0.0, -9.8)', bodies: 'whole', bounce: 0.1, friction: 0.6 }),
    edge('e1', 'bowlm', 'mesh', 'bowl', 'mesh'), edge('e2', 'ballsm', 'mesh', 'balls', 'mesh'), edge('e3', 'boxm', 'mesh', 'box', 'mesh'),
    edge('w1', 'balls', 'thing', 'bowl', 'with1'), edge('w2', 'box', 'thing', 'bowl', 'with3')]
  const r0 = s.commit({ commandId: 'c1', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'world', ops })
  assert.ok(r0.ok, JSON.stringify(r0))
  const r = await s.render()
  for (const [id, n] of Object.entries(r.nodes)) assert.equal(n.status, 'ok', `${id}: ${n.error}`)
  const shown = r.nodes['bowl']!.outputs['shown'] as { vertices: number[][]; faces: number[][]; parts: { at: number[]; from: number; count: number; faces_from: number; faces_count: number; body: { bodies: string } }[] }
  const nb = (r.nodes['bowlm']!.outputs['mesh'] as { vertices: unknown[] }).vertices.length
  const nballs = (r.nodes['ballsm']!.outputs['mesh'] as { vertices: unknown[] }).vertices.length
  // the parts: the bowl's own, with1's, with3's (with2 empty), in that order, with each view's own way of moving
  assert.deepEqual(shown.parts.map(q => [q.at, q.from, q.body.bodies]), [[[], 0, 'points'], [[1], nb, 'pieces'], [[3], nb + nballs, 'whole']])
  assert.equal(shown.vertices.length, shown.parts.reduce((a, q) => a + q.count, 0))
  // the world moves: the bowl still, the balls into it, the box one body pushed −x into the bowl's side
  const P = await s.motionPoses('bowl')
  assert.ok(P, 'the world has poses')
  assert.equal(P!.bodies, 1 + 2 + 1, 'the bowl, two balls, the box')
  const k = P!.steps - 1, at = (b: number) => [0, 1, 2].map(j => P!.poses[(k * P!.bodies + b) * 7 + j]!)
  const bowl = 0, b1 = P!.owner[nb]!, b2 = P!.owner[nb + nballs - 1]!, box = P!.owner[shown.vertices.length - 1]!
  assert.deepEqual(at(bowl), [0, 1, 2].map(j => P!.poses[bowl * 7 + j]!), 'the still bowl stays')
  for (const b of [b1, b2]) assert.ok(at(b)[2]! > 0 && at(b)[2]! < 0.15 && Math.hypot(at(b)[0]!, at(b)[1]!) < 0.45, `a ball lies in the bowl: ${at(b)}`)
  assert.ok(at(box)[0]! < 1.0, `the box went −x as its own force says: ${at(box)}`)
  // the world's strikes are the root view's (its sound)
  const hits = r.nodes['bowl']!.outputs['hits'] as Float64Array
  assert.ok(hits.reduce((a, b) => a + b, 0) >= 3, 'balls and box land')
  // the world's field (0.1.40): a push along +y on everything that moves, added to each thing's own force; the
  // still bowl stays
  const h2 = s.store.current.head
  const r2 = s.commit({ commandId: 'c2', expectedRevision: h2.revision, expectedHash: h2.hash, origin: 'human', label: 'field', ops: [{ op: 'setParam', node: 'bowl', param: 'world_field', value: 'vec3(0.0, 1.5, 0.0)' } as Op] })
  assert.ok(r2.ok, JSON.stringify(r2))
  await s.render()
  const Q = await s.motionPoses('bowl')
  const qk = Q!.steps - 1, qat = (b: number) => [0, 1, 2].map(j => Q!.poses[(qk * Q!.bodies + b) * 7 + j]!)
  assert.deepEqual(qat(bowl), at(bowl), 'the bowl stays still under the field')
  assert.ok(qat(box)[1]! > at(box)[1]! + 0.05, `the box is pushed +y by the world's field: ${qat(box)[1]} vs ${at(box)[1]}`)
  // the world's own sound (0.1.41): the balls glass, the box wood, the bowl ceramic — every strike and slide rung
  // through its material's measured modes, heard by world_sound
  const h3 = s.store.current.head
  const r3 = s.commit({ commandId: 'c3', expectedRevision: h3.revision, expectedHash: h3.hash, origin: 'human', label: 'sound', ops: [
    { op: 'pinModule', pin: s.store.registry.pinOf(H('world_sound')) } as Op,
    { op: 'setParam', node: 'bowl', param: 'sound', value: 'porcelain' } as Op, { op: 'setParam', node: 'balls', param: 'sound', value: 'glass' } as Op,
    { op: 'setParam', node: 'box', param: 'sound', value: 'wood' } as Op, { op: 'setParam', node: 'bowl', param: 'ground_sound', value: 'stone' } as Op,
    { op: 'addNode', node: { id: 'ws', module: H('world_sound'), label: 'ws', params: {} as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, domain: 'audio' } } as Op,
    edge('s1', 'bowl', 'sounds', 'ws', 'sounds')] })
  assert.ok(r3.ok, JSON.stringify(r3))
  const r4 = await s.render()
  for (const [id, n] of Object.entries(r4.nodes)) assert.ok(n.status === 'ok' || n.status === 'cached', `${id}: ${n.error}`)
  const L = r4.nodes['ws']!.outputs['left'] as Float64Array, R = r4.nodes['ws']!.outputs['right'] as Float64Array
  const rms = (x: Float64Array) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length)
  console.log('world sound', L.length, rms(L), rms(R), L.reduce((a, v) => Math.max(a, Math.abs(v)), 0))
  if (process.env.FOLEY_WAV) (await import('node:fs')).writeFileSync(process.env.FOLEY_WAV, Buffer.from(Float32Array.from(Array.from(L).flatMap((v, i) => [v, R[i]!])).buffer))
  assert.ok(L.length > 3 * 40000 && rms(L) > 1e-4 && rms(R) > 1e-4, `the world sounds: ${L.length} ${rms(L)} ${rms(R)}`)
  assert.ok(L.every(Number.isFinite) && L.reduce((a, v) => Math.max(a, Math.abs(v)), 0) < 4, 'finite and bounded')
  // each contact as it happened (V2-IMPL-46): the glass balls (thing 1) strike the porcelain bowl (thing 0); asked
  // for only the strikes harder than 0.5 m/s
  const ev = await s.worldEvents('bowl', { kind: 'strike', min_speed: 0.5 })
  assert.ok(ev && ev.events.length >= 2 && ev.events.every(x => x.kind === 'strike' && x.speed >= 0.5), JSON.stringify(ev?.events.slice(0, 3)))
  assert.deepEqual(ev!.things.map(x => x.sound), ['porcelain', 'glass', 'wood'])
  assert.ok(ev!.events.some(x => (x.a === 1 && x.b === 0) || (x.a === 0 && x.b === 1)), 'a ball strikes the bowl')
  assert.ok(ev!.events.every((x, i, a) => i === 0 || a[i - 1]!.t <= x.t) && ev!.events[0]!.t > 0, 'in time order, after the start')
  const few = await s.worldEvents('bowl', { limit: 3 })
  assert.equal(few!.events.length, 3); assert.ok(few!.total > 3 && few!.raw >= few!.total)
})
