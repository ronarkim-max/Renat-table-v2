/**
 * Random events (`chance`): average rate independent of the sample rate, minimum gap, gate length,
 * values from a list, clocked probability, block-size independence; realtime = batch and a reload
 * mid-playback continues the same random sequence.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Chance } from '../src/core/kernels.ts'
import { Engine } from '../src/core/engine.ts'
import { RtGraph } from '../src/core/rtgraph.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

const P = { rate_hz: 2, probability: 1, min_gap_s: 0, length_s: 0.05, lo: 0, hi: 1, values: '' }
function run(params: any, rate: number, seconds: number, block = 0, clock?: Float64Array, seed = 7) {
  const k = new Chance(); k.init({ ...P, ...params }, seed, rate)
  const n = Math.round(rate * seconds), gate = new Float64Array(n), value = new Float64Array(n)
  const b = block || n
  for (let i = 0; i < n; i += b) {
    const m = Math.min(b, n - i)
    k.process([clock ? clock.subarray(i, i + m) : null], [clock ? m : 0], [gate.subarray(i, i + m), value.subarray(i, i + m)], m)
  }
  const fires: number[] = []
  for (let i = 0; i < n; i++) if (gate[i]! > 0 && (i === 0 || gate[i - 1] === 0)) fires.push(i)
  return { gate, value, fires }
}

test('unclocked: mean rate holds at any sample rate; gate length; values only from the list', () => {
  for (const rate of [100, 200, 1000]) {
    const { fires } = run({ rate_hz: 2, length_s: 0.02 }, rate, 600)
    assert.ok(Math.abs(fires.length - 1200) < 120, `${rate} Hz: ${fires.length} fires, expected ~1200`)
  }
  const { gate, value, fires } = run({ rate_hz: 1, length_s: 0.05, values: '440 523.25 659.25' }, 200, 300)
  assert.ok(fires.length > 200)
  const ends = fires.map(f => { let e = f; while (e < gate.length && gate[e]! > 0) e++; return e - f })
  assert.ok(ends.filter(l => l === 10).length > fires.length * 0.9, 'gate stays on 0.05 s = 10 samples (longer only when a fire extends it)')
  const seen = new Set(fires.map(f => value[f]))
  assert.deepEqual([...seen].sort(), [440, 523.25, 659.25])
  assert.equal(value[0], 440, 'before the first fire the value is the first entry')
})

test('minimum gap: no two fires closer than min_gap_s; uniform range otherwise', () => {
  const free = run({ rate_hz: 20, length_s: 0 }, 200, 120).fires
  const gaps = (f: number[]) => f.slice(1).map((t, i) => t - f[i]!)
  assert.ok(Math.min(...gaps(free)) < 10, 'without a gap, close fires happen (the test can fail)')
  const { fires, value } = run({ rate_hz: 20, length_s: 0, min_gap_s: 0.25, lo: -3, hi: 5 }, 200, 120)
  assert.ok(Math.min(...gaps(fires)) >= 50, `min gap ${Math.min(...gaps(fires))} samples`)
  const v = fires.map(f => value[f]!)
  assert.ok(Math.min(...v) >= -3 && Math.max(...v) < 5 && Math.max(...v) - Math.min(...v) > 6)
})

test('clocked: every edge at probability 1, about half at 0.5, none at 0', () => {
  const clk = new Float64Array(200 * 100)
  for (let i = 0; i < clk.length; i++) clk[i] = (i % 50) < 25 ? 1 : 0 // 4 Hz, 400 edges
  assert.equal(run({ probability: 1, length_s: 0.01 }, 200, 100, 0, clk).fires.length, 400)
  const half = run({ probability: 0.5, length_s: 0.01 }, 200, 100, 0, clk).fires.length
  assert.ok(half > 160 && half < 240, `${half}`)
  assert.equal(run({ probability: 0, length_s: 0.01 }, 200, 100, 0, clk).fires.length, 0)
  const f = run({ probability: 1, length_s: 0.01 }, 200, 100, 0, clk).fires
  assert.ok(f.every(i => i % 50 === 0), 'fires land on the clock edges')
})

test('same seed → same events at any block size; another seed → different', () => {
  const a = run({ rate_hz: 3, values: '1 2 3 4' }, 200, 60), b = run({ rate_hz: 3, values: '1 2 3 4' }, 200, 60, 128), c = run({ rate_hz: 3, values: '1 2 3 4' }, 200, 60, 7)
  assert.deepEqual([...b.gate], [...a.gate]); assert.deepEqual([...c.value], [...a.value])
  assert.notDeepEqual(run({ rate_hz: 3 }, 200, 60, 0, undefined, 8).fires, run({ rate_hz: 3 }, 200, 60).fires)
})

test('in a work: realtime = batch, and a reload mid-playback continues the same events', async t => {
  const s = WorkStore.create(tmp(t), 'chance')
  t.after(() => s.close())
  const H = (id: string) => s.registry.native(`renat.prim.${id}`).manifest.module.hash
  const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
    ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 5, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
  const edge = (id: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
  assert.ok(s.commit(cmd(s, [
    ...['chance', 'envelope', 'oscillator', 'to_audio', 'math', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op),
    { op: 'setClock', rate_hz: 200, duration_s: 4, audio_hz: 8000 },
    node('ch', 'chance', { rate_hz: 3, min_gap_s: 0.1, length_s: 0.03, values: '220 330 440' }),
    node('env', 'envelope', { attack_s: 0.002, decay_s: 0.2, sustain: 0, release_s: 0.05 }), edge('g', 'ch', 'gate', 'env', 'gate'),
    node('fA', 'to_audio'), edge('f', 'ch', 'value', 'fA', 'in'), node('eA', 'to_audio'), edge('e', 'env', 'out', 'eA', 'in'),
    node('osc', 'oscillator', { freq: 0 }, 'audio'), edge('m', 'fA', 'out', 'osc', 'freq_mod'),
    node('vca', 'math', { op: 'mul' }, 'audio'), edge('v1', 'osc', 'out', 'vca', 'a'), edge('v2', 'eA', 'out', 'vca', 'b'),
    node('spk', 'audio_out', { gain: 1 }), edge('o', 'vca', 'out', 'spk', 'left'),
  ])).ok)
  const eng = new Engine(s.registry)
  t.after(() => eng.dispose())
  const r = await eng.render(s.current.content)
  const ref = r.nodes['vca']!.outputs['out'] as Float64Array
  assert.ok((r.nodes['ch']!.outputs['gate'] as Float64Array).some(x => x > 0), 'something fires in 4 s')
  const plan = () => buildRtPlan(s.current.content, s.registry, null, true)
  const play = (swapAt?: number) => {
    let g = new RtGraph(plan(), 128)
    const L = new Float32Array(32000), blk = [new Float32Array(128), new Float32Array(128)]
    for (let i = 0; i < 32000; i += 128) { if (i === swapAt) { const n = new RtGraph(plan(), 128); n.adopt(g); g = n } g.process(blk, 128); L.set(blk[0]!, i) }
    return L
  }
  const rt = play()
  let d = 0
  for (let i = 0; i < 32000; i++) d = Math.max(d, Math.abs(rt[i]! - ref[i]!))
  assert.ok(d < 1e-6, `realtime vs batch ${d}`)
  const cont = play(128 * 100)
  let dc = 0
  for (let i = 0; i < 32000; i++) dc = Math.max(dc, Math.abs(cont[i]! - rt[i]!))
  assert.equal(dc, 0)
})
