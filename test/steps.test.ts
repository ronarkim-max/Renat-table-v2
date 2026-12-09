/**
 * Step sequencer (`steps`): advances on rising clock edges, rests keep the value with the gate off,
 * reset returns to the first step; batch and realtime agree; a reload mid-playback continues the
 * sequence (its step index is carried by adopt).
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Steps } from '../src/core/kernels.ts'
import { Engine } from '../src/core/engine.ts'
import { RtGraph } from '../src/core/rtgraph.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

test('kernel: rising edges advance, rests hold the value with the gate off, reset goes back', () => {
  const k = new Steps()
  k.init({ values: '10 - 30' })
  const clk = Float64Array.from([0, 1, 1, 0, 1, 0, 1, 0, 1, 0, 0, 1])
  const rst = Float64Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0])
  const v = new Float64Array(12), g = new Float64Array(12)
  k.process([clk, rst], [12, 12], [v, g], 12)
  assert.deepEqual([...v], [10, 10, 10, 10, 10, 10, 30, 30, 10, 10, 10, 10])
  assert.deepEqual([...g], [0, 1, 1, 0, 0, 0, 1, 0, 1, 0, 0, 1])
  // a list that starts with a rest takes its value from the first real step; empty list → 0
  k.init({ values: '- 5' }); const v2 = new Float64Array(1), g2 = new Float64Array(1)
  k.process([Float64Array.of(1), null], [1, 0], [v2, g2], 1); assert.equal(v2[0], 5); assert.equal(g2[0], 0)
  k.init({ values: '' }); k.process([Float64Array.of(1), null], [1, 0], [v2, g2], 1); assert.equal(v2[0], 0)
  // a shorter line adopted on step 4 of 5 (state copied as adopt does) wraps instead of reading past the end
  const a = new Steps(); a.init({ values: '1 2 3 4 5' })
  a.process([Float64Array.from([1, 0, 1, 0, 1, 0, 1, 0, 1, 0])], [10], [new Float64Array(10), new Float64Array(10)], 10)
  assert.equal(a.idx, 4)
  const b = new Steps(); b.init({ values: '7 8' }); b.restore(a.snapshot())
  const v3 = new Float64Array(2), g3 = new Float64Array(2)
  b.process([Float64Array.from([0, 1])], [2], [v3, g3], 2)
  assert.deepEqual([...v3], [7, 8], 'idx 4 wraps to 0 in a 2-step list, then advances')
})

function setup(t: any) {
  const s = WorkStore.create(tmp(t), 'steps')
  t.after(() => s.close())
  const H = (id: string) => s.registry.native(`renat.prim.${id}`).manifest.module.hash
  const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
    ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
  const edge = (id: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
  assert.ok(s.commit(cmd(s, [
    ...['oscillator', 'steps', 'math', 'to_audio', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op),
    { op: 'setClock', rate_hz: 100, duration_s: 2, audio_hz: 8000 },
    node('clk', 'oscillator', { freq: 4, shape: 'square', amp: 0.5, offset: 0.5 }),
    node('seq', 'steps', { values: '110 - 165 220' }), edge('c', 'clk', 'out', 'seq', 'clock'),
    node('va', 'to_audio'), edge('a', 'seq', 'value', 'va', 'in'),
    node('ga', 'to_audio'), edge('b', 'seq', 'gate', 'ga', 'in'),
    node('mix', 'math', { op: 'mul', b: 0.001 }, 'audio'), edge('m1', 'va', 'out', 'mix', 'a'),
    node('vca', 'math', { op: 'mul' }, 'audio'), edge('m2', 'mix', 'out', 'vca', 'a'), edge('m3', 'ga', 'out', 'vca', 'b'),
    node('out', 'audio_out', { gain: 1 }), edge('o', 'vca', 'out', 'out', 'left'),
  ])).ok)
  return s
}

test('batch: the sequence follows the clock; the work validates', async t => {
  const s = setup(t)
  const eng = new Engine(s.registry)
  t.after(() => eng.dispose())
  const r = await eng.render(s.current.content)
  const v = r.nodes['seq']!.outputs['value'] as Float64Array, g = r.nodes['seq']!.outputs['gate'] as Float64Array
  const seen: number[] = []
  for (let i = 0; i < v.length; i++) if (g[i]! > 0 && (i === 0 || g[i - 1]! === 0)) seen.push(v[i]!)
  // 4 Hz for 2 s: 8 gated pulses, minus the rest every 4th step → 6 gated notes
  assert.deepEqual(seen, [110, 165, 220, 110, 165, 220])
})

test('realtime equals batch, and a reload mid-playback keeps the step position', async t => {
  const s = setup(t)
  const eng = new Engine(s.registry)
  t.after(() => eng.dispose())
  const r = await eng.render(s.current.content)
  const batchOut = r.nodes['vca']!.outputs['out'] as Float64Array
  const plan = () => buildRtPlan(s.current.content, s.registry, null, true)
  const total = 16000, blk = [new Float32Array(128), new Float32Array(128)]
  const run = (swapAt?: number) => {
    let g = new RtGraph(plan(), 128)
    const L = new Float32Array(total)
    for (let i = 0; i < total; i += 128) {
      if (swapAt === i) { const n = new RtGraph(plan(), 128); n.adopt(g); g = n }
      g.process(blk, Math.min(128, total - i)); L.set(blk[0]!.subarray(0, Math.min(128, total - i)), i)
    }
    return L
  }
  const rt = run()
  let d = 0
  for (let i = 0; i < total; i++) d = Math.max(d, Math.abs(rt[i]! - batchOut[i]!))
  assert.ok(d < 1e-6, `realtime vs batch max diff ${d}`)
  const cont = run(128 * 70)
  let dc = 0
  for (let i = 0; i < total; i++) dc = Math.max(dc, Math.abs(cont[i]! - rt[i]!))
  assert.equal(dc, 0, 'adopt carries idx/prev')
})
