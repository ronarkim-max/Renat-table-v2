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
