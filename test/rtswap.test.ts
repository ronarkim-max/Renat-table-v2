/**
 * The worklet's plan swap (LiveGraph, src/core/rtswap.ts): now / at a multiple of `every` frames / at
 * the first control sample after a rising edge of a gate in the playing graph. The edge mode follows a
 * tempo signal: "the next bar" moves with the tempo. The swap point and the sound are the same for any
 * callback size (they depend on the work, not on how the audio thread slices time).
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RtGraph } from '../src/core/rtgraph.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { LiveGraph } from '../src/core/rtswap.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

let AR = 16000, CR = 500
function work(t: any) {
  const s = WorkStore.create(tmp(t), 'swap')
  t.after(() => s.close())
  const H = (id: string) => s.registry.native(`renat.prim.${id}`).manifest.module.hash
  const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
    ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
  const edge = (id: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
  // tempo rising from 2 to 4 beats/s over 4 s; bar clock = tempo / 4; a gated saw so the sound has edges too
  assert.ok(s.commit(cmd(s, [
    ...['oscillator', 'map_range', 'math', 'envelope', 'to_audio', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op),
    { op: 'setClock', rate_hz: CR, duration_s: 4, audio_hz: AR },
    node('ramp', 'oscillator', { freq: 0.125, shape: 'saw', amp: 0.5, offset: 0.5 }), node('tempo', 'map_range', { in_min: 0, in_max: 0.5, out_min: 2, out_max: 4 }), edge('r', 'ramp', 'out', 'tempo', 'in'),
    node('barK', 'math', { op: 'mul', b: 0.25 }), edge('bk', 'tempo', 'out', 'barK', 'a'), node('bar', 'oscillator', { freq: 0, shape: 'square', amp: 0.5, offset: 0.5 }), edge('bf', 'barK', 'out', 'bar', 'freq_mod'),
    node('beat', 'oscillator', { freq: 0, shape: 'square', amp: 0.5, offset: 0.5 }), edge('tf', 'tempo', 'out', 'beat', 'freq_mod'),
    node('env', 'envelope', { attack_s: 0.002, decay_s: 0.1, sustain: 0.2, release_s: 0.05 }), edge('g', 'beat', 'out', 'env', 'gate'), node('envA', 'to_audio'), edge('ea', 'env', 'out', 'envA', 'in'),
    node('saw', 'oscillator', { freq: 110, shape: 'saw', bandlimit: true, amp: 0.5 }, 'audio'), node('vca', 'math', { op: 'mul' }, 'audio'), edge('v1', 'saw', 'out', 'vca', 'a'), edge('v2', 'envA', 'out', 'vca', 'b'),
    node('spk', 'audio_out', { gain: 1 }), edge('o', 'vca', 'out', 'spk', 'left'),
  ])).ok)
  const plan = () => buildRtPlan(s.current.content, s.registry, null, true)
  const p0 = plan()
  // the edit: a ×0.5 stage before the speaker
  assert.ok(s.commit(cmd(s, [{ op: 'disconnect', id: 'o' }, node('trim', 'math', { op: 'mul', b: 0.5 }, 'audio'), edge('t1', 'vca', 'out', 'trim', 'a'), edge('t2', 'trim', 'out', 'spk', 'left')])).ok)
  return { p0, p1: plan() }
}

function play(p0: any, p1: any, block: number, armAt: number, how: { every?: number; at?: number; edge?: { node: string; port: string } }) {
  const live = new LiveGraph()
  live.set(new RtGraph(p0, 128))
  const N = AR * 4, L = new Float32Array(N), out = [new Float32Array(128), new Float32Array(128)]
  let swap: any = null, armed: any = null
  for (let i = 0; i < N; i += block) {
    if (!armed && i >= armAt) armed = live.set(new RtGraph(p1, 128), how)
    const m = Math.min(block, N - i)
    const r = live.process(out, m)
    if (r) swap = r
    L.set(out[0]!.subarray(0, m), i)
  }
  return { L, swap, armed }
}

for (const [ar, cr] of [[16000, 500], [44100, 200]] as const) test(`edge swap at ${ar}/${cr}: at the first control sample after the bar edge; the same at any callback size; sound continues`, t => {
  AR = ar; CR = cr
  const { p0, p1 } = work(t)
  const armAt = Math.round(AR * 1.3)
  // where the bars are: the bar clock as the playing graph computes it
  const g = new RtGraph(p0, 128) as any, bar: number[] = [], blk = [new Float32Array(128), new Float32Array(128)]
  const bn = g.n.find((x: any) => x.plan.id === 'bar'), o = bn.k.process.bind(bn.k)
  bn.k.process = (ins: any, inN: any, outs: Float64Array[], n: number) => { o(ins, inN, outs, n); for (let i = 0; i < n; i++) bar.push(outs[0]![i]!) }
  const ref = new Float32Array(AR * 4)
  for (let i = 0; i < AR * 4; i += 128) { const m = Math.min(128, AR * 4 - i); g.process(blk, m); ref.set(blk[0]!.subarray(0, m), i) }
  const armK = Math.ceil((armAt * CR) / AR - 1e-9)
  let kEdge = -1
  for (let k = armK + 1; k < bar.length; k++) if (bar[k]! > 0.5 && bar[k - 1]! <= 0.5) { kEdge = k; break }
  assert.ok(kEdge > armK, 'a bar edge after arming')
  const runs = [128, 100, 37].map(b => play(p0, p1, b, armAt, { edge: { node: 'bar', port: 'out' } }))
  for (const r of runs) {
    assert.equal(r.armed.kind, 'armed')
    assert.ok(r.swap, 'swapped')
    assert.equal(r.swap.at, Math.floor(((kEdge + 1) * AR) / CR + 1e-9), 'the new plan starts where the control sample after the edge is due')
  }
  assert.equal(runs[1]!.swap.at, runs[0]!.swap.at); assert.equal(runs[2]!.swap.at, runs[0]!.swap.at)
  for (const r of runs.slice(1)) assert.ok(r.L.every((x, i) => x === runs[0]!.L[i]), 'bit-identical for any callback size')
  const at = runs[0]!.swap.at, L = runs[0]!.L
  let before = 0, after = 0
  for (let i = 0; i < L.length; i++) { if (i < at) before = Math.max(before, Math.abs(L[i]! - ref[i]!)); else after = Math.max(after, Math.abs(L[i]! - 0.5 * ref[i]!)) }
  assert.equal(before, 0, 'unchanged until the swap')
  assert.ok(after < 1e-7, `from the swap: the same sound × 0.5 (${after})`)
})

test('edge swap follows the tempo: bars get shorter, the swap stays on a bar', t => {
  AR = 16000; CR = 500
  const { p0, p1 } = work(t)
  const early = play(p0, p1, 128, Math.round(AR * 0.2), { edge: { node: 'bar', port: 'out' } }).swap.at / AR
  const late = play(p0, p1, 128, Math.round(AR * 2.4), { edge: { node: 'bar', port: 'out' } }).swap.at / AR
  // bar n starts where ∫ tempo/4 dt = n; tempo = 2 + 0.5 t (t ≤ 4 s), so 0.0625 t² + 0.5 t = n
  const bars = [1, 2, 3].map(n => { const a = 0.0625, b = 0.5; return (-b + Math.sqrt(b * b + 4 * a * n)) / (2 * a) })
  const near = (x: number) => Math.min(...bars.map(b => Math.abs(x - b)))
  assert.ok(near(early) < 2 / CR + 1e-6, `early swap ${early.toFixed(4)} s is on a bar (${bars.map(b => b.toFixed(4))})`)
  assert.ok(near(late) < 2 / CR + 1e-6, `late swap ${late.toFixed(4)} s is on a bar`)
  assert.ok(late > early)
})

test('now / every behave as before; a newer plan replaces a waiting one; an unknown gate is refused', t => {
  AR = 16000; CR = 500
  const { p0, p1 } = work(t)
  const e = play(p0, p1, 128, Math.round(AR * 1.3), { every: AR })
  assert.equal(e.armed.kind, 'scheduled'); assert.equal(e.swap.at, 2 * AR)
  const now = play(p0, p1, 100, Math.round(AR * 1.3), {})
  assert.equal(now.armed.kind, 'now')
  const live = new LiveGraph(); live.set(new RtGraph(p0, 128))
  assert.equal(live.set(new RtGraph(p1, 128), { edge: { node: 'ghost', port: 'out' } }).kind, 'error')
  assert.equal(live.set(new RtGraph(p1, 128), { edge: { node: 'bar', port: 'out' } }).kind, 'armed')
  assert.equal(live.set(new RtGraph(p1, 128), { every: AR }).kind, 'scheduled', 'replaces the armed one')
  assert.equal(live.pending!.edge, false)
})

test('at a position: exact sample at any callback size; a passed position waits for the next pass of a loop', t => {
  AR = 16000; CR = 500
  const { p0, p1 } = work(t)
  const X = Math.round(AR * 2.345)
  const runs = [128, 100, 37].map(b => play(p0, p1, b, Math.round(AR * 1.1), { at: X }))
  for (const r of runs) { assert.equal(r.armed.kind, 'scheduled'); assert.equal(r.swap.at, X) }
  assert.ok(runs[1]!.L.every((x, i) => x === runs[0]!.L[i]) && runs[2]!.L.every((x, i) => x === runs[0]!.L[i]))
  // past it on a looping piece: the next pass (p0 is built with loop = true)
  const live = new LiveGraph(); live.set(new RtGraph(p0, 128))
  const out = [new Float32Array(128), new Float32Array(128)]
  for (let i = 0; i < AR * 3; i += 128) live.process(out, 128)
  const r = live.set(new RtGraph(p1, 128), { at: AR }) as any
  assert.equal(r.kind, 'scheduled')
  assert.equal(r.at, AR, 'reported as the position on the timeline')
  assert.equal(live.pending!.left, AR * 4 - AR * 3 + AR, 'reached one second into the next pass')
})

test('hold: the old sound plays on until a person fires it; then now / at the next edge', t => {
  AR = 16000; CR = 500
  const { p0, p1 } = work(t)
  const ref = play(p0, p1, 128, Infinity, {}).L
  const live = new LiveGraph(); live.set(new RtGraph(p0, 128))
  assert.equal(live.fire().kind, 'error', 'nothing held yet')
  const N = AR * 4, L = new Float32Array(N), out = [new Float32Array(128), new Float32Array(128)]
  let swap: any = null, fireAt = Math.round(AR * 2.5 / 128) * 128
  for (let i = 0; i < N; i += 128) {
    if (i === 128 * 40) assert.equal(live.set(new RtGraph(p1, 128), { hold: true }).kind, 'held')
    if (i === fireAt) assert.equal(live.fire().kind, 'scheduled')
    const r = live.process(out, 128); if (r) swap = r
    L.set(out[0]!, i)
  }
  assert.equal(swap.at, fireAt, 'fired now: swaps at the start of the next callback')
  for (let i = 0; i < fireAt; i++) assert.equal(L[i], ref[i], 'held: unchanged')
  let after = 0; for (let i = fireAt; i < N; i++) after = Math.max(after, Math.abs(L[i]! - 0.5 * ref[i]!))
  assert.ok(after < 1e-7)
  // held, then fired at the next bar edge
  const live2 = new LiveGraph(); live2.set(new RtGraph(p0, 128))
  let sw2: any = null
  for (let i = 0; i < N; i += 128) {
    if (i === 128 * 40) live2.set(new RtGraph(p1, 128), { hold: true })
    if (i === 128 * 100) assert.equal(live2.fire({ edge: { node: 'bar', port: 'out' } }).kind, 'armed')
    const r = live2.process(out, 128); if (r) sw2 = r
  }
  assert.ok(sw2 && sw2.at > 128 * 100, 'swapped at the first bar edge after firing')
})

test('edge armed just before the loop wraps: swaps on the first bar of the next pass, same for any callback size', t => {
  AR = 16000; CR = 500
  const { p0, p1 } = work(t)
  const N = AR * 4
  const go = (block: number) => {
    const live = new LiveGraph(); live.set(new RtGraph(p0, 128))
    const out = [new Float32Array(128), new Float32Array(128)]
    let swap: any = null, armed = false, played = 0
    while (played < N + AR * 2 && !swap) {
      if (!armed && played >= N - AR / 4) { live.set(new RtGraph(p1, 128), { edge: { node: 'bar', port: 'out' } }); armed = true }
      const r = live.process(out, block); if (r) swap = r
      played += block
    }
    return swap
  }
  const a = go(128), b = go(100), c = go(37)
  assert.ok(a, 'swapped')
  assert.ok(a.at < AR, `on the next pass (${a.at} < ${AR}): the bar clock restarts high at 0, so its first edge is bar 1`)
  assert.equal(b.at, a.at); assert.equal(c.at, a.at)
})

// Regression (found by the test above, 2026-12-10): RtGraph did not cut a block at the loop end, so with a
// block size that does not divide the loop length a block ran past the end and the overshoot was lost
// when the timeline reset to 0: every pass came out up to one block short (the worklet uses 128 frames;
// e.g. 4 s at 44.1 kHz is not a multiple of 128).
test('a looping piece wraps exactly at its end for any block size', t => {
  for (const [ar, cr] of [[16000, 500], [44100, 200]] as const) {
    AR = ar; CR = cr
    const { p0 } = work(t)
    for (const block of [128, 100, 37]) {
      const g = new RtGraph(p0, 128), out = [new Float32Array(128), new Float32Array(128)], len = AR * 4
      let played = 0
      while (played + block <= 2 * len) { g.process(out, block); played += block }
      if (played < 2 * len) g.process(out, 2 * len - played)
      assert.equal(g.position, 0, `${ar}/${cr} block ${block}: back at 0 after exactly two passes`)
    }
  }
})
