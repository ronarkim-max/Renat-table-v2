/**
 * The Rust engine process from the host: same speaker output as the TypeScript realtime graph, a jump
 * state computed in Rust that the TypeScript graph (the browser's worklet) imports and continues exactly,
 * bad requests answered with an error (the engine keeps running), and the session falling back to the
 * TypeScript path when the engine is gone. Skipped when the Rust engine is not built (npm run check builds it).
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RtGraph } from '../src/core/rtgraph.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import { Engine } from '../src/core/engine.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { fuzzOps } from './fuzz-graphs.ts'
import { cmd, tmp } from './helpers.ts'

const built = RustEngine.locate() !== null

test('Rust engine: render = TypeScript realtime graph; Rust jump state continues exactly in TypeScript; errors are answers', { skip: !built && 'renat-engine not built (cargo build --release in rust/)' }, async t => {
  const eng = RustEngine.find()!
  t.after(() => eng.close())
  assert.equal((await eng.request({ cmd: 'version' })).engine, 'renat-dsp')
  let compared = 0
  for (let seed = 1; compared < 6 && seed < 30; seed++) {
    const s = WorkStore.create(tmp(t), `re${seed}`)
    const { ops } = fuzzOps(seed, s)
    if (!s.commit(cmd(s, ops)).ok) { s.close(); continue }
    const e = new Engine(s.registry), res = await e.render(s.current.content); e.dispose()
    if (Object.values(res.nodes).some(x => x.status !== 'ok') || (res.nodes['mx']!.outputs['out'] as Float64Array).some(v => Math.abs(v) > 1e3)) { s.close(); continue }
    const plan = buildRtPlan(s.current.content, s.registry, res, true), n = Math.round(plan.duration_s * plan.audio_hz)
    const g = new RtGraph(plan, 128), L = new Float32Array(n), R = new Float32Array(n)
    for (let i = 0; i < n; i += 128) { const m = Math.min(128, n - i); g.process([L.subarray(i, i + m), R.subarray(i, i + m)], m) }
    const r = await eng.render(plan, n, 128)
    assert.deepEqual([...r.left], [...L], `seed ${seed}: left`); assert.deepEqual([...r.right], [...R], `seed ${seed}: right`)
    // a jump computed in Rust, continued by the TypeScript graph
    const at = Math.floor(n / 3)
    const { state } = await eng.seekState(plan, at / plan.audio_hz)
    const stateJson = JSON.stringify(state)
    const ts = new RtGraph(plan, 128)
    assert.ok(ts.importState({ ...state, rings: state.rings.map((x: any) => ({ ...x, buf: Float64Array.from(x.buf) })) }), `seed ${seed}: TypeScript takes the Rust state`)
    const o = [new Float32Array(128), new Float32Array(128)], got: number[] = []
    for (let i = 0; i < 4; i++) { ts.process(o, 128); got.push(...o[0]!) }
    assert.equal(JSON.stringify(state), stateJson, `seed ${seed}: the TypeScript graph does not change the state it took`)
    assert.deepEqual(got, [...L.subarray(at, at + 512)], `seed ${seed}: continues exactly`)
    // checkpoints: the states passed on the way; a jump from one of them = the jump from the start
    const every = (plan.duration_s / 7)
    const withMarks = await eng.seekState(plan, at / plan.audio_hz, undefined, every)
    assert.equal(JSON.stringify(withMarks.state), stateJson, `seed ${seed}: marks do not change the result`)
    if (withMarks.checkpoints.length) {
      const c = withMarks.checkpoints[withMarks.checkpoints.length - 1]!
      assert.ok(c.at_s < at / plan.audio_hz)
      const fromMark = await eng.seekState(plan, at / plan.audio_hz, c.state)
      assert.equal(JSON.stringify(fromMark.state), stateJson, `seed ${seed}: from a checkpoint = from the start`)
    }
    s.close(); compared++
  }
  assert.ok(compared >= 4, `compared ${compared} graphs`)
  await assert.rejects(eng.request({ cmd: 'render', plan: { nodes: 'nope' } }), /plan/)
  await assert.rejects(eng.request({ cmd: 'fly' }), /unknown cmd/)
  assert.equal((await eng.request({ cmd: 'version' })).ok, true, 'still running after bad requests')
})

test('session: WAV through Rust when built; a dead engine → the TypeScript path, and it says why', { skip: !built && 'renat-engine not built' }, async t => {
  const { Session } = await import('../src/host/session.ts')
  const s = Session.create(tmp(t), 'wv', 'W')
  t.after(() => s.close())
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const h = s.store.current.head
  assert.ok(s.commit({ commandId: 'a', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'x', ops: [...['oscillator', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as any), { op: 'setClock', rate_hz: 100, duration_s: 1, audio_hz: 8000 },
    { op: 'addNode', node: { id: 'o', module: H('oscillator'), label: 'o', params: { freq: 220, amp: 0.3 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, domain: 'audio' } },
    { op: 'addNode', node: { id: 'spk', module: H('audio_out'), label: 'spk', params: { gain: 1 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'connect', edge: { id: 'e', from: { node: 'o', port: 'out' }, to: { node: 'spk', port: 'left' } } }] }).ok)
  const a = await s.exportWav()
  assert.ok(a.ok); assert.equal(s.lastAudioEngine.engine, 'rust')
  ;(s as any).rust.close() // the engine dies
  await new Promise(r => setTimeout(r, 100))
  const b = await s.exportWav()
  assert.ok(b.ok, 'still exports'); assert.equal(s.lastAudioEngine.engine, 'ts'); assert.match(s.lastAudioEngine.reason ?? '', /exited|EPIPE|engine/)
  assert.deepEqual([...(b as any).bytes], [...(a as any).bytes], 'one oscillator into one speaker: the same file either way')
})
