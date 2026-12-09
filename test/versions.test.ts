/**
 * Versions (adapted from V1 BRANCH-01/PD-09): keep a named state, go on working, compare by re-rendering
 * both, bring the version back as a candidate the human adopts in whole or in part. Survives reopen.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Session } from '../src/host/session.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

test('save a version, change the work, compare, bring back part of it, reopen', async t => {
  const dir = tmp(t)
  let s = Session.create(dir, 'ver')
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const at = () => ({ revision: s.store.current.head.revision, hash: s.store.current.head.hash })
  const c = (ops: Op[], label = 'edit') => { const h = s.store.current.head; const r = s.commit({ commandId: `c${h.revision}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label, ops }); assert.ok(r.ok, JSON.stringify(r)) }
  const node = (id: string, m: string, params = {}): Op => ({ op: 'addNode', node: { id, module: H(m), label: id, params, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  c([{ op: 'pinModule', pin: s.store.registry.pinOf(H('oscillator')) }, { op: 'pinModule', pin: s.store.registry.pinOf(H('math')) },
    { op: 'setClock', rate_hz: 100, duration_s: 1 }, node('o', 'oscillator', { freq: 1, amp: 1 }), node('m', 'math', { op: 'mul', b: 2 }),
    { op: 'connect', edge: { id: 'e', from: { node: 'o', port: 'out' }, to: { node: 'm', port: 'a' } } }], 'build')
  const v = s.store.saveVersion('calm', 'human')
  c([{ op: 'setParam', node: 'o', param: 'freq', value: 5 }, { op: 'setParam', node: 'm', param: 'b', value: 3 }], 'busier')
  // compare: both changed outputs reported with their size, nothing ranked
  const cmp = await s.compareVersion(v.id) as any
  assert.ok(cmp.ok)
  assert.equal(cmp.nodes['o'].status, 'different'); assert.equal(cmp.nodes['m'].status, 'different')
  assert.ok(cmp.nodes['o'].outputs['out'].max_abs_diff > 0.1)
  // bring it back as a candidate: nothing changes until a human adopts; take only the freq part
  const off = s.store.offerVersion(v.id, 'human') as any
  assert.equal(off.code, 'conflict-pending')
  assert.equal(s.store.current.content.nodes['o']!.params['freq'], 5, 'offering changes nothing')
  assert.equal((s.store.offerVersion(v.id, 'human') as any).duplicate, true, 'offered once')
  const cand = s.store.pending().find(x => x.id === off.pending)!
  assert.equal(cand.reason.code, 'version')
  const iFreq = cand.ops.findIndex((o: any) => o.op === 'setParam' && o.param === 'freq')
  assert.ok(iFreq >= 0)
  assert.ok(s.adoptPending(off.pending, 'human', at(), [iFreq]).ok)
  assert.equal(s.store.current.content.nodes['o']!.params['freq'], 1, 'freq back from the version')
  assert.equal(s.store.current.content.nodes['m']!.params['b'], 3, 'the rest kept')
  s.close()
  s = Session.open(dir)
  t.after(() => s.close())
  assert.deepEqual(s.store.versions().map(x => x.label), ['calm'])
  const cmp2 = await s.compareVersion(v.id) as any
  assert.equal(cmp2.nodes['o'].status, 'same'); assert.equal(cmp2.nodes['m'].status, 'different')
})
