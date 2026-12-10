/**
 * Recorded take (sensor → work): the work holds only the data's sha256; the engine reads <work>/assets/<hash>.f32.
 * Read back at the take's own rate (linear), gain and offset; the same every render; a missing or altered take is
 * an error, never silence; realtime playback gets it from the batch side; a cut piece continues where it stopped.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine } from '../src/core/engine.ts'
import { primitives } from '../src/core/primitives.ts'
import { RtGraph, TAP_HEADER, tapBufferSize } from '../src/core/rtgraph.ts'
import { LiveGraph } from '../src/core/rtswap.ts'
import { buildRtPlan, realtimeBatchNodes } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

function keep(dir: string, xs: number[]): string {
  const b = Buffer.from(new Float32Array(xs).buffer), h = createHash('sha256').update(b).digest('hex')
  mkdirSync(join(dir, 'assets'), { recursive: true }); writeFileSync(join(dir, 'assets', `${h}.f32`), b)
  return h
}

test('take: resampled read-back, gain, offset, deterministic; missing or altered data is an error', async t => {
  const dir = tmp(t), s = WorkStore.create(dir, 'take'); t.after(() => s.close())
  const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
  const ramp = Array.from({ length: 50 }, (_, i) => i / 50) // 1 s at 50 Hz
  const h = keep(dir, ramp)
  const node = (id: string, params: Record<string, unknown>): Op => ({ op: 'addNode', node: { id, module: H('take'), label: id, params: params as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  assert.ok(s.commit(cmd(s, [{ op: 'pinModule', pin: s.registry.pinOf(H('take')) }, { op: 'setClock', rate_hz: 100, duration_s: 1.5 },
    node('a', { asset: h, rate_hz: 50 }), node('g', { asset: h, rate_hz: 50, gain: 2, offset_s: 0.25 }), node('none', {})])).ok)
  const e = new Engine(s.registry); t.after(() => e.dispose())
  assert.equal(e.assetDir, null)
  const r0 = await e.render(s.current.content)
  assert.equal(r0.nodes['a']!.status, 'failed'); assert.match(String(r0.nodes['a']!.error), /no asset folder/)
  const e1 = new Engine(s.registry); t.after(() => e1.dispose())
  e1.assetDir = join(dir, 'assets')
  const r = await e1.render(s.current.content), out = (id: string) => r.nodes[id]!.outputs['out'] as Float64Array
  const a = out('a'), g = out('g')
  assert.equal(a.length, 150)
  for (let k = 0; k < 98; k++) assert.ok(Math.abs(a[k]! - k / 100) < 1e-6, `at ${k}: ${a[k]} (linear between stored samples)`)
  assert.equal(a[120], 0, 'after the take: silence')
  for (let k = 0; k < 25; k++) assert.equal(g[k], 0, 'before its offset: silence')
  assert.ok(Math.abs(g[45]! - 2 * 0.2) < 1e-6, `offset 0.25 s, gain 2: ${g[45]}`)
  assert.ok(out('none').every(x => x === 0), 'no take chosen: silence')
  const r2 = await e1.render(s.current.content)
  assert.deepEqual(r2.nodes['a']!.outputs['out'], a, 'the same every render')
  writeFileSync(join(dir, 'assets', `${h}.f32`), Buffer.from(new Float32Array(ramp.map(x => x + 1)).buffer))
  const e3 = new Engine(s.registry); e3.assetDir = join(dir, 'assets'); t.after(() => e3.dispose())
  const r3 = await e3.render(s.current.content)
  assert.equal(r3.nodes['a']!.status, 'failed'); assert.match(String(r3.nodes['a']!.error), /corrupt/)
  assert.ok(realtimeBatchNodes(s.current.content, s.registry).has('a'), 'realtime playback takes it from the batch side')
})

test('take: a piece cut anywhere continues where it stopped (snapshot / restore)', () => {
  const make = primitives().find(x => x.manifest.module.id === 'renat.prim.take')!.create
  const data = Float32Array.from({ length: 300 }, (_, i) => Math.sin(i / 7))
  const p = { asset: 'x', rate_hz: 30, gain: 1, offset_s: 0, __data: data }
  const whole = make(); whole.init(p, 0)
  const all = whole.step({}, 200, 64) as Record<string, Float64Array>
  const one = make(); one.init(p, 0)
  const first = one.step({}, 77, 64) as Record<string, Float64Array>
  const two = make(); two.init(p, 0); two.restore!(structuredClone(one.snapshot!()))
  const rest = two.step({}, 123, 64) as Record<string, Float64Array>
  assert.deepEqual(Float64Array.from([...first['out']!, ...rest['out']!]), all['out'])
})

test('take: realtime playback hears it alone (listen) and through the speakers, sample for sample', async t => {
  const dir = tmp(t), s = WorkStore.create(dir, 'take-rt'); t.after(() => s.close())
  const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
  const h = keep(dir, Array.from({ length: 4800 }, (_, i) => Math.sin(i / 9) * 0.5))
  assert.ok(s.commit(cmd(s, [...['take', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op), { op: 'setClock', rate_hz: 100, duration_s: 0.2 },
    { op: 'addNode', node: { id: 'tk', module: H('take'), label: 'tk', params: { asset: h, rate_hz: 48000 } as any, seed: 0, protected: [], state: null, domain: 'audio', at: { x: 0, y: 0 } } },
    { op: 'addNode', node: { id: 'spk', module: H('audio_out'), label: 'spk', params: { gain: 1 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }])).ok)
  const e = new Engine(s.registry); e.assetDir = join(dir, 'assets'); t.after(() => e.dispose())
  const r = await e.render(s.current.content), ref = r.nodes['tk']!.outputs['out'] as Float64Array
  const plan = buildRtPlan(s.current.content, s.registry, r, false)
  assert.ok(!plan.nodes.some(n => n.id === 'tk'), 'not a kernel in the audio thread')
  const g = new RtGraph(plan, 128), blk = [new Float32Array(128), new Float32Array(128)]
  assert.equal(g.monitor('tk'), true, 'an unwired take can be listened to')
  let d = 0
  for (let i = 0; i < 4800; i += 128) { g.process(blk, 128); for (let j = 0; j < 128 && i + j < 4800; j++) d = Math.max(d, Math.abs(blk[0]![j]! - ref[i + j]!)) }
  assert.ok(d < 1e-6, `listening = the batch render (${d})`)
  assert.equal(g.monitor('nope'), false)
  // wired to the speakers
  assert.ok(s.commit(cmd(s, [{ op: 'connect', edge: { id: 'e1', from: { node: 'tk', port: 'out' }, to: { node: 'spk', port: 'left' } } }])).ok)
  const r2 = await e.render(s.current.content), g2 = new RtGraph(buildRtPlan(s.current.content, s.registry, r2, false), 128)
  let d2 = 0
  for (let i = 0; i < 4800; i += 128) { g2.process(blk, 128); for (let j = 0; j < 128 && i + j < 4800; j++) d2 = Math.max(d2, Math.abs(blk[0]![j]! - ref[i + j]!)) }
  assert.ok(d2 < 1e-6, `through the speakers = the batch render (${d2})`)
})

test('take 0.1.1 trim: start into the recording, a length of it; 0.1.0 unchanged', () => {
  const make = primitives().find(x => x.manifest.module.id === 'renat.prim.take')!.create
  const data = Float32Array.from({ length: 100 }, (_, i) => i) // 1 s at 100 Hz: value = sample index
  const run = (p: Record<string, number>) => { const k = make(); k.init({ asset: 'x', rate_hz: 100, gain: 1, offset_s: 0, start_s: 0, length_s: 0, ...p, __data: data }, 0); return (k.step({}, 150, 100) as Record<string, Float64Array>)['out']! }
  const whole = run({})
  assert.equal(whole[10], 10); assert.equal(whole[120], 0)
  const cut = run({ start_s: 0.2, length_s: 0.3, offset_s: 0.5 })
  assert.equal(cut[49], 0, 'before its place in the piece: silence')
  assert.equal(cut[50], 20, 'begins 0.2 s into the recording')
  assert.equal(cut[78], 48)
  assert.ok(cut.slice(80).every(x => x === 0), 'after 0.3 s of it: silence')
})

test('take 0.1.2 live: while playing, a live input in place of the recording (TS and Rust graphs); without one, the recording', async t => {
  const dir = tmp(t), s = WorkStore.create(dir, 'live'); t.after(() => s.close())
  const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
  const AR = 8000, rec = Array.from({ length: AR }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 300 * i) / AR))
  const h = keep(dir, rec)
  assert.ok(s.commit(cmd(s, [...['take', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op),
    { op: 'setClock', rate_hz: 100, duration_s: 1, audio_hz: AR },
    { op: 'addNode', node: { id: 'mic', module: H('take'), label: 'mic', params: { asset: h, rate_hz: AR, gain: 0.5, live: 1 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, domain: 'audio' } },
    { op: 'addNode', node: { id: 'spk', module: H('audio_out'), label: 'spk', params: { gain: 1 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'connect', edge: { id: 'l', from: { node: 'mic', port: 'out' }, to: { node: 'spk', port: 'left' } } }])).ok)
  const e = new Engine(s.registry); t.after(() => e.dispose()); e.assetDir = join(dir, 'assets')
  const r = await e.render(s.current.content)
  const batch = r.nodes['mic']!.outputs['out'] as Float64Array
  assert.ok(Math.abs(batch[100]! - 0.25 * Math.sin((2 * Math.PI * 300 * 100) / AR)) < 1e-6, 'the batch render plays the recording (gain 0.5)')
  const plan = buildRtPlan(s.current.content, s.registry, r, false)
  assert.deepEqual(plan.live_inputs, [{ node: 'mic', port: 'out', gain: 0.5 }])
  const g = new RtGraph(plan, 128)
  const L = new Float32Array(128), R = new Float32Array(128)
  // no live input: the recording
  g.process([L, R], 128)
  for (let i = 0; i < 128; i++) assert.ok(Math.abs(L[i]! - batch[i]!) < 1e-6, `recording at ${i}`)
  // a live input: it, at the take's gain, sample for sample with the callback
  const mic = Float32Array.from({ length: 128 }, (_, i) => Math.fround(0.8 * Math.cos(i / 5)))
  g.setLiveInput(mic); g.process([L, R], 128)
  for (let i = 0; i < 128; i++) assert.ok(Math.abs(L[i]! - 0.5 * mic[i]!) < 1e-6, `live at ${i}`)
  // off again: the recording where the piece is now
  g.setLiveInput(null); g.process([L, R], 128)
  for (let i = 0; i < 128; i++) assert.ok(Math.abs(L[i]! - batch[256 + i]!) < 1e-6, `recording again at ${i}`)
  // behind a delayed edge the live input is delayed like the recording (it was played undelayed before)
  const D = 50, gd = new RtGraph({ ...plan, edges: plan.edges.map(x => ({ ...x, delay: D })) }, 128)
  const rd = (q: number) => q >= 0 ? batch[q]! : 0
  gd.process([L, R], 128)
  for (let i = 0; i < 128; i++) assert.ok(Math.abs(L[i]! - rd(i - D)) < 1e-6, `delayed recording at ${i}`)
  gd.setLiveInput(mic); gd.process([L, R], 128)
  for (let i = 0; i < 128; i++) assert.ok(Math.abs(L[i]! - (i < D ? rd(128 + i - D) : 0.5 * mic[i - D]!)) < 1e-6, `delayed live at ${i}`)
  gd.setLiveInput(null); gd.process([L, R], 128)
  for (let i = 0; i < 128; i++) assert.ok(Math.abs(L[i]! - rd(256 + i - D)) < 1e-6, `delayed recording again at ${i}`)
  // listening to the live take alone hears the live input while one is given, else its recording
  const gm = new RtGraph(plan, 128); assert.ok(gm.monitor('mic'))
  gm.process([L, R], 128)
  for (let i = 0; i < 128; i++) assert.ok(Math.abs(R[i]! - batch[i]!) < 1e-6, `listening: recording at ${i}`)
  gm.setLiveInput(mic); gm.process([L, R], 128)
  for (let i = 0; i < 128; i++) assert.ok(Math.abs(R[i]! - 0.5 * mic[i]!) < 1e-6, `listening: live at ${i}`)
  // a live take watched directly by a view (a tap on the external): the live input while one is given
  const gt = new RtGraph({ ...plan, taps: [{ view: 'v', input: 'swell', node: 'mic', port: 'out', domain: 'audio', ext: true }] }, 128)
  const tb = new Float64Array(tapBufferSize(1)); gt.setTapBuffer(tb)
  gt.process([L, R], 128)
  assert.ok(Math.abs(tb[TAP_HEADER]! - batch[127]!) < 1e-9, 'tap: the recording')
  gt.setLiveInput(mic); gt.process([L, R], 128)
  assert.ok(Math.abs(tb[TAP_HEADER]! - 0.5 * mic[127]!) < 1e-9, 'tap: the live input')
  // a callback split in two (a swap, a repeat's wrap, an armed wait): the second part reads on in the live input
  const gs = new RtGraph(plan, 128); gs.setLiveInput(mic)
  gs.process([L, R], 64, undefined, 0); gs.process([L, R], 64, undefined, 64)
  for (let i = 0; i < 128; i++) assert.ok(Math.abs(L[i]! - 0.5 * mic[i]!) < 1e-6, `split callback at ${i}`)
  // a live input shorter than the callback: silence after it, not the last callback's samples
  const gq = new RtGraph(plan, 128); gq.setLiveInput(mic); gq.process([L, R], 128); gq.setLiveInput(mic.subarray(0, 64)); gq.process([L, R], 128)
  for (let i = 64; i < 128; i++) assert.equal(L[i], 0, `short input at ${i}`)
  // behind a delayed edge, an edit swapped in during playback keeps what the room played (no gap for the delay)
  const lg = new LiveGraph(), dplan = { ...plan, edges: plan.edges.map(x => ({ ...x, delay: D })) }
  lg.set(new RtGraph(dplan, 128)); lg.setLiveInput(mic); lg.process([L, R], 128)
  lg.set(new RtGraph(dplan, 128)); const mic2 = Float32Array.from(mic, x => -x); lg.setLiveInput(mic2); lg.process([L, R], 128)
  for (let i = 0; i < 128; i++) assert.ok(Math.abs(L[i]! - 0.5 * (i < D ? mic[128 - D + i]! : mic2[i - D]!)) < 1e-6, `after a swap at ${i}`)
  // time ranges on the take: `gain` halves from 0.016 s, `live` 0 from 0.024 s (its recording there), while playing too
  assert.ok(s.commit(cmd(s, [{ op: 'setRegions', node: 'mic', param: 'gain', regions: [{ from_s: 0.016, to_s: 1, mode: 'set', amount: 0.25 }] },
    { op: 'setRegions', node: 'mic', param: 'live', regions: [{ from_s: 0.024, to_s: 1, mode: 'set', amount: 0 }] }] as Op[])).ok)
  const r2 = await e.render(s.current.content), batch2 = r2.nodes['mic']!.outputs['out'] as Float64Array
  const plan2 = buildRtPlan(s.current.content, s.registry, r2, false)
  assert.deepEqual(plan2.live_inputs![0]!.sched, { on: { at: [0, 192], values: [1, 0] }, gain: { at: [0, 128], values: [0.5, 0.25] } })
  const gr = new RtGraph(plan2, 128); gr.setLiveInput(mic); gr.process([L, R], 128)
  for (let i = 0; i < 128; i++) assert.ok(Math.abs(L[i]! - 0.5 * mic[i]!) < 1e-6, `regions: live at 0.5 at ${i}`)
  gr.setLiveInput(mic); gr.process([L, R], 128)
  for (let i = 0; i < 128; i++) assert.ok(Math.abs(L[i]! - (i < 64 ? 0.25 * mic[i]! : batch2[128 + i]!)) < 1e-6, `regions: live at 0.25, then the recording at ${i}`)
  // the same plan in the Rust graph (when built): written for rust/renat-dsp tests/live_input.rs
  if (process.env.RENAT_LIVE_PLAN) writeFileSync(process.env.RENAT_LIVE_PLAN, JSON.stringify({ ...plan, externals: plan.externals.map(x => ({ ...x, data: Array.from(x.data) })) }))
})
