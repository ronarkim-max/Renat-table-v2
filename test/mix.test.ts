/** Mixer (`mix`): weighted sum of up to eight inputs; missing inputs are silent; gains change live; realtime = batch. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Mix } from '../src/core/kernels.ts'
import { Engine } from '../src/core/engine.ts'
import { RtGraph } from '../src/core/rtgraph.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

test('kernel: per-input gains times master; unconnected inputs contribute nothing', () => {
  const k = new Mix()
  const p: any = { gain: 0.5 }; for (let i = 1; i <= 8; i++) p[`g${i}`] = 1
  p.g2 = -2; p.g8 = 3
  k.init(p)
  const ins: (Float64Array | null)[] = Array(8).fill(null)
  ins[0] = Float64Array.of(1, 2); ins[1] = Float64Array.of(1, 1); ins[7] = Float64Array.of(0, 1)
  const out = Float64Array.of(99, 99)
  k.process(ins, ins.map(x => x?.length ?? 0), [out], 2)
  assert.deepEqual([...out], [0.5 * (1 - 2 + 0), 0.5 * (2 - 2 + 3)])
  k.set('g8', 0); k.process(ins, [2, 2, 0, 0, 0, 0, 0, 2], [out], 2)
  assert.deepEqual([...out], [-0.5, 0])
})

test('three voices into one mixer: batch matches the weighted sum, realtime = batch', async t => {
  const s = WorkStore.create(tmp(t), 'mix')
  t.after(() => s.close())
  const H = (id: string) => s.registry.native(`renat.prim.${id}`).manifest.module.hash
  const node = (id: string, m: string, params: Record<string, unknown> = {}): Op =>
    ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, domain: 'audio' } })
  const edge = (id: string, a: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id, from: { node: a, port: 'out' }, to: { node: b, port: bp } } })
  assert.ok(s.commit(cmd(s, [
    ...['oscillator', 'noise', 'mix', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op),
    { op: 'setClock', rate_hz: 100, duration_s: 1, audio_hz: 8000 },
    node('a', 'oscillator', { freq: 220 }), node('b', 'oscillator', { freq: 330, shape: 'saw' }), node('n', 'noise', { kind: 'white', amp: 0.2 }),
    node('m', 'mix', { g1: 0.5, g3: 0.25, g5: -1, gain: 0.8 }), edge('e1', 'a', 'm', 'in1'), edge('e2', 'b', 'm', 'in3'), edge('e3', 'n', 'm', 'in5'),
    { op: 'addNode', node: { id: 'spk', module: H('audio_out'), label: 'spk', params: { gain: 1 } as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    edge('o', 'm', 'spk', 'left'),
  ])).ok)
  const eng = new Engine(s.registry)
  t.after(() => eng.dispose())
  const r = await eng.render(s.current.content)
  const A = r.nodes['a']!.outputs['out'] as Float64Array, B = r.nodes['b']!.outputs['out'] as Float64Array, N = r.nodes['n']!.outputs['out'] as Float64Array
  const M = r.nodes['m']!.outputs['out'] as Float64Array
  for (let i = 0; i < M.length; i += 17) assert.ok(Math.abs(M[i]! - 0.8 * (0.5 * A[i]! + 0.25 * B[i]! - N[i]!)) < 1e-12)
  const g = new RtGraph(buildRtPlan(s.current.content, s.registry, null, true), 128), blk = [new Float32Array(128), new Float32Array(128)]
  let d = 0
  for (let i = 0; i < 8000; i += 128) { g.process(blk, 128); for (let j = 0; j < 128 && i + j < 8000; j++) d = Math.max(d, Math.abs(blk[0]![j]! - M[i + j]!)) }
  assert.ok(d < 1e-6, `realtime vs batch ${d}`)
})
