/** Listening to one node (monitor): its audio output reaches both channels instead of the speakers; the work is unchanged; kept across plan swaps while the node exists. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RtGraph } from '../src/core/rtgraph.ts'
import { LiveGraph } from '../src/core/rtswap.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

function setup(t: any) {
  const s = WorkStore.create(tmp(t), 'mon'); t.after(() => s.close())
  const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
  const n = (id: string, m: string, params: Record<string, unknown>, audio = true): Op =>
    ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, ...(audio ? { domain: 'audio' } : {}) } })
  const e = (id: string, a: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id, from: { node: a, port: 'out' }, to: { node: b, port: bp } } })
  assert.ok(s.commit(cmd(s, [...['oscillator', 'filter', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op),
    { op: 'setClock', rate_hz: 100, duration_s: 2, audio_hz: 8000 },
    n('saw', 'oscillator', { freq: 110, shape: 'saw' }), n('lp', 'filter', { freq: 400 }), n('lfo', 'oscillator', { freq: 1 }, false),
    n('spk', 'audio_out', { gain: 0.5 }, false), e('a', 'saw', 'lp', 'in'), e('b', 'lp', 'spk', 'left')])).ok)
  return { s, plan: () => buildRtPlan(s.current.content, s.registry, null, true), H, n }
}
const run = (g: { process: (o: Float32Array[], n: number) => unknown }, blocks: number) => {
  const L: number[] = [], R: number[] = []
  const o = [new Float32Array(128), new Float32Array(128)]
  for (let i = 0; i < blocks; i++) { g.process(o, 128); L.push(...o[0]!); R.push(...o[1]!) }
  return { L, R }
}

test('monitor: a node\'s audio output on both channels at unity; back to the speakers with null; control or unknown outputs refused', t => {
  const { plan } = setup(t)
  const ref = new RtGraph(plan(), 128), g = new RtGraph(plan(), 128)
  assert.equal(g.monitor('lfo'), false, 'a control-rate output is not something to listen to')
  assert.equal(g.monitor('nope'), false); assert.equal(g.monitor('saw', 'nope'), false)
  assert.equal(g.monitor('saw'), true)
  // reference: the saw itself, read through a speaker-less graph (lp's input = saw: compare with the saw's own output)
  const saw = new RtGraph(plan(), 128); saw.monitor('saw', 'out')
  const a = run(g, 10), b = run(saw, 10)
  assert.deepEqual(a.L, b.L); assert.deepEqual(a.L, a.R, 'both channels')
  const spk = run(ref, 10)
  assert.ok(Math.max(...a.L.map(Math.abs)) > 0.9 && Math.max(...spk.L.map(Math.abs)) < 0.6, 'unity, not the speaker gain')
  g.monitor(null); ref.monitor(null)
  assert.deepEqual(run(g, 5).L, run(ref, 5).L, 'back to the work\'s speakers, same position')
})

test('LiveGraph keeps listening across a plan swap while the node exists, and returns to the speakers when it is removed', t => {
  const { s, plan } = setup(t)
  const live = new LiveGraph()
  live.set(new RtGraph(plan(), 128))
  assert.equal(live.monitor('lp'), true); assert.equal(live.monitored, 'lp')
  run(live, 4)
  live.set(new RtGraph(plan(), 128)) // a structural edit elsewhere: same nodes
  assert.equal(live.monitored, 'lp'); assert.equal(live.g!.monitoring, true)
  assert.ok(s.commit(cmd(s, [{ op: 'disconnect', id: 'b' }, { op: 'removeNode', id: 'lp' }])).ok)
  live.set(new RtGraph(plan(), 128))
  assert.equal(live.monitored, null); assert.equal(live.g!.monitoring, false)
})

test('switching to a node and back cross-fades over monitorFade samples (device output only)', t => {
  const { plan } = setup(t)
  const F = 50
  const a = new RtGraph(plan(), 128), ref = new RtGraph(plan(), 128), solo = new RtGraph(plan(), 128)
  solo.monitor('lp')
  const o = [new Float32Array(128), new Float32Array(128)], r = [new Float32Array(128), new Float32Array(128)], q = [new Float32Array(128), new Float32Array(128)]
  for (let i = 0; i < 3; i++) { a.process(o, 128); ref.process(r, 128); solo.process(q, 128) }
  a.monitorFade = F; a.monitor('lp')
  a.process(o, 128); ref.process(r, 128); solo.process(q, 128)
  for (let i = 0; i < 128; i++) {
    const k = i < F ? (i + 1) / F : 1
    assert.ok(Math.abs(o[0]![i]! - (q[0]![i]! * k + r[0]![i]! * (1 - k))) < 1e-6, `sample ${i}`)
  }
})
