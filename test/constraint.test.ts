/**
 * Constraint Pin (ARCHITECTURE Override & Pin): a human pins a relation between parameter values; a
 * command by anyone else that breaks a relation which held before is not applied (it waits as a
 * candidate); keeping the relation is fine; a human may break it (shown as a warning).
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

test('ratio / order relations hold against AI commands; human may break; values used include overrides', t => {
  const s = WorkStore.create(tmp(t), 'cst')
  t.after(() => s.close())
  const osc = s.registry.native('renat.prim.oscillator').manifest.module.hash
  const node = (id: string, params = {}): Op => ({ op: 'addNode', node: { id, module: osc, label: id, params, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  assert.ok(s.commit(cmd(s, [{ op: 'pinModule', pin: s.registry.pinOf(osc) }, node('a', { freq: 100 }), node('b', { freq: 200 }), node('c', { freq: 50 })])).ok)
  const ratio: Op = { op: 'putConstraint', constraint: { id: 'octave', a: { node: 'a', param: 'freq' }, b: { node: 'b', param: 'freq' }, rel: 'ratio', value: 2 } }
  assert.equal((s.commitOrQuarantine(cmd(s, [ratio], { origin: 'ai:renat', commandId: 'ai-pin' })) as any).reason.code, 'forbidden', 'an AI cannot pin a relation')
  assert.ok(s.commit(cmd(s, [ratio, { op: 'putConstraint', constraint: { id: 'below', a: { node: 'c', param: 'freq' }, b: { node: 'a', param: 'freq' }, rel: 'order' } }])).ok)
  const ai = (ops: Op[], id: string) => s.commitOrQuarantine(cmd(s, ops, { origin: 'ai:renat', commandId: id })) as any
  const r1 = ai([{ op: 'setParam', node: 'a', param: 'freq', value: 150 }], 'ai-1')
  assert.equal(r1.code, 'conflict-pending'); assert.equal(r1.reason.code, 'constraint')
  assert.equal(s.current.content.nodes['a']!.params['freq'], 100)
  assert.ok(ai([{ op: 'setParam', node: 'a', param: 'freq', value: 150 }, { op: 'setParam', node: 'b', param: 'freq', value: 300 }], 'ai-2').ok, 'keeping the relation is fine')
  assert.equal(ai([{ op: 'setParam', node: 'c', param: 'freq', value: 200 }], 'ai-3').reason.code, 'constraint', 'order c ≤ a')
  assert.equal(ai([{ op: 'removeNode', id: 'b' }], 'ai-4').reason.code, 'constraint', 'removing a side breaks it')
  assert.equal(ai([{ op: 'removeConstraint', id: 'octave' }], 'ai-5').reason.code, 'forbidden')
  // a human override on b is part of the value used: ×1 keeps it, ×1.5 by a human breaks it (allowed, warned)
  assert.ok(s.commit(cmd(s, [{ op: 'setOverride', node: 'b', param: 'freq', mode: 'mul', amount: 1.5 }])).ok)
  assert.ok(s.issues().warnings.some(w => w.code === 'constraint-broken' && w.at === 'octave'))
  // while it does not hold, it does not block (only a break of a holding relation is refused)
  assert.ok(ai([{ op: 'setParam', node: 'a', param: 'freq', value: 160 }, { op: 'setParam', node: 'c', param: 'freq', value: 10 }], 'ai-6').ok)
})
