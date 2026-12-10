/**
 * Shape from a field (field_mesh): the surface where a number expression is zero, polygonized by the Rust
 * engine, as a mesh for a view. A ball has its radius; two balls that move together become one (the
 * expression decides the topology); a broken field from an agent is refused; a person's broken field fails
 * the node with the position, and the work stays open.
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { Session } from '../src/host/session.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

test('field_mesh: a mesh whose topology the expression decides', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const s = Session.create(join(tmp(t), 'w'), 'fm', 'Field mesh'); t.after(() => s.close())
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  let k = 0
  const commit = (ops: Op[]) => { const h = s.store.current.head; return s.commit({ commandId: `c${k++}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'x', ops }) }
  assert.ok(commit([...['field_mesh', 'mesh_view'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
    { op: 'addNode', node: { id: 'f', module: H('field_mesh'), label: 'f', params: { field: 'length(p) - 1', size: 1.5, res: 24 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'addNode', node: { id: 'v', module: H('mesh_view'), label: 'v', params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'connect', edge: { id: 'm', from: { node: 'f', port: 'mesh' }, to: { node: 'v', port: 'mesh' } } }]).ok)
  const mesh = async () => { const r = await s.render(); assert.equal(r.nodes['f']!.status === 'failed', false, r.nodes['f']!.error); return r.nodes['f']!.outputs['mesh'] as { vertices: number[][]; faces: number[][] } }
  const ball = await mesh()
  assert.ok(ball.faces.length > 1000 && ball.vertices.every(v => Math.abs(Math.hypot(...v) - 1) < 0.02), `${ball.vertices.length} vertices on the unit sphere`)
  const euler = (m: { vertices: number[][]; faces: number[][] }) => { const es = new Set<string>(); for (const f of m.faces) for (let i = 0; i < 3; i++) { const a = f[i]!, b = f[(i + 1) % 3]!; es.add(a < b ? `${a},${b}` : `${b},${a}`) } return m.vertices.length - es.size + m.faces.length }
  assert.ok(commit([{ op: 'setParam', node: 'f', param: 'field', value: 'min(length(p - vec3(1, 0, 0)) - 0.6, length(p + vec3(1, 0, 0)) - 0.6)' }, { op: 'setParam', node: 'f', param: 'size', value: 2 }]).ok)
  assert.equal(euler(await mesh()), 4, 'apart: two pieces')
  assert.ok(commit([{ op: 'setParam', node: 'f', param: 'field', value: 'min(length(p - vec3(0.3, 0, 0)) - 0.6, length(p + vec3(0.3, 0, 0)) - 0.6)' }]).ok)
  assert.equal(euler(await mesh()), 2, 'together: one')
  // 0.1.1: a value the field reads (s1) morphs the form by hand: apart at s1 = 1, one at s1 = 0.3
  assert.ok(commit([{ op: 'setParam', node: 'f', param: 'field', value: 'min(length(p - vec3(s1, 0, 0)) - 0.6, length(p + vec3(s1, 0, 0)) - 0.6)' }, { op: 'setParam', node: 'f', param: 's1', value: 1 }]).ok)
  assert.equal(euler(await mesh()), 4, 's1 = 1: two')
  assert.ok(commit([{ op: 'setParam', node: 'f', param: 's1', value: 0.3 }]).ok)
  assert.equal(euler(await mesh()), 2, 's1 = 0.3: one')
  // 0.1.2: the form at a time (a view draws a field that reads t over the piece); the batch output stays t = 0
  assert.ok(commit([{ op: 'setParam', node: 'f', param: 'field', value: 'min(length(p - vec3(t * 0.3, 0, 0)) - 0.4, length(p + vec3(t * 0.3, 0, 0)) - 0.4)' }]).ok)
  const at = async (t: number) => { const r = await s.fieldMeshAt('f', t); assert.ok(r.ok && r.uses_time); return euler({ vertices: Array.from({ length: r.vertices.length / 3 }, (_, i) => r.vertices.slice(i * 3, i * 3 + 3)), faces: Array.from({ length: r.faces.length / 3 }, (_, i) => r.faces.slice(i * 3, i * 3 + 3)) }) }
  assert.equal(await at(0), 2, 't = 0: one'); assert.equal(await at(4), 4, 't = 4: apart')
  assert.equal(euler(await mesh()), 2, 'the batch output is the form at t = 0')
  // an agent's broken field is refused before it lands; a person's lands and fails the node with the position
  assert.equal((await s.badShapes([{ op: 'setParam', node: 'f', param: 'field', value: 'length(p) -' }]))[0]?.param, 'field')
  assert.ok(commit([{ op: 'setParam', node: 'f', param: 'field', value: 'length(p) -' }]).ok)
  const r = await s.render()
  assert.equal(r.nodes['f']!.status, 'failed'); assert.match(String(r.nodes['f']!.error), /at \d+/)
})
