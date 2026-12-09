/** Speaker protection (OutputGuard): clip, NaN → 0, a runaway feedback loop silences the device until reset; the work is untouched. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { OutputGuard } from '../src/core/outguard.ts'
import { RtGraph } from '../src/core/rtgraph.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

test('guard: clips to ±1, counts; quiet signals pass unchanged', () => {
  const g = new OutputGuard()
  const a = Float32Array.from([0.25, -0.5, 1.5, -2]), b = Float32Array.from([0, 0.75, 1, -1])
  assert.equal(g.process([a, b], 4), false)
  assert.deepEqual([...a], [0.25, -0.5, 1, -1]); assert.deepEqual([...b], [0, 0.75, 1, -1])
  assert.equal(g.clipped, 2); assert.equal(g.peak, 2); assert.equal(g.tripped, false)
  assert.equal(g.takeRecent(), 2, 'level meter: the largest |x| before clipping'); assert.equal(g.takeRecent(), 0, 'reset on read')
})

test('guard: a non-finite sample or a runaway level trips it; silent (all channels) until reset', () => {
  for (const bad of [NaN, Infinity, 5]) {
    const g = new OutputGuard()
    const a = Float32Array.from([0.5, 0.5, 0.5, 0.5]), b = Float32Array.from([0.5, bad, 0.5, 0.5])
    assert.equal(g.process([a, b], 4), true, String(bad))
    assert.deepEqual([...a, ...b], new Array(8).fill(0), 'the whole callback is silenced')
    assert.equal(g.reason, Number.isFinite(bad) ? 'over' : 'non-finite')
    const c = Float32Array.from([0.1, 0.2]); assert.equal(g.process([c], 2), false, 'reported once'); assert.deepEqual([...c], [0, 0])
    g.reset(); const d = Float32Array.from([0.1, 0.2]); g.process([d], 2); assert.ok(Math.abs(d[1]! - 0.2) < 1e-7, 'sound again after reset')
  }
})

test('a feedback loop with gain ≥ 1 trips the guard within milliseconds; gain 0.5 never does', t => {
  for (const [k, expectTrip] of [[1.2, true], [0.5, false]] as const) {
    const s = WorkStore.create(tmp(t), expectTrip ? 'grun' : 'gok', 'Guard')
    t.after(() => s.close())
    const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
    const n = (id: string, m: string, params: Record<string, unknown>, audio = true): Op =>
      ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, ...(audio ? { domain: 'audio' } : {}) } })
    const e = (id: string, a: string, b: string, bp: string, delay?: number): Op => ({ op: 'connect', edge: { id, from: { node: a, port: 'out' }, to: { node: b, port: bp }, ...(delay ? { delay } : {}) } })
    assert.ok(s.commit(cmd(s, [
      ...['oscillator', 'math', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op),
      { op: 'setClock', rate_hz: 100, duration_s: 4, audio_hz: 48000 },
      n('saw', 'oscillator', { freq: 110, shape: 'saw' }), n('sum', 'math', { op: 'add' }), n('gain', 'math', { op: 'mul', b: k }),
      n('spk', 'audio_out', { gain: 1 }, false),
      e('e1', 'saw', 'sum', 'a'), e('e2', 'sum', 'gain', 'a'), e('e3', 'gain', 'sum', 'b', 128), e('e4', 'sum', 'spk', 'left'),
    ])).ok)
    const g = new RtGraph(buildRtPlan(s.current.content, s.registry, null, true), 128), guard = new OutputGuard()
    const blk = [new Float32Array(128), new Float32Array(128)]
    let trippedAt = -1
    for (let i = 0; i < 48000 * 4; i += 128) {
      g.process(blk, 128)
      if (guard.process(blk, 128)) trippedAt = i
      for (const ch of blk) for (const v of ch) assert.ok(Math.abs(v) <= 1, 'nothing over full scale reaches the device')
    }
    if (expectTrip) assert.ok(trippedAt >= 0 && trippedAt < 48000 * 0.2, `tripped at ${trippedAt}`)
    else assert.equal(guard.tripped, false, `peak ${guard.peak}`)
  }
})
