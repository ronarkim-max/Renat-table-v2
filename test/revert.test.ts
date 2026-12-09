/**
 * Selective revert (adapted from V1 D7): put back what one earlier step changed, keeping everything
 * after it, as a new undoable human revision; refuse — listing the later steps — when a later step
 * changed the same thing, unless the human includes them.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

function setup(t: any) {
  const dir = tmp(t)
  const s = WorkStore.create(dir, 'rv')
  t.after(() => s.close())
  const osc = s.registry.native('renat.prim.oscillator').manifest.module.hash
  const math = s.registry.native('renat.prim.math').manifest.module.hash
  const node = (id: string, h: string, params = {}): Op => ({ op: 'addNode', node: { id, module: h, label: id, params, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  assert.ok(s.commit(cmd(s, [{ op: 'pinModule', pin: s.registry.pinOf(osc) }, { op: 'pinModule', pin: s.registry.pinOf(math) }, node('a', osc, { freq: 1 }), node('b', math), node('c', math)], { label: 'build' })).ok)
  const step = (ops: Op[], label: string, origin = 'human') => { const r = s.commit(cmd(s, ops, { label, origin })); assert.ok(r.ok, JSON.stringify(r)); return r.ok ? r.head.revision : -1 }
  const at = () => ({ revision: s.current.head.revision, hash: s.current.head.hash })
  return { s, dir, step, at }
}
const p = (s: WorkStore, n: string, k: string) => s.current.content.nodes[n]?.params[k]

test('revert one past step; later steps on other things stay; one undo removes the revert', t => {
  const { s, step, at } = setup(t)
  const r1 = step([{ op: 'setParam', node: 'a', param: 'freq', value: 3 }], 'freq 3', 'ai:renat')
  step([{ op: 'setParam', node: 'a', param: 'amp', value: 0.5 }], 'amp 0.5')
  step([{ op: 'connect', edge: { id: 'e1', from: { node: 'a', port: 'out' }, to: { node: 'b', port: 'a' } } }], 'wire')
  step([{ op: 'setTitle', title: 'Later' }], 'title')
  const before = s.current.head
  assert.equal(s.revertStep(r1, 'ai:renat', at()).ok, false, 'only a human reverts selectively')
  const r = s.revertStep(r1, 'human', at())
  assert.ok(r.ok, JSON.stringify(r))
  assert.equal(p(s, 'a', 'freq'), 1, 'the AI change is reverted')
  assert.equal(p(s, 'a', 'amp'), 0.5, 'a later change of another parameter of the same node stays')
  assert.ok(s.current.content.edges['e1']); assert.equal(s.current.content.title, 'Later')
  const e = s.history().journal.at(-1)!
  assert.equal(e.origin, 'human'); assert.deepEqual(e.reverts, [r1]); assert.match(e.label, /^revert: freq 3/)
  assert.ok(s.undo('human').ok)
  assert.equal(s.current.head.hash, before.hash, 'one undo removes the revert')
})

test('a later step that changed the same thing blocks the revert (listed); including it reverts both', t => {
  const { s, step, at } = setup(t)
  const r1 = step([{ op: 'setParam', node: 'a', param: 'freq', value: 3 }], 'freq 3')
  const r2 = step([{ op: 'setParam', node: 'a', param: 'freq', value: 5 }], 'freq 5')
  step([{ op: 'setParam', node: 'b', param: 'b', value: 2 }], 'b.b 2')
  const c = s.revertStep(r1, 'human', at()) as any
  assert.equal(c.code, 'revert-conflict')
  assert.deepEqual(c.later.map((x: any) => x.seq), [r2])
  assert.equal(p(s, 'a', 'freq'), 5, 'nothing changed')
  const r = s.revertStep(r1, 'human', at(), true)
  assert.ok(r.ok, JSON.stringify(r))
  assert.equal(p(s, 'a', 'freq'), 1); assert.equal(p(s, 'b', 'b'), 2)
  assert.deepEqual(s.history().journal.at(-1)!.reverts, [r1, r2])
})

test('structure: revert a node removal (node + its edges come back) or a connection; refusals', t => {
  const { s, step, at, dir } = setup(t)
  step([{ op: 'connect', edge: { id: 'e1', from: { node: 'a', port: 'out' }, to: { node: 'b', port: 'a' } } }], 'wire a→b')
  const rm = step([{ op: 'removeNode', id: 'a' }], 'remove a')
  step([{ op: 'setParam', node: 'c', param: 'b', value: 4 }], 'c.b 4')
  assert.ok(s.revertStep(rm, 'human', at()).ok)
  assert.ok(s.current.content.nodes['a'] && s.current.content.edges['e1'], 'node and its connection are back')
  assert.equal(p(s, 'c', 'b'), 4)
  // a connection whose input was taken by a later connection: conflict on the input
  const w = step([{ op: 'disconnect', id: 'e1' }], 'unwire')
  step([{ op: 'connect', edge: { id: 'e2', from: { node: 'c', port: 'out' }, to: { node: 'b', port: 'a' } } }], 'wire c→b')
  assert.equal((s.revertStep(w, 'human', at()) as any).code, 'revert-conflict')
  // stale, unknown, after an undo
  assert.equal((s.revertStep(w, 'human', { revision: 0, hash: 'x' }) as any).code, 'stale')
  assert.equal((s.revertStep(999, 'human', at()) as any).code, 'not-revertible')
  assert.ok(s.undo('human').ok)
  assert.equal((s.revertStep(w, 'human', at()) as any).code, 'not-revertible')
  s.close()
  // reverts are ordinary revisions: survive reopen with their provenance
  const s2 = WorkStore.open(dir)
  t.after(() => s2.close())
  assert.ok(s2.history().journal.some(e => e.reverts?.includes(rm)))
})
