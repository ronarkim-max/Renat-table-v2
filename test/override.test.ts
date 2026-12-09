/**
 * Relative Override (ARCHITECTURE Override & Pin): a human's "× amount" / "+ amount" on a parameter keeps
 * applying on top of the base value while the base changes (an AI may still change the base); only a
 * human sets or clears it; the value used is kept in the parameter's range; batch, realtime, revert
 * and version diffs all see it.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { diffOps } from '../src/core/diff.ts'
import { applyOps } from '../src/core/document.ts'
import { Engine } from '../src/core/engine.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

test('relative override: base × amount survives base changes by an AI; only a human sets/clears it', async t => {
  const s = WorkStore.create(tmp(t), 'ovr')
  t.after(() => s.close())
  const osc = s.registry.native('renat.prim.oscillator').manifest.module.hash
  const node = (id: string, params = {}): Op => ({ op: 'addNode', node: { id, module: osc, label: id, params, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  assert.ok(s.commit(cmd(s, [{ op: 'pinModule', pin: s.registry.pinOf(osc) }, { op: 'setClock', rate_hz: 100, duration_s: 2 }, node('a', { freq: 2 }), node('ref', { freq: 3 })])).ok)
  assert.equal((s.commitOrQuarantine(cmd(s, [{ op: 'setOverride', node: 'a', param: 'freq', mode: 'mul', amount: 1.5 }], { origin: 'ai:renat', commandId: 'ai-o' })) as any).reason.code, 'forbidden')
  const set = s.commit(cmd(s, [{ op: 'setOverride', node: 'a', param: 'freq', mode: 'mul', amount: 1.5 }], { label: 'freq ×1.5' }))
  assert.ok(set.ok)
  const eng = new Engine(s.registry)
  t.after(() => eng.dispose())
  let r = await eng.render(s.current.content)
  assert.deepEqual(Array.from(r.nodes['a']!.outputs['out'] as Float64Array), Array.from(r.nodes['ref']!.outputs['out'] as Float64Array), '2 Hz × 1.5 runs as 3 Hz')
  // the AI changes the base; the human's ratio still applies
  assert.ok(s.commitOrQuarantine(cmd(s, [{ op: 'setParam', node: 'a', param: 'freq', value: 4 }], { origin: 'ai:renat', commandId: 'ai-base' })).ok)
  assert.equal(s.current.content.nodes['a']!.params['freq'], 4)
  assert.ok(s.commit(cmd(s, [{ op: 'setParam', node: 'ref', param: 'freq', value: 6 }])).ok)
  r = await eng.render(s.current.content)
  assert.deepEqual(Array.from(r.nodes['a']!.outputs['out'] as Float64Array), Array.from(r.nodes['ref']!.outputs['out'] as Float64Array), '4 Hz × 1.5 = 6 Hz')
  // realtime sees the value used, not the base
  assert.equal(buildRtPlan(s.current.content, s.registry, null).nodes.find(n => n.id === 'a')!.params['freq'], 6)
  // the AI cannot remove it
  assert.equal((s.commitOrQuarantine(cmd(s, [{ op: 'clearOverride', node: 'a', param: 'freq' }], { origin: 'ai:renat', commandId: 'ai-clear' })) as any).reason.code, 'forbidden')
  assert.ok(s.current.content.nodes['a']!.overrides?.['freq'])
  // kept in range
  assert.ok(s.commit(cmd(s, [{ op: 'setOverride', node: 'a', param: 'amp', mode: 'add', amount: -1e9 }])).ok)
  const plan = buildRtPlan(s.current.content, s.registry, null).nodes.find(n => n.id === 'a')!
  const ampSpec = s.registry.get(osc)!.manifest.parameters.find(p => p.id === 'amp')!
  assert.equal(plan.params['amp'], ampSpec.range?.[0] ?? -1e9 + 1)
  // version diff carries overrides both ways
  const now = s.current.content, before = s.load(s.history().journal[1]!.to)
  for (const [f, to] of [[before, now], [now, before]] as const) {
    const { next } = applyOps(f, diffOps(f, to), s.registry, 'human')
    assert.deepEqual(next.nodes['a']!.overrides ?? null, to.nodes['a']!.overrides ?? null)
  }
  // selective revert of the step that set the ratio removes it, keeps the AI's base
  const rv = s.revertStep(set.ok ? set.head.revision : -1, 'human', { revision: s.current.head.revision, hash: s.current.head.hash })
  assert.ok(rv.ok, JSON.stringify(rv))
  assert.equal(s.current.content.nodes['a']!.overrides?.['freq'], undefined)
  assert.equal(s.current.content.nodes['a']!.params['freq'], 4)
})

test('regression: the engine cache sees override-only and domain-only changes (same engine instance)', async t => {
  const s = WorkStore.create(tmp(t), 'ovr2')
  t.after(() => s.close())
  const osc = s.registry.native('renat.prim.oscillator').manifest.module.hash
  assert.ok(s.commit(cmd(s, [{ op: 'pinModule', pin: s.registry.pinOf(osc) }, { op: 'setClock', rate_hz: 100, duration_s: 1, audio_hz: 8000 },
    { op: 'addNode', node: { id: 'a', module: osc, label: 'a', params: { freq: 2 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }])).ok)
  const eng = new Engine(s.registry)
  t.after(() => eng.dispose())
  const out = async () => Array.from((await eng.render(s.current.content)).nodes['a']!.outputs['out'] as Float64Array)
  const r0 = await out()
  assert.ok(s.commit(cmd(s, [{ op: 'setOverride', node: 'a', param: 'freq', mode: 'mul', amount: 2 }])).ok)
  const r1 = await out()
  assert.notDeepEqual(r1, r0, 'override-only change re-renders')
  assert.ok(s.commit(cmd(s, [{ op: 'setDomain', node: 'a', domain: 'audio' }])).ok)
  const r2 = await out()
  assert.equal(r2.length, 8000, 'domain-only change re-renders at the audio rate')
})

test('functional override map-linear/1: the value used is a pinned mapping of the base value', t => {
  const s = WorkStore.create(tmp(t), 'ovr3')
  try {
    const osc = s.registry.native('renat.prim.oscillator').manifest.module.hash
    assert.ok(s.commit(cmd(s, [{ op: 'pinModule', pin: s.registry.pinOf(osc) }, { op: 'addNode', node: { id: 'a', module: osc, label: 'a', params: { freq: 5 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }])).ok)
    const used = () => buildRtPlan(s.current.content, s.registry, null).nodes.find(n => n.id === 'a')!.params['freq']
    const map: Op = { op: 'setOverride', node: 'a', param: 'freq', mode: 'map', fn: 'map-linear/1', points: [[0, 0], [10, 100], [20, 100]] }
    assert.equal((s.commitOrQuarantine(cmd(s, [map], { origin: 'ai:renat', commandId: 'ai-m' })) as any).reason.code, 'forbidden')
    assert.ok(s.commit(cmd(s, [map])).ok)
    assert.equal(used(), 50, '5 → 50 on the first segment')
    assert.ok(s.commitOrQuarantine(cmd(s, [{ op: 'setParam', node: 'a', param: 'freq', value: 15 }], { origin: 'ai:renat', commandId: 'ai-b' })).ok)
    assert.equal(used(), 100, 'the AI changes the base; the mapping still applies (15 → 100)')
    assert.ok(s.commit(cmd(s, [{ op: 'setParam', node: 'a', param: 'freq', value: 400 }])).ok)
    assert.equal(used(), 100, 'held flat past the last point')
    for (const bad of [[[0, 0]], [[10, 0], [0, 1]], [[0, NaN], [1, 1]]] as any[]) {
      assert.ok(['invalid-op', 'invalid-command'].includes((s.commit(cmd(s, [{ ...map, points: bad } as Op])) as any).code), JSON.stringify(bad)) // NaN is not JSON data: refused before the ops
    }
    assert.equal((s.commit(cmd(s, [{ ...map, fn: 'map-cubic/9' } as any])) as any).code, 'invalid-op', 'an unknown (unpinned) function is refused')
  } finally { s.close() }
})
