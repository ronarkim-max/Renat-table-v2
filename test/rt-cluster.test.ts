/**
 * Feedback loops closed by a delay shorter than the block run as clusters: only the loop's nodes take
 * sub-blocks of that delay, the rest of the graph keeps whole blocks. Realtime must still equal the batch
 * render sample for sample (loops of 1, 7 and 55 samples, nested in a graph with control nodes, a plain
 * delayed connection, a loop fed from outside and read from outside, at several callback sizes), a reload
 * mid-playback must continue bit-exactly, loops that cannot be clustered (control rate) still work by
 * shrinking the whole graph, and the unrelated part of the graph no longer pays for a short loop.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Engine } from '../src/core/engine.ts'
import { RtGraph } from '../src/core/rtgraph.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

type S = ReturnType<typeof WorkStore.create>
function build(s: S, loops: number[], opts: { controlLoop?: number; plainDelay?: number; filler?: number; lateProducer?: number } = {}) {
  const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
  const n = (id: string, m: string, params: Record<string, unknown>, audio = true): Op =>
    ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 3, protected: [], state: null, at: { x: 0, y: 0 }, ...(audio ? { domain: 'audio' } : {}) } })
  let k = 0
  const e = (a: string, ap: string, b: string, bp: string, delay?: number): Op => ({ op: 'connect', edge: { id: `c${k++}`, from: { node: a, port: ap }, to: { node: b, port: bp }, ...(delay ? { delay } : {}) } })
  const ops: Op[] = ['oscillator', 'noise', 'math', 'filter', 'envelope', 'to_audio', 'audio_out', 'mix', 'delay'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op)
  ops.push({ op: 'setClock', rate_hz: 441, duration_s: 0.5, audio_hz: 44100 })
  // an exciter driven from the control side (envelope at control rate → to_audio)
  ops.push(n('gate', 'oscillator', { freq: 6, shape: 'square', amp: 0.5, offset: 0.5 }, false), n('env', 'envelope', { attack_s: 0, decay_s: 0.01, sustain: 0, release_s: 0.002 }, false), e('gate', 'out', 'env', 'gate'),
    n('envA', 'to_audio', {}, false), e('env', 'out', 'envA', 'in'), n('nz', 'noise', { kind: 'white' }), n('exc', 'math', { op: 'mul' }), e('nz', 'out', 'exc', 'a'), e('envA', 'out', 'exc', 'b'))
  ops.push(n('out', 'mix', { gain: 0.3 }))
  // a consumer added before its producer (a loop node), connected with a short delay: not a loop, so the producer must run first
  if (opts.lateProducer) ops.push(n('pe', 'math', { op: 'mul', b: 0.7 }), e('pe', 'out', 'out', 'in6'))
  loops.forEach((d, i) => {
    const p = `L${i}`
    // sum → low-pass → ×0.6 → back to sum through d samples; a second zero-delay node hangs off the loop and feeds back in too
    ops.push(n(`${p}s`, 'math', { op: 'add' }), n(`${p}f`, 'filter', { freq: 3000 + 500 * i, q: 0.6 }), n(`${p}g`, 'math', { op: 'mul', b: 0.6 }), n(`${p}h`, 'math', { op: 'mul', b: 0.3 }), n(`${p}t`, 'math', { op: 'add' }),
      e('exc', 'out', `${p}s`, 'a'), e(`${p}s`, 'out', `${p}f`, 'in'), e(`${p}f`, 'out', `${p}g`, 'a'), e(`${p}g`, 'out', `${p}t`, 'a'), e(`${p}t`, 'out', `${p}s`, 'b', d),
      e(`${p}f`, 'out', `${p}h`, 'a'), e(`${p}h`, 'out', `${p}t`, 'b', d + 3), // a second, longer path in the same loop
      e(`${p}s`, 'out', 'out', `in${i + 1}`))
  })
  if (opts.lateProducer) ops.push(e('L0s', 'out', 'pe', 'a', opts.lateProducer))
  if (opts.plainDelay) ops.push(n('pd', 'math', { op: 'mul', b: 0.5 }), e('exc', 'out', 'pd', 'a', opts.plainDelay), e('pd', 'out', 'out', 'in7'))
  if (opts.controlLoop) ops.push(n('ca', 'math', { op: 'add' }, false), n('cb', 'math', { op: 'mul', b: 0.9 }, false), e('gate', 'out', 'ca', 'a'), e('ca', 'out', 'cb', 'a'), e('cb', 'out', 'ca', 'b', opts.controlLoop),
    n('caA', 'to_audio', {}, false), e('cb', 'out', 'caA', 'in'), e('caA', 'out', 'out', 'in8'))
  for (let i = 0; i < (opts.filler ?? 0); i++) ops.push(n(`F${i}`, 'oscillator', { freq: 100 + i, shape: 'saw' }), n(`G${i}`, 'filter', { freq: 800 }), e(`F${i}`, 'out', `G${i}`, 'in'))
  ops.push({ op: 'addNode', node: { id: 'spk', module: H('audio_out'), label: 'spk', params: { gain: 1 } as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }, e('out', 'out', 'spk', 'left'))
  const r = s.commit(cmd(s, ops)); assert.ok(r.ok, JSON.stringify(r))
}

async function compare(t: any, s: S, block: number, label: string) {
  const eng = new Engine(s.registry); t.after(() => eng.dispose())
  const r = await eng.render(s.current.content)
  const bad = Object.entries(r.nodes).filter(([, x]) => x.status !== 'ok').map(([id, x]) => `${id}: ${x.error}`)
  assert.deepEqual(bad, [], label)
  const want = r.nodes['out']!.outputs['out'] as Float64Array
  const g = new RtGraph(buildRtPlan(s.current.content, s.registry, r, true), 128)
  const L = new Float32Array(block), R = new Float32Array(block)
  let worst = 0, at = -1
  for (let i = 0; i + block <= want.length; i += block) {
    g.process([L, R], block)
    for (let j = 0; j < block; j++) { const d = Math.abs(L[j]! - Math.fround(want[i + j]!)); if (d > worst) { worst = d; at = i + j } }
  }
  assert.ok(worst < 1e-6, `${label} block ${block}: worst ${worst} at ${at}`)
  return g
}

test('short loops as clusters: realtime = batch (1, 7, 55 samples, with a plain delayed connection), several callback sizes', async t => {
  for (const block of [128, 100, 37]) {
    const s = WorkStore.create(tmp(t), `cl${block}`); t.after(() => s.close())
    build(s, [1, 7, 55], { plainDelay: 300 })
    const g = await compare(t, s, block, 'clusters')
    assert.deepEqual(g.schedule().sub, 128, 'the rest of the graph keeps whole blocks')
    assert.deepEqual(g.schedule().clusters.map(c => [c.d, c.nodes.length]), [[1, 5], [7, 5], [55, 5]])
  }
})

test('a control-rate loop: its delay counts in control samples (1 at 441 Hz = 100 audio samples), not audio samples; still matches', async t => {
  for (const [cd, sub] of [[1, 100], [2, 128]] as const) for (const block of [128, 37]) {
    const s = WorkStore.create(tmp(t), `clc${cd}${block}`); t.after(() => s.close())
    build(s, [1, 7], { controlLoop: cd })
    const g = await compare(t, s, block, `control loop ${cd}`)
    assert.equal(g.schedule().sub, sub); assert.deepEqual(g.schedule().clusters.map(c => c.d), [1, 7])
  }
})

test('short delayed connections that are not loops no longer shrink anything (producer runs first), and still match', async t => {
  for (const block of [128, 37]) {
    const s = WorkStore.create(tmp(t), `clp${block}`); t.after(() => s.close())
    build(s, [1, 40], { plainDelay: 20, lateProducer: 5 })
    const g = await compare(t, s, block, 'plain 20 + late producer 5')
    assert.equal(g.schedule().sub, 128); assert.deepEqual(g.schedule().clusters.map(c => c.d), [1, 40])
  }
})

test('reloading mid-playback continues bit-exactly through a 1-sample loop', async t => {
  const s = WorkStore.create(tmp(t), 'cla'); t.after(() => s.close())
  build(s, [1, 9])
  const eng = new Engine(s.registry); t.after(() => eng.dispose())
  const r = await eng.render(s.current.content)
  const plan = buildRtPlan(s.current.content, s.registry, r, true)
  const a = new RtGraph(plan, 128), ref = new RtGraph(plan, 128)
  const x = [new Float32Array(128), new Float32Array(128)], y = [new Float32Array(128), new Float32Array(128)]
  for (let i = 0; i < 40; i++) { a.process(x, 128); ref.process(y, 128) }
  const b = new RtGraph(plan, 128); const carried = b.adopt(a)
  assert.ok(carried.rings >= 4, JSON.stringify(carried))
  for (let i = 0; i < 40; i++) { b.process(x, 128); ref.process(y, 128); assert.deepEqual([...x[0]!], [...y[0]!], `block ${i}`) }
})

test('a 1-sample loop no longer makes the rest of the graph run in 1-sample blocks', async t => {
  const time = async (loops: number[]) => {
    const s = WorkStore.create(tmp(t), `clt${loops.length}`); t.after(() => s.close())
    build(s, loops, { filler: 40 })
    const eng = new Engine(s.registry); t.after(() => eng.dispose())
    const g = new RtGraph(buildRtPlan(s.current.content, s.registry, await eng.render(s.current.content), true), 128)
    const b = [new Float32Array(128), new Float32Array(128)]
    for (let i = 0; i < 100; i++) g.process(b, 128)
    const t0 = performance.now(); for (let i = 0; i < 1000; i++) g.process(b, 128)
    return performance.now() - t0
  }
  const none = await time([]), one = await time([1])
  // 40 oscillator→filter pairs plus the exciter, with and without one 5-node 1-sample loop: the loop's own
  // cost is ~5 nodes × 128 calls per block; before clusters the whole graph took 128 calls per block (> 20×)
  assert.ok(one < none * 6, `without loop ${none.toFixed(1)} ms, with a 1-sample loop ${one.toFixed(1)} ms`)
})

test('a structural edit during playback (unrelated nodes added) continues a 1-sample loop identically', async t => {
  const s = WorkStore.create(tmp(t), 'cle'); t.after(() => s.close())
  build(s, [1, 9])
  const eng = new Engine(s.registry); t.after(() => eng.dispose())
  const p0 = buildRtPlan(s.current.content, s.registry, await eng.render(s.current.content), true)
  const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
  assert.ok(s.commit(cmd(s, [{ op: 'addNode', node: { id: 'zz', module: H('oscillator'), label: 'zz', params: { freq: 3 } as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }])).ok)
  const p1 = buildRtPlan(s.current.content, s.registry, await eng.render(s.current.content), true)
  const ref = new RtGraph(p0, 128), a = new RtGraph(p0, 128)
  const x = [new Float32Array(128), new Float32Array(128)], y = [new Float32Array(128), new Float32Array(128)]
  for (let i = 0; i < 30; i++) { a.process(x, 128); ref.process(y, 128) }
  const b = new RtGraph(p1, 128); const carried = b.adopt(a)
  assert.ok(carried.rings >= 4 && carried.nodes >= 4, JSON.stringify(carried))
  for (let i = 0; i < 30; i++) { b.process(x, 128); ref.process(y, 128); assert.deepEqual([...x[0]!], [...y[0]!], `block ${i}`) }
})
