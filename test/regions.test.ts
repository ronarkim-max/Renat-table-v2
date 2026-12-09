/**
 * Regional Override (time ranges): a human sets a value only within [from, to) of the timeline. Batch and
 * the realtime graph switch at the same sample (audio and control rate), so realtime = batch still holds.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Engine } from '../src/core/engine.ts'
import { RtGraph } from '../src/core/rtgraph.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

test('time-range overrides: piecewise values, realtime = batch at audio and control rate; human only; refused where unsupported', async t => {
  const s = WorkStore.create(tmp(t), 'reg')
  t.after(() => s.close())
  const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
  const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
    ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
  const edge = (id: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
  assert.ok(s.commit(cmd(s, [
    ...['oscillator', 'math', 'to_audio', 'to_control', 'filter', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op),
    { op: 'setClock', rate_hz: 100, duration_s: 1, audio_hz: 16000 },
    node('lfo', 'oscillator', { freq: 3, amp: 0.5, offset: 0.5 }), node('lfoA', 'to_audio'), edge('e1', 'lfo', 'out', 'lfoA', 'in'),
    node('saw', 'oscillator', { freq: 110, shape: 'saw', amp: 0.5 }, 'audio'), node('lp', 'filter', { freq: 800, q: 3 }, 'audio'), edge('e2', 'saw', 'out', 'lp', 'in'),
    node('vca', 'math', { op: 'mul' }, 'audio'), edge('e3', 'lp', 'out', 'vca', 'a'), edge('e4', 'lfoA', 'out', 'vca', 'b'),
    node('out', 'audio_out', { gain: 1 }), edge('e5', 'vca', 'out', 'out', 'left'),
  ])).ok)
  const regions: Op[] = [
    { op: 'setRegions', node: 'saw', param: 'freq', regions: [{ from_s: 0.25, to_s: 0.6, mode: 'set', amount: 220 }] },
    { op: 'setRegions', node: 'lp', param: 'freq', regions: [{ from_s: 0, to_s: 0.3, mode: 'mul', amount: 2 }, { from_s: 0.5, to_s: 1, mode: 'set', amount: 3000 }] },
    { op: 'setRegions', node: 'lfo', param: 'amp', regions: [{ from_s: 0.4, to_s: 0.7, mode: 'set', amount: 0 }] }, // control rate
  ]
  assert.equal((s.commitOrQuarantine(cmd(s, regions.slice(0, 1), { origin: 'ai:renat', commandId: 'ai-r' })) as any).reason.code, 'forbidden')
  assert.ok(s.commit(cmd(s, regions)).ok)
  const eng = new Engine(s.registry)
  t.after(() => eng.dispose())
  const r = await eng.render(s.current.content)
  for (const [id, n] of Object.entries(r.nodes)) assert.equal(n.status, 'ok', `${id}: ${n.error}`)
  // control rate: amp 0 on samples 40..69 → only the offset (0.5) is left there, and not outside
  const lfo = r.nodes['lfo']!.outputs['out'] as Float64Array
  for (let k = 40; k < 70; k++) assert.equal(lfo[k], 0.5)
  assert.ok(lfo[39] !== 0.5 && lfo[70] !== 0.5)
  // realtime = batch
  const plan = buildRtPlan(s.current.content, s.registry, r, false)
  const g = new RtGraph(plan, 128)
  const L = new Float32Array(16000), blk = [new Float32Array(128), new Float32Array(128)]
  for (let i = 0; i < 16000; i += 128) { g.process(blk, 128); L.set(blk[0]!, i) }
  const ref = r.nodes['out']!.outputs['out_left'] as Float64Array
  let d = 0
  for (let i = 0; i < 16000; i++) d = Math.max(d, Math.abs(L[i]! - ref[i]!))
  assert.ok(d < 1e-6, `realtime vs batch ${d}`)
  // without the regions the sound differs (the test can fail)
  assert.ok(s.commit(cmd(s, regions.map(o => ({ ...(o as any), regions: [] })))).ok)
  const r2 = await eng.render(s.current.content)
  let d2 = 0
  for (let i = 0; i < 16000; i++) d2 = Math.max(d2, Math.abs((r2.nodes['out']!.outputs['out_left'] as Float64Array)[i]! - ref[i]!))
  assert.ok(d2 > 0.05)
  // unsupported: a rate converter, a restart-only parameter
  assert.equal((s.commitOrQuarantine(cmd(s, [{ op: 'setRegions', node: 'lfo', param: 'phase', regions: [{ from_s: 0, to_s: 1, mode: 'set', amount: 0.5 }] }])) as any).code, 'invalid-op')
})

test('regression: selective revert of a time-range step puts the regions back (own change key)', t => {
  const s = WorkStore.create(tmp(t), 'reg2')
  t.after(() => s.close())
  const osc = s.registry.native('renat.prim.oscillator').manifest.module.hash
  assert.ok(s.commit(cmd(s, [{ op: 'pinModule', pin: s.registry.pinOf(osc) }, { op: 'addNode', node: { id: 'a', module: osc, label: 'a', params: { freq: 2 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }])).ok)
  const r = s.commit(cmd(s, [{ op: 'setRegions', node: 'a', param: 'freq', regions: [{ from_s: 1, to_s: 2, mode: 'set', amount: 9 }] }]))
  assert.ok(r.ok)
  assert.ok(s.commit(cmd(s, [{ op: 'setParam', node: 'a', param: 'freq', value: 3 }])).ok, 'a later base change of the same parameter')
  const rv = s.revertStep(r.ok ? r.head.revision : -1, 'human', { revision: s.current.head.revision, hash: s.current.head.hash })
  assert.ok(rv.ok, JSON.stringify(rv))
  assert.equal(s.current.content.nodes['a']!.regions, undefined, 'regions removed')
  assert.equal(s.current.content.nodes['a']!.params['freq'], 3, 'the later base change kept')
})
