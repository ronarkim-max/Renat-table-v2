/** Demonstrated edits become a reusable tool (adapted from V1 CW-605/606): record → test → register (human) → run elsewhere. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Session } from '../src/host/session.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

function setup(t: any) {
  const dir = tmp(t)
  const s = Session.create(dir, 'tools')
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const c = (ops: Op[], label = 'edit') => { const h = s.store.current.head; const r = s.commit({ commandId: `c${h.revision}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label, ops }); assert.ok(r.ok, JSON.stringify(r)); return s.store.current.head.revision }
  const node = (id: string, m: string, params = {}): Op => ({ op: 'addNode', node: { id, module: H(m), label: id, params, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  const at = () => ({ revision: s.store.current.head.revision, hash: s.store.current.head.hash })
  return { s, dir, H, c, node, at }
}

test('record "LFO into the filter cutoff + resonance" on one filter, run it on another; wrong kind refused; one undo', t => {
  const { s, H, c, node, at } = setup(t)
  c([...['oscillator', 'filter', 'noise'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
    node('src', 'noise'), node('f1', 'filter', { freq: 500 }), node('f2', 'filter', { freq: 900 }),
    { op: 'connect', edge: { id: 'e0', from: { node: 'src', port: 'out' }, to: { node: 'f1', port: 'in' } } }], 'build')
  // the demonstration, three ordinary edits
  const a = c([node('lfo', 'oscillator', { freq: 0.5, amp: 1 })], 'add LFO')
  c([{ op: 'connect', edge: { id: 'm1', from: { node: 'lfo', port: 'out' }, to: { node: 'f1', port: 'cutoff_mod' } } }], 'wire LFO → cutoff')
  const b = c([{ op: 'setParam', node: 'f1', param: 'q', value: 6 }], 'resonance 6')
  const r = s.recordTool(a, b, 'wobble filter', 'human')
  assert.ok(r.ok, JSON.stringify(r))
  const tool = r.ok ? r.tool : null!
  assert.equal(tool.status, 'tested', tool.test?.message)
  assert.deepEqual(tool.roles.map(x => [x.var, x.module, x.from]), [['$1', 'renat.prim.filter', 'f1']])
  assert.deepEqual(tool.created.nodes, ['lfo'])
  // not runnable until registered; an agent cannot register
  assert.equal((s.runTool(tool.id, { $1: 'f2' }, 'human', at()) as any).code, 'not-registered')
  assert.equal(s.registerTool(tool.id, 'agent').ok, false)
  assert.ok(s.registerTool(tool.id, 'human').ok)
  // wrong kind for the role
  assert.equal((s.runTool(tool.id, { $1: 'src' }, 'human', at()) as any).code, 'role-mismatch')
  const before = s.store.current.head.hash
  const run = s.runTool(tool.id, { $1: 'f2' }, 'human', at())
  assert.ok(run.ok, JSON.stringify(run))
  const w = s.store.current.content
  assert.equal(w.nodes['f2']!.params['q'], 6)
  assert.ok(w.nodes['lfo_2'], 'a new LFO for this run')
  assert.ok(Object.values(w.edges).some(e => e.from.node === 'lfo_2' && e.to.node === 'f2' && e.to.port === 'cutoff_mod'))
  assert.equal(w.nodes['f1']!.params['q'], 6); assert.ok(w.nodes['lfo'], 'the original is untouched')
  assert.ok(s.undo().ok)
  assert.equal(s.store.current.head.hash, before, 'one undo removes the whole run')
  s.close()
})

test('a removed connection is generalised to "the input of the role"; tools survive reopen', t => {
  const { s, dir, H, c, node, at } = setup(t)
  c([...['oscillator', 'filter', 'noise'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
    node('n', 'noise'), node('o', 'oscillator', { freq: 110 }), node('f1', 'filter'), node('f2', 'filter'),
    { op: 'connect', edge: { id: 'e1', from: { node: 'n', port: 'out' }, to: { node: 'f1', port: 'in' } } },
    { op: 'connect', edge: { id: 'e2', from: { node: 'n', port: 'out' }, to: { node: 'f2', port: 'in' } } }], 'build')
  const a = c([{ op: 'disconnect', id: 'e1' }, { op: 'connect', edge: { id: 'e3', from: { node: 'o', port: 'out' }, to: { node: 'f1', port: 'in' } } }], 'oscillator instead of noise')
  const r = s.recordTool(a, a, 'swap source', 'ai:renat')
  assert.ok(r.ok)
  const tool = r.ok ? r.tool : null!
  assert.equal(tool.status, 'tested', tool.test?.message)
  assert.deepEqual(tool.roles.map(x => x.from).sort(), ['f1', 'o'])
  assert.ok(tool.ops.some(o => o.op === 'disconnectInput'))
  s.registerTool(tool.id, 'human')
  const f = tool.roles.find(x => x.from === 'f1')!.var, o = tool.roles.find(x => x.from === 'o')!.var
  s.close()
  const s2 = Session.open(dir)
  t.after(() => s2.close())
  assert.equal(s2.tools.get(tool.id)!.status, 'registered')
  const h = s2.store.current.head
  const run = s2.runTool(tool.id, { [f]: 'f2', [o]: 'o' }, 'human', { revision: h.revision, hash: h.hash })
  assert.ok(run.ok, JSON.stringify(run))
  const edges = Object.values(s2.store.current.content.edges)
  assert.ok(!edges.some(e => e.id === 'e2'), 'the existing connection into f2.in was replaced')
  assert.ok(edges.some(e => e.from.node === 'o' && e.to.node === 'f2' && e.to.port === 'in'))
  void at
})

test('a relation pin made in the recording is rebound to the run’s nodes with a new id', t => {
  const { s, H, c, node, at } = setup(t)
  c([...['oscillator', 'filter'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op), node('f1', 'filter', { freq: 500 }), node('f2', 'filter', { freq: 700 })], 'build')
  const a = c([node('lfo', 'oscillator', { freq: 1 })], 'add LFO')
  const b = c([{ op: 'putConstraint', constraint: { id: 'k1', a: { node: 'lfo', param: 'freq' }, b: { node: 'f1', param: 'freq' }, rel: 'ratio', value: 500 } }], 'pin ratio')
  const r = s.recordTool(a, b, 'lfo tied to cutoff', 'human')
  assert.ok(r.ok && r.tool.status === 'tested', JSON.stringify(r.ok ? r.tool.test : r))
  s.registerTool(r.ok ? r.tool.id : '', 'human')
  const run = s.runTool(r.ok ? r.tool.id : '', { $1: 'f2' }, 'human', at())
  assert.ok(run.ok, JSON.stringify(run))
  const ks = Object.values(s.store.current.content.constraints ?? {})
  assert.equal(ks.length, 2)
  const k2 = ks.find(k => k.id !== 'k1')!
  assert.deepEqual([k2.a.node, k2.b.node], ['lfo_2', 'f2'])
  s.close()
})
