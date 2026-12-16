/**
 * Convolution in the audio thread (V2-IMPL-96): exact against direct convolution (128 samples late, as declared),
 * from the first block, whatever the block sizes; the Rust engine renders the same bits as the TypeScript graph.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Convolve } from '../src/core/kernels.ts'
import { RtGraph } from '../src/core/rtgraph.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import { Engine } from '../src/core/engine.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { lowerAct, lowerActReady } from '../src/core/act.ts'
import { cmd, tmp } from './helpers.ts'

test('a response arriving on `ir` convolves the input exactly, 128 samples late, with ragged blocks', () => {
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5)
  const rate = 48000, N = 6000, L = 900
  const x = Float64Array.from({ length: N }, rnd), h = Float64Array.from({ length: N }, (_, i) => (i < L ? rnd() * Math.exp(-i / 200) : 0))
  const k = new Convolve(); k.init({ length_s: L / rate, mix: 1, gain: 1 }, 0, rate)
  const y = new Float64Array(N)
  for (let i = 0, b = 0; i < N; b++) {
    const m = Math.min(N - i, [1, 37, 128, 200, 5][b % 5]!)   // the block sizes a graph may hand it
    const o = new Float64Array(m)
    k.process([x.subarray(i, i + m), h.subarray(i, i + m)], [m, m], [o], m)
    y.set(o, i); i += m
  }
  let worst = 0
  for (let t = 0; t + 128 < N; t++) {
    let want = 0
    for (let j = 0; j < L && j <= t; j++) want += h[j]! * x[t - j]!
    worst = Math.max(worst, Math.abs(y[t + 128]! - want))
  }
  assert.ok(worst < 1e-9, `worst difference ${worst}`)
  assert.ok(y.subarray(0, 128).every(v => v === 0), 'the first 128 samples are the declared latency')
})

test('Rust engine renders a convolution with the same bits as the TypeScript graph', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const eng = RustEngine.find()!
  t.after(() => eng.close())
  const s = WorkStore.create(tmp(t), 'cv')
  const low = await lowerActReady(() => lowerAct(s.current.content, s.registry, `title "cv"
clock rate=100 duration=1 audio=48000
src = noise(kind="white", amp=0.3) @audio
resp = oscillator(freq=300, amp=1) @audio
cv = convolve(length_s=0.03, mix=0.8, gain=0.5)
out = audio_out(gain=0.5)
src.out -> cv.in; resp.out -> cv.ir; cv.out -> out.left`))
  assert.ok(low.ok, JSON.stringify((low as any).errors))
  assert.ok(s.commit(cmd(s, (low as any).ops)).ok)
  const e = new Engine(s.registry), res = await e.render(s.current.content); e.dispose()
  assert.ok(Object.values(res.nodes).every(x => x.status === 'ok'), JSON.stringify(Object.entries(res.nodes).map(([k, v]) => [k, v.status, v.error])))
  const plan = buildRtPlan(s.current.content, s.registry, res, true), n = Math.round(plan.duration_s * plan.audio_hz)
  const g = new RtGraph(plan, 128), L = new Float32Array(n), R = new Float32Array(n)
  for (let i = 0; i < n; i += 128) { const m = Math.min(128, n - i); g.process([L.subarray(i, i + m), R.subarray(i, i + m)], m) }
  const r = await eng.render(plan, n, 128)
  assert.deepEqual([...r.left], [...L], 'left')
  assert.ok(L.some(v => v !== 0), 'it sounds')
  s.close()
})
