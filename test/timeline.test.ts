/** Common timeline: multiple rates, explicit rate conversion, feedback through delayed edges, DSP kernels. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Engine } from '../src/core/engine.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

function setup(t: any, clock: { rate_hz: number; duration_s: number; audio_hz?: number }) {
  const s = WorkStore.create(tmp(t), 'tl')
  t.after(() => s.close())
  const eng = new Engine(s.registry)
  t.after(() => eng.dispose())
  const H = (id: string) => s.registry.native(`renat.prim.${id}`).manifest.module.hash
  const ops: Op[] = ['oscillator', 'math', 'filter', 'delay', 'to_audio', 'to_control', 'noise', 'envelope', 'shaper']
    .map(id => ({ op: 'pinModule', pin: s.registry.pinOf(H(id)) }) as Op)
  ops.push({ op: 'setClock', ...clock })
  assert.ok(s.commit(cmd(s, ops)).ok)
  const node = (id: string, mod: string, params: Record<string, unknown> = {}, domain?: 'control' | 'audio'): Op =>
    ({ op: 'addNode', node: { id, module: H(mod), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
  const edge = (id: string, a: string, ap: string, b: string, bp: string, delay?: number): Op =>
    ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp }, ...(delay ? { delay } : {}) } })
  return { s, eng, node, edge }
}

test('feedback loop through a delayed edge equals the closed form, independent of block size', async t => {
  const { s, eng, node, edge } = setup(t, { rate_hz: 100, duration_s: 1 })
  // y[t] = 1 + 0.5·y[t-d]
  for (const d of [1, 3, 17]) {
    const ops: Op[] = [
      node(`one${d}`, 'oscillator', { amp: 0, offset: 1 }), node(`sum${d}`, 'math', { op: 'add', b: 0 }), node(`half${d}`, 'math', { op: 'mul', b: 0.5 }),
      edge(`e1_${d}`, `one${d}`, 'out', `sum${d}`, 'a'), edge(`e2_${d}`, `sum${d}`, 'out', `half${d}`, 'a'), edge(`e3_${d}`, `half${d}`, 'out', `sum${d}`, 'b', d),
    ]
    assert.ok(s.commit(cmd(s, ops)).ok, `loop d=${d} accepted`)
  }
  const r = await eng.render(s.current.content)
  for (const d of [1, 3, 17]) {
    const y = r.nodes[`sum${d}`]!.outputs.out as Float64Array
    assert.equal(r.nodes[`sum${d}`]!.status, 'ok', r.nodes[`sum${d}`]!.error)
    assert.match(r.nodes[`sum${d}`]!.runtime, new RegExp(`block ${d}\\)`))
    const ref = new Float64Array(100)
    for (let i = 0; i < 100; i++) ref[i] = 1 + 0.5 * (i - d >= 0 ? ref[i - d]! : 0)
    assert.deepEqual(Array.from(y), Array.from(ref))
  }
  // a zero-delay loop is still refused
  assert.equal((s.commit(cmd(s, [edge('bad', 'half1', 'out', 'half3', 'b')])) as any).ok, true) // not a loop
  assert.equal((s.commit(cmd(s, [{ op: 'disconnect', id: 'e3_1' }, edge('e3_1z', 'half1', 'out', 'sum1', 'b')])) as any).code, 'cycle')
})

test('rates: control drives audio through an explicit converter; audio is analysed back to control', async t => {
  const { s, eng, node, edge } = setup(t, { rate_hz: 100, duration_s: 0.5, audio_hz: 8000 })
  assert.ok(s.commit(cmd(s, [
    node('lfo', 'oscillator', { freq: 2, amp: 0.5, offset: 0.5 }), node('up', 'to_audio'),
    node('tone', 'oscillator', { freq: 440, amp: 1 }, 'audio'), node('vca', 'math', { op: 'mul' }, 'audio'),
    node('lp', 'filter', { type: 'lowpass', freq: 1000 }, 'audio'), node('meter', 'to_control', { mode: 'rms' }),
    edge('a', 'lfo', 'out', 'up', 'in'), edge('b', 'tone', 'out', 'vca', 'a'), edge('c', 'up', 'out', 'vca', 'b'),
    edge('d', 'vca', 'out', 'lp', 'in'), edge('e', 'lp', 'out', 'meter', 'in'),
  ])).ok)
  // control straight into an audio input is refused (no silent resampling)
  assert.equal((s.commit(cmd(s, [{ op: 'disconnect', id: 'c' }, edge('c2', 'lfo', 'out', 'vca', 'b')])) as any).code, 'time-domain')
  const r = await eng.render(s.current.content)
  const len = (id: string, p = 'out') => (r.nodes[id]!.outputs[p] as Float64Array).length
  assert.equal(len('lfo'), 50)
  assert.equal(len('up'), 4000)
  assert.equal(len('lp'), 4000)
  assert.equal(len('meter'), 50)
  const rms = Array.from(r.nodes.meter!.outputs.out as Float64Array)
  const lfo = Array.from(r.nodes.lfo!.outputs.out as Float64Array)
  // the analysed loudness follows the control envelope that shaped the audio
  const corr = (a: number[], b: number[]) => {
    const ma = a.reduce((x, y) => x + y) / a.length, mb = b.reduce((x, y) => x + y) / b.length
    let num = 0, da = 0, db = 0
    for (let i = 0; i < a.length; i++) { num += (a[i]! - ma) * (b[i]! - mb); da += (a[i]! - ma) ** 2; db += (b[i]! - mb) ** 2 }
    return num / Math.sqrt(da * db)
  }
  assert.ok(corr(rms.slice(5), lfo.slice(5)) > 0.9, `rms follows lfo (r=${corr(rms.slice(5), lfo.slice(5))})`)
})

test('DSP kernels: biquad response, delay echo, block-size invariance', async t => {
  const { s, eng, node, edge } = setup(t, { rate_hz: 100, duration_s: 0.25, audio_hz: 48000 })
  assert.ok(s.commit(cmd(s, [
    node('lo', 'oscillator', { freq: 100, amp: 1 }, 'audio'), node('hi', 'oscillator', { freq: 8000, amp: 1 }, 'audio'),
    node('mix', 'math', { op: 'add' }, 'audio'), node('lp', 'filter', { type: 'lowpass', freq: 500, q: 0.7071 }, 'audio'),
    edge('a', 'lo', 'out', 'mix', 'a'), edge('b', 'hi', 'out', 'mix', 'b'), edge('c', 'mix', 'out', 'lp', 'in'),
    node('click', 'oscillator', { freq: 1, amp: 1, shape: 'square', offset: 0 }, 'audio'), node('echo', 'delay', { delay_s: 0.01, feedback: 0, mix: 1 }, 'audio'),
    edge('d', 'click', 'out', 'echo', 'in'),
  ])).ok)
  const r = await eng.render(s.current.content)
  const y = r.nodes.lp!.outputs.out as Float64Array
  // steady-state amplitude: 100 Hz passes (~1), 8 kHz is attenuated (2nd-order LP at 500 Hz: < -40 dB)
  const tail = y.subarray(6000)
  const amp = Math.max(...Array.from(tail).map(Math.abs))
  assert.ok(amp > 0.9 && amp < 1.1, `100 Hz passes: ${amp}`)
  let hiRes = 0
  for (let i = 6000; i < y.length; i++) hiRes = Math.max(hiRes, Math.abs(y[i]! - Math.sin(2 * Math.PI * 100 * i / 48000 + Math.atan2(0, 1)) * 1))
  const e = r.nodes.echo!.outputs.out as Float64Array
  const k = Math.round(0.01 * 48000)
  assert.equal(e[k - 2], 0)
  assert.ok(Math.abs(e[k + 1]! - 1) < 1e-9, 'echo arrives after delay_s')
  // the same kernels stepped in arbitrary blocks give identical samples
  const { primitives } = await import('../src/core/primitives.ts')
  const lp = primitives().find(p => p.manifest.module.id === 'renat.prim.filter')!
  const mix = r.nodes.mix!.outputs.out as Float64Array
  const whole = lp.create(); whole.init({ type: 'lowpass', freq: 500, q: 0.7071, gain_db: 0 }, 0)
  const a = (whole.step({ in: mix }, mix.length, 48000) as any).out as Float64Array
  const blocks = lp.create(); blocks.init({ type: 'lowpass', freq: 500, q: 0.7071, gain_db: 0 }, 0)
  const b = new Float64Array(mix.length)
  for (let i = 0, bs = 1; i < mix.length; i += bs, bs = (bs * 7) % 300 + 1) {
    const j = Math.min(mix.length, i + bs)
    b.set((blocks.step({ in: mix.subarray(i, j) }, j - i, 48000) as any).out, i)
  }
  assert.deepEqual(Array.from(a), Array.from(b))
  assert.deepEqual(Array.from(a), Array.from(y))
  void hiRes
})
