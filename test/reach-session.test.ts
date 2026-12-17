import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Session } from '../src/host/session.ts'
import { lowerAct, lowerActReady } from '../src/core/act.ts'
import { tmp } from './helpers.ts'

// Reach through the session (V2-IMPL-121..137): a goal reached, morphed, blended, performed, and kept on the pad
async function work(t: any) {
  const s = Session.create(tmp(t), 'reach'); t.after(() => s.close())
  const low: any = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, 'clock rate=100 duration=2 audio=8000\nwob = oscillator(freq=3, amp=10, offset=0) @audio\nsynth = oscillator(freq=200, amp=0.3) @audio\nwob.out -> synth.freq_mod\n'))
  const h = s.store.current.head
  assert.ok(s.commit({ commandId: 'p', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'p', ops: low.ops }).ok)
  return s
}

test('reach: closer, deterministic, protected values untouched, nothing committed', async t => {
  const s = await work(t)
  const rev = s.store.current.head.revision
  const spec = { output: { node: 'synth' }, feature: 'pitch' as const, goal: [[0.2, 45], [1.8, 45]] as [number, number][], budget: 60, seed: 3 }
  const a: any = await s.reach(spec, 'human'), b: any = await s.reach(spec, 'human')
  assert.ok(a.ok && a.sweep.reach.distance < a.sweep.reach.base_distance * 0.3, `closer: ${a.sweep?.reach?.distance}`)
  assert.deepEqual(a.sweep.candidates[1].ops, b.sweep.candidates[1].ops, 'the same search finds the same')
  assert.equal(s.store.current.head.revision, rev, 'nothing changes until the person applies')
  // a protected value is never searched
  const h = s.store.current.head
  assert.ok(s.commit({ commandId: 'pr', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'protect', ops: [{ op: 'setProtected', node: 'synth', params: ['freq'] } as any] }).ok)
  const c: any = await s.reach({ ...spec, budget: 30 }, 'human')
  assert.ok(!c.ok || !c.sweep.reach.params.some((p: any) => p.node === 'synth' && p.param === 'freq'), 'synth.freq is protected')
})

test('morph, blend and a performance path', async t => {
  const s = await work(t)
  const up: any = await s.reach({ output: { node: 'synth' }, feature: 'pitch', goal: [[0.2, 40], [1.8, 50]], over_time: 1, budget: 80, params: [{ node: 'synth', param: 'freq' }] }, 'human')
  const down: any = await s.reach({ output: { node: 'synth' }, feature: 'pitch', goal: [[0.2, 50], [1.8, 40]], over_time: 1, budget: 80, params: [{ node: 'synth', param: 'freq' }] }, 'human')
  assert.ok(up.ok && down.ok)
  const m0: any = await s.reachMorph(up.sweep.id, 0), m1: any = await s.reachMorph(up.sweep.id, 1)
  assert.ok(Math.abs(m0.distance - up.sweep.reach.base_distance) < 0.05 && Math.abs(m1.distance - up.sweep.reach.distance) < 0.05, 'morph: 0 = the work, 1 = the result')
  const half: any = await s.reachBlend([{ id: up.sweep.id, w: 0.5 }, { id: down.sweep.id, w: 0.5 }])
  assert.ok(half.ok && half.goals.length === 2)
  // a path from all-up to all-down: ramps along the piece, held outside the path
  const path: any = await s.reachBlend([{ id: up.sweep.id, w: 0 }, { id: down.sweep.id, w: 0 }], false, [{ t: 0.2, w: [1, 0] }, { t: 1, w: [0.5, 0.5] }, { t: 1.8, w: [0, 1] }])
  assert.ok(path.ok)
  const op = path.ops.find((o: any) => o.node === 'synth' && o.param === 'freq')
  assert.equal(op.op, 'setRegions'); assert.equal(op.regions.length, 4)
  assert.equal(op.regions[0].from_s, 0); assert.equal(op.regions[3].to_s, 2)
  // the pad: kept with the work, one version only, four at most
  assert.ok(s.editPad({ add: { id: up.sweep.id, label: 'up' } }, 'human').ok)
  assert.ok(s.editPad({ add: { id: down.sweep.id, label: 'down' } }, 'ai:test').ok)
  assert.deepEqual(s.pad().map(e => [e.label, e.by]), [['up', 'human'], ['down', 'ai:test']])
  assert.ok(s.editPad({ clear: true }, 'human').ok && s.pad().length === 0)
})

test('a goal beyond a range says which value hit its end', async t => {
  const s = await work(t)
  // louder than the oscillator's amplitude range allows ([0, 4 × 0.3]: about -2 dB at most)
  const r: any = await s.reach({ output: { node: 'synth' }, feature: 'level', goal: [[0.2, 10], [1.8, 10]], budget: 40, params: [{ node: 'synth', param: 'amp' }] }, 'human')
  assert.ok(r.ok)
  assert.deepEqual(r.sweep.reach.at_edge, [{ node: 'synth', param: 'amp', end: 'max' }])
})

test('a self-check on a contrived goal: the search reaches what the work can do', async t => {
  const s = await work(t)
  const r: any = await s.reach({ output: { node: 'synth' }, feature: 'pitch', goal: [[0.2, 45], [1, 47], [1.8, 50]], over_time: 1, budget: 120, contrived: { seed: 5 } }, 'human')
  assert.ok(r.ok && r.sweep.reach.contrived?.ops.length, 'the hidden setting is kept')
  assert.ok(r.sweep.reach.distance < 1 && r.sweep.reach.distance < r.sweep.reach.base_distance * 0.1, `reachable by construction: ${r.sweep.reach.base_distance} -> ${r.sweep.reach.distance}`)
})
