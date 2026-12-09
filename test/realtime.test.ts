/**
 * Realtime path equivalence: the RtGraph that runs in the AudioWorklet, driven here in 128-frame callbacks,
 * produces the same audio as the batch engine for a graph with several rates, a feedback loop and a
 * python (non-realtime) node fed in as a pre-rendered buffer.
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine } from '../src/core/engine.ts'
import { RtGraph } from '../src/core/rtgraph.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, FIXTURES, tmp } from './helpers.ts'

test('realtime graph (128-frame callbacks) == batch render; allocation-free steady state is fast', async t => {
  const s = WorkStore.create(tmp(t), 'rt')
  t.after(() => s.close())
  const eng = new Engine(s.registry)
  t.after(() => eng.dispose())
  const spring = s.registry.admit(join(FIXTURES, 'damped_spring')).manifest.module.hash
  const H = (id: string) => s.registry.native(`renat.prim.${id}`).manifest.module.hash
  const mods = ['oscillator', 'math', 'filter', 'delay', 'to_audio', 'to_control', 'envelope', 'shaper', 'audio_out', 'noise']
  const node = (id: string, h: string, params: Record<string, unknown> = {}, domain?: 'audio' | 'control'): Op =>
    ({ op: 'addNode', node: { id, module: h, label: id, params: params as any, seed: 3, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
  const edge = (id: string, a: string, ap: string, b: string, bp: string, delay?: number): Op =>
    ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp }, ...(delay ? { delay } : {}) } })
  assert.ok(s.commit(cmd(s, [
    ...mods.map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op), { op: 'pinModule', pin: s.registry.pinOf(spring) },
    { op: 'setClock', rate_hz: 100, duration_s: 2, audio_hz: 16000 },
    // control: a gate pattern and a physical spring (python worker) that bends the filter
    node('gate', H('oscillator'), { freq: 2, shape: 'square', amp: 0.5, offset: 0.5 }), node('force', H('oscillator'), { freq: 0.5, amp: 20 }),
    node('spring', spring, { stiffness: 30 }), node('env', H('envelope'), { attack_s: 0.005, decay_s: 0.1, sustain: 0.3, release_s: 0.2 }),
    edge('g1', 'gate', 'out', 'env', 'gate'), edge('f1', 'force', 'out', 'spring', 'force'),
    node('envA', H('to_audio')), node('bendA', H('to_audio')), edge('a1', 'env', 'out', 'envA', 'in'), edge('a2', 'spring', 'position', 'bendA', 'in'),
    // audio: saw → filter (cutoff bent by the spring) → VCA → feedback echo → shaper → out
    node('saw', H('oscillator'), { freq: 110, shape: 'saw', bandlimit: true, amp: 0.4 }, 'audio'), node('noise', H('noise'), { kind: 'white', amp: 0.05 }, 'audio'),
    node('mixin', H('math'), { op: 'add' }, 'audio'), edge('m1', 'saw', 'out', 'mixin', 'a'), edge('m2', 'noise', 'out', 'mixin', 'b'),
    node('lp', H('filter'), { freq: 800, q: 4 }, 'audio'), edge('l1', 'mixin', 'out', 'lp', 'in'), edge('l2', 'bendA', 'out', 'lp', 'cutoff_mod'),
    node('vca', H('math'), { op: 'mul' }, 'audio'), edge('v1', 'lp', 'out', 'vca', 'a'), edge('v2', 'envA', 'out', 'vca', 'b'),
    node('fb', H('math'), { op: 'add' }, 'audio'), node('fbg', H('math'), { op: 'mul', b: 0.45 }, 'audio'),
    edge('k1', 'vca', 'out', 'fb', 'a'), edge('k2', 'fb', 'out', 'fbg', 'a'), edge('k3', 'fbg', 'out', 'fb', 'b', 2400),
    node('sh', H('shaper'), { mode: 'soft', drive: 2 }, 'audio'), edge('s1', 'fb', 'out', 'sh', 'in'),
    node('out', H('audio_out'), { gain: 0.8 }), edge('o1', 'sh', 'out', 'out', 'left'),
    node('meter', H('to_control'), { mode: 'rms' }), edge('r1', 'sh', 'out', 'meter', 'in'),
  ])).ok)
  const batch = await eng.render(s.current.content)
  for (const [id, r] of Object.entries(batch.nodes)) assert.ok(r.status === 'ok', `${id}: ${r.error}`)
  const plan = buildRtPlan(s.current.content, s.registry, batch, false)
  assert.ok(plan.externals.some(x => x.node === 'spring'), 'python node enters as a pre-rendered buffer')
  const g = new RtGraph(plan, 128)
  const N = 32000
  const L = new Float32Array(N), R = new Float32Array(N), blk = [new Float32Array(128), new Float32Array(128)]
  const t0 = performance.now()
  for (let i = 0; i < N; i += 128) {
    const m = Math.min(128, N - i)
    g.process(blk, m)
    L.set(blk[0]!.subarray(0, m), i); R.set(blk[1]!.subarray(0, m), i)
  }
  const ms = performance.now() - t0
  const ref = batch.nodes.out!.outputs.out_left as Float64Array
  let maxErr = 0
  for (let i = 0; i < N; i++) maxErr = Math.max(maxErr, Math.abs(L[i]! - ref[i]!))
  assert.ok(maxErr < 1e-6, `realtime vs batch max error ${maxErr}`)
  assert.ok(Math.max(...Array.from(L).map(Math.abs)) > 0.05, 'audible signal')
  // 2 s of audio for a 17-node graph: report the realtime load (callback cost vs its deadline)
  const load = ms / 2000
  t.diagnostic(`rt: ${ms.toFixed(1)} ms for 2.0 s @16 kHz (load ${(load * 100).toFixed(2)} %), max |rt-batch| ${maxErr.toExponential(2)}`)
  assert.ok(load < 0.5)
})

// Regression (found by the chance primitive, 2026-12-09): RtGraph gave ToAudio no control rate, so it
// assumed 100 Hz. At any other clock rate a control signal reached the audio side at the wrong time
// (at 200 Hz, half speed). The earlier tests all ran at 100 Hz.
test('control → audio conversion follows the clock rate in realtime (not only at 100 Hz)', async t => {
  for (const rate_hz of [50, 200, 441]) {
    const s = WorkStore.create(tmp(t), `cr${rate_hz}`)
    const H = (id: string) => s.registry.native(`renat.prim.${id}`).manifest.module.hash
    const pin = (m: string): Op => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) })
    const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
      ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
    assert.ok(s.commit(cmd(s, [pin('steps'), pin('oscillator'), pin('to_audio'), pin('audio_out'),
      { op: 'setClock', rate_hz, duration_s: 2, audio_hz: 8000 },
      // a signal that starts away from 0 and jumps: the cases a sine starting at 0 does not exercise
      node('clk', 'oscillator', { freq: 3, shape: 'square', amp: 0.5, offset: 0.5 }), node('seq', 'steps', { values: '220 -1 5' }),
      { op: 'connect', edge: { id: 'c', from: { node: 'clk', port: 'out' }, to: { node: 'seq', port: 'clock' } } },
      node('a', 'to_audio'), { op: 'connect', edge: { id: 'a', from: { node: 'seq', port: 'value' }, to: { node: 'a', port: 'in' } } },
      node('spk', 'audio_out', { gain: 1 }), { op: 'connect', edge: { id: 'o', from: { node: 'a', port: 'out' }, to: { node: 'spk', port: 'left' } } },
    ])).ok)
    const eng = new Engine(s.registry)
    const ref = (await eng.render(s.current.content)).nodes['a']!.outputs['out'] as Float64Array
    eng.dispose()
    const g = new RtGraph(buildRtPlan(s.current.content, s.registry, null, true), 128), blk = [new Float32Array(128), new Float32Array(128)]
    let d = 0
    for (let i = 0; i < 16000; i += 128) { g.process(blk, 128); for (let j = 0; j < 128; j++) d = Math.max(d, Math.abs(blk[0]![j]! - ref[i + j]!)) }
    s.close()
    assert.ok(d < 1e-3, `${rate_hz} Hz: realtime vs batch ${d}`)
  }
})

// The realtime plan needs batch output only for what the audio thread cannot run (python, geometry) and
// their upstream. Rendering just that gives the same plan as a full render, and skips the audio chain.
test('realtime plan from a partial render (non-realtime nodes + upstream) equals the plan from a full render', async t => {
  const s = WorkStore.create(tmp(t), 'partial')
  t.after(() => s.close())
  const spring = s.registry.admit(join(FIXTURES, 'damped_spring')).manifest.module.hash
  const H = (id: string) => s.registry.native(`renat.prim.${id}`).manifest.module.hash
  const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
    ({ op: 'addNode', node: { id, module: m, label: id, params: params as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
  const edge = (id: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
  assert.ok(s.commit(cmd(s, [
    ...[H('oscillator'), H('to_audio'), H('filter'), H('math'), H('audio_out'), spring].map(h => ({ op: 'pinModule', pin: s.registry.pinOf(h) }) as Op),
    { op: 'setClock', rate_hz: 100, duration_s: 20, audio_hz: 48000 },
    node('push', H('oscillator'), { freq: 0.5, shape: 'square', amp: 4 }), node('spr', spring), edge('p', 'push', 'out', 'spr', 'force'),
    node('bend', H('to_audio')), edge('b', 'spr', 'position', 'bend', 'in'),
    node('saw', H('oscillator'), { freq: 55, shape: 'saw', bandlimit: true }, 'audio'), node('lp', H('filter'), { freq: 400, q: 4 }, 'audio'), edge('l', 'saw', 'out', 'lp', 'in'), edge('cm', 'bend', 'out', 'lp', 'cutoff_mod'),
    node('g', H('math'), { op: 'mul', b: 0.3 }, 'audio'), edge('gg', 'lp', 'out', 'g', 'a'), node('spk', H('audio_out')), edge('o', 'g', 'out', 'spk', 'left'),
  ])).ok)
  const { realtimeBatchNodes } = await import('../src/core/rtplan.ts')
  const need = realtimeBatchNodes(s.current.content, s.registry)
  assert.deepEqual([...need].sort(), ['push', 'spr'], 'the python node and what feeds it; not the audio chain')
  const e1 = new Engine(s.registry), e2 = new Engine(s.registry)
  t.after(() => { e1.dispose(); e2.dispose() })
  const full = await e1.render(s.current.content)
  const part = await e2.render(s.current.content, { only: need })
  assert.deepEqual(Object.keys(part.nodes).sort(), ['push', 'spr'])
  const a = buildRtPlan(s.current.content, s.registry, full, true), b = buildRtPlan(s.current.content, s.registry, part, true)
  assert.equal(a.externals.length, 1)
  assert.deepEqual(b.externals.map(x => [x.node, x.port, Array.from(x.data)]), a.externals.map(x => [x.node, x.port, Array.from(x.data)]))
  assert.deepEqual({ ...b, externals: [] }, { ...a, externals: [] })
  // an edit downstream of the python node needs no batch work for the plan: everything is cached
  assert.ok(s.commit(cmd(s, [{ op: 'setParam', node: 'lp', param: 'q', value: 2 }])).ok)
  const again = await e2.render(s.current.content, { only: realtimeBatchNodes(s.current.content, s.registry) })
  assert.deepEqual(Object.values(again.nodes).map(n => n.status), ['cached', 'cached'])
})

// What the sound waits for (the realtime plan's partial render) must not queue behind full renders:
// Engine.render({ urgent }) goes ahead of queued ones and runs at the next node boundary of a running one
// (which then continues; renders yield to the event loop between nodes).
test('engine: an urgent render overtakes queued renders and a running one at its next node boundary', async t => {
  const s = WorkStore.create(tmp(t), 'urgent')
  t.after(() => s.close())
  const H = (id: string) => s.registry.native(`renat.prim.${id}`).manifest.module.hash
  assert.ok(s.commit(cmd(s, [{ op: 'pinModule', pin: s.registry.pinOf(H('oscillator')) }, { op: 'setClock', rate_hz: 100, duration_s: 60, audio_hz: 48000 },
    { op: 'addNode', node: { id: 'o', module: H('oscillator'), label: 'o', params: { freq: 220 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, domain: 'audio' } }])).ok)
  const eng = new Engine(s.registry)
  t.after(() => eng.dispose())
  const order: string[] = []
  const c = s.current.content
  const variant = (f: number) => ({ ...c, nodes: { o: { ...c.nodes['o']!, params: { freq: f } } } })
  const a = eng.render(variant(221)).then(() => order.push('A running'))
  const b = eng.render(variant(222)).then(() => order.push('B queued'))
  const u = eng.render(variant(223), { urgent: true }).then(() => order.push('U urgent'))
  await Promise.all([a, b, u])
  assert.deepEqual(order, ['U urgent', 'A running', 'B queued'])
})

// A plan's signature ignores only live parameter values: the workspace then sends those as param messages
// instead of rebuilding the graph on the audio thread.
test('plan signature: live values do not change it; rebuild params, time ranges and structure do', async t => {
  const { planSignature } = await import('../src/host/plansig.ts')
  const s = WorkStore.create(tmp(t), 'sig')
  t.after(() => s.close())
  const H = (id: string) => s.registry.native(`renat.prim.${id}`).manifest.module.hash
  const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
    ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
  assert.ok(s.commit(cmd(s, [...['oscillator', 'steps', 'filter', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op), { op: 'setClock', rate_hz: 100, duration_s: 2, audio_hz: 8000 },
    node('o', 'oscillator', { freq: 110 }, 'audio'), node('f', 'filter', { freq: 500 }, 'audio'), node('seq', 'steps', { values: '1 2' }), node('spk', 'audio_out'),
    { op: 'connect', edge: { id: 'a', from: { node: 'o', port: 'out' }, to: { node: 'f', port: 'in' } } }, { op: 'connect', edge: { id: 'b', from: { node: 'f', port: 'out' }, to: { node: 'spk', port: 'left' } } }])).ok)
  const sig = () => planSignature(buildRtPlan(s.current.content, s.registry, null, true))
  const set = (node: string, param: string, value: unknown) => assert.ok(s.commit(cmd(s, [{ op: 'setParam', node, param, value: value as any }])).ok)
  const s0 = sig()
  set('f', 'freq', 900); set('o', 'freq', 220)
  assert.equal(sig(), s0, 'live values only: same signature (sent as param messages)')
  assert.equal(buildRtPlan(s.current.content, s.registry, null, true).nodes.find(n => n.id === 'f')!.params['freq'], 900, 'the plan still carries the new value')
  set('seq', 'values', '1 2 3')
  const s1 = sig(); assert.notEqual(s1, s0, 'a rebuild-class parameter needs a new plan')
  assert.ok(s.commit(cmd(s, [{ op: 'setRegions', node: 'f', param: 'freq', regions: [{ from_s: 0.5, to_s: 1, mode: 'set', amount: 300 }] }])).ok)
  const s2 = sig(); assert.notEqual(s2, s1, 'a time range changes the plan')
  set('f', 'freq', 950)
  assert.notEqual(sig(), s2, 'a parameter with time ranges is not live: its value is in the signature')
  assert.ok(s.commit(cmd(s, [{ op: 'disconnect', id: 'a' }])).ok)
  assert.notEqual(sig(), s2, 'structure changes it')
})
