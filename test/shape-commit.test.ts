/**
 * Shapes (mesh_view `shape`, V2-IMPL-08) from an agent: a command whose shape does not compile is refused
 * by the host (422, with the position), the work unchanged; a shape that compiles goes in as any value.
 * A person's command is not checked here (they may be mid-way through writing it; the view says where).
 * Skipped when the Rust engine is not built.
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { startServer } from '../src/host/server.ts'
import { Session } from '../src/host/session.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

test('agent shapes: a broken one is refused with its position, a good one applies; a person is not blocked', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const s = Session.create(join(tmp(t), 'w'), 'shape', 'Shape')
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const h0 = s.store.current.head
  assert.ok(s.commit({ commandId: 'b', expectedRevision: h0.revision, expectedHash: h0.hash, origin: 'human', label: 'build', ops: [
    { op: 'pinModule', pin: s.store.registry.pinOf(H('mesh_view')) },
    { op: 'addNode', node: { id: 'show', module: H('mesh_view'), label: 'show', params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
  ] as Op[] }).ok)
  const { server, token, ready } = startServer(s, 0)
  const { url: base } = await ready
  t.after(() => { server.close(); s.close() })
  const commit = async (id: string, value: string, origin: string) => {
    const h = s.store.current.head
    const r = await fetch(`${base}/api/commit`, { method: 'POST', headers: { 'x-renat-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({ commandId: id, expectedRevision: h.revision, expectedHash: h.hash, origin, label: id, ops: [{ op: 'setParam', node: 'show', param: 'shape', value }] }) })
    return { status: r.status, body: await r.json() as any }
  }
  const before = { ...s.store.current.head }
  const bad = await commit('a1', 'p + n * sin(', 'ai:x')
  assert.equal(bad.status, 422); assert.equal(bad.body.code, 'bad-shape')
  assert.equal(bad.body.shapes[0].node, 'show'); assert.equal(typeof bad.body.shapes[0].at, 'number')
  assert.deepEqual(s.store.current.head, before, 'nothing changed')
  const badAdd = s.badShapes([{ op: 'addNode', node: { id: 'v2', module: H('mesh_view'), params: { shape: 'p + q' } } }])
  assert.equal((await badAdd)[0]?.error.includes('unknown name q'), true)
  // colour (mesh_view 0.1.2): checked the same way; "" (the hue) is not an expression
  const badC = await s.badShapes([{ op: 'setParam', node: 'show', param: 'colour', value: 'vec3(1, 2)' }])
  assert.equal(badC[0]?.param, 'colour')
  assert.deepEqual(await s.badShapes([{ op: 'setParam', node: 'show', param: 'colour', value: '' }]), [])
  // motion (mesh_view 0.1.3): a force field of p, v (velocity), t, s; `n` is not a name there
  const badM = await s.badShapes([{ op: 'setParam', node: 'show', param: 'motion', value: '-p - n' }])
  assert.equal(badM[0]?.param, 'motion'); assert.ok(badM[0]!.error.includes('p, v, r, l, t'))
  assert.deepEqual(await s.badShapes([{ op: 'setParam', node: 'show', param: 'motion', value: '-p * 4 - v' }]), [])
  assert.deepEqual(await s.badShapes([{ op: 'setParam', node: 'show', param: 'motion', value: 'l * 100 + (r - p) * 9' }]), [], 'r and l are motion names')
  // the CPU reference steps like the GPU kernel: in pieces = at once
  const pos = new Float32Array([1, 0, 0, 0, 2, 0]), sig = new Float32Array(40 * 4).fill(0.5)
  const once = await s.runMotion('-p * 4 - v + vec3(0, 0, s1)', { positions: pos }, 1 / 60, 0.99, 0, sig)
  const half = await s.runMotion('-p * 4 - v + vec3(0, 0, s1)', { positions: pos }, 1 / 60, 0.99, 0, sig.subarray(0, 80))
  assert.deepEqual([...await s.runMotion('-p * 4 - v + vec3(0, 0, s1)', { state: half, rest: pos }, 1 / 60, 0.99, 20, sig.subarray(80))], [...once])
  // 0.1.6 solid: a number of p, t, s (a vector or a wrong name is refused); points stay out of it
  assert.equal((await s.badShapes([{ op: 'setParam', node: 'show', param: 'solid', value: 'p' }]))[0]?.param, 'solid')
  assert.deepEqual(await s.badShapes([{ op: 'setParam', node: 'show', param: 'solid', value: 'p.z + 1 - s1' }]), [])
  const fall = await s.runMotion('vec3(0, 0, -9.8)', { positions: new Float32Array([0, 0, 0]) }, 1 / 120, 1, 0, new Float32Array(240 * 4), undefined, { src: 'p.z + 1', bounce: 0 })
  assert.ok(Math.abs(fall[2]! + 1) < 1e-3 && Math.abs(fall[6]!) < 1e-3, `dropped onto the ground at z = −1 and stopped there: z ${fall[2]} vz ${fall[6]}`)
  // 0.1.9 friction: a point sliding on the ground slows to a stop
  const slide = (friction: number) => s.runMotion('vec3(0, 0, -9.8)', { state: new Float32Array([0, 0, -1, 1, 2, 0, 0, 0]), rest: new Float32Array([0, 0, -1]) }, 1 / 240, 1, 0, new Float32Array(480 * 4), undefined, { src: 'p.z + 1', bounce: 0, moving: true, friction })
  assert.ok(Math.abs((await slide(0))[4]! - 2) < 1e-3 && Math.abs((await slide(0.05))[4]!) < 1e-3, 'friction stops the slide')
  assert.ok((await s.compileMotion('vec3(0, 0, -9.8)', { src: 'p.z + 1', bounce: 0.3, friction: 0.1 })).ok)
  // 0.1.11 spacing: a crowd kernel (one dispatch per step) even without a solid surface; the CPU keeps them apart
  const crowdK = await s.compileMotion('vec3(0, 0, -9.8)', { src: '', bounce: 0, spacing: 0.1 })
  assert.ok(crowdK.ok && crowdK.wgsl.includes('fn motion_step') && crowdK.wgsl.includes('push'), 'the crowd kernel')
  const column = new Float32Array([0, 0, 0, 0, 0, 0.05])
  const pair = await s.runMotion('vec3(0, 0, 0)', { positions: column }, 1 / 240, 1, 0, new Float32Array(10 * 4), undefined, { src: '', bounce: 0, spacing: 0.1 })
  assert.ok(Math.abs(pair[2]! - pair[10]!) <= 0.05 + 1e-6, 'closer than spacing at rest: kept at their rest distance, not pushed apart')
  await assert.rejects(s.runMotion('vec3(0, 0, 0)', { positions: new Float32Array(3 * 40000) }, 1 / 60, 1, 0, new Float32Array(4), undefined, { src: '', bounce: 0, spacing: 0.1 }), /up to 32768 points/, 'a crowd is bounded')
  const kernel = await s.compileMotion('vec3(0, 0, -9.8)', { src: 'p.z + 1', bounce: 0.3 })
  assert.ok(kernel.ok && kernel.wgsl.includes('fn solid(') && kernel.wgsl.includes('0.3'), 'the kernel carries the solid and its bounce')
  const badSolid = await s.compileMotion('vec3(0, 0, -9.8)', { src: 'p.z +', bounce: 0.3 })
  assert.ok(!badSolid.ok && badSolid.in === 'solid', 'an error in the solid is reported as the solid\'s')
  const good = await commit('a2', 'p + n * 0.2 * s1', 'ai:x')
  assert.equal(good.status, 200)
  assert.equal(s.store.current.content.nodes['show']!.params['shape'], 'p + n * 0.2 * s1')
  // the human path (Session.commit, as the workspace with a person's token) keeps a half-written shape
  const h = s.store.current.head
  assert.ok(s.commit({ commandId: 'h', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'typing', ops: [{ op: 'setParam', node: 'show', param: 'shape', value: 'p + n * (' }] }).ok)
})
