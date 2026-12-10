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
import type { Op } from '../src/core/types.ts'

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

test('Rust engine: a jump through a stateful primitive outside the fuzz graphs (place, with a room) continues in TypeScript', { skip: !built && 'renat-engine not built (cargo build --release in rust/)' }, async t => {
  const eng = RustEngine.find()!
  t.after(() => eng.close())
  const s = WorkStore.create(tmp(t), 'rp'); t.after(() => s.close())
  const H = (id: string) => s.registry.native(`renat.prim.${id}`).manifest.module.hash
  const node = (id: string, m: string, params: Record<string, unknown>, domain?: 'audio'): Op => ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
  const wire = (id: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
  assert.ok(s.commit(cmd(s, [...['place', 'oscillator', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op), { op: 'setClock', rate_hz: 100, duration_s: 1, audio_hz: 48000 } as Op,
    node('src', 'oscillator', { freq: 330, amp: 0.5 }, 'audio'), node('mv', 'oscillator', { freq: 1.5, amp: 3 }, 'audio'),
    node('p', 'place', { x: 1, y: 2, room_w: 6, room_d: 9, room_h: 3, absorb: 0.4 }, 'audio'), node('spk', 'audio_out', { gain: 1 }),
    wire('a', 'src', 'out', 'p', 'in'), wire('b', 'mv', 'out', 'p', 'x'), wire('c', 'p', 'left', 'spk', 'left'), wire('d', 'p', 'right', 'spk', 'right')])).ok)
  const e = new Engine(s.registry), res = await e.render(s.current.content); e.dispose()
  const plan = buildRtPlan(s.current.content, s.registry, res, true), n = 48000
  const g = new RtGraph(plan, 128), L = new Float32Array(n), R = new Float32Array(n)
  for (let i = 0; i < n; i += 128) g.process([L.subarray(i, i + 128), R.subarray(i, i + 128)], 128)
  const at = 128 * 150
  const { state } = await eng.seekState(plan, at / 48000)
  assert.ok(state.kernels.some((k: any) => k.id === 'p'), 'the Rust jump state carries the place node (its travel line and histories)')
  const ts = new RtGraph(plan, 128)
  assert.ok(ts.importState({ ...state, rings: state.rings.map((x: any) => ({ ...x, buf: Float64Array.from(x.buf) })) }))
  const o = [new Float32Array(128), new Float32Array(128)]
  let d = 0
  for (let i = 0; i < 8; i++) { ts.process(o, 128); for (let j = 0; j < 128; j++) d = Math.max(d, Math.abs(o[0]![j]! - L[at + i * 128 + j]!), Math.abs(o[1]![j]! - R[at + i * 128 + j]!)) }
  assert.ok(d < 1e-6, `continues as the uninterrupted TypeScript graph (${d})`)
})

test('a long piece gets its jump checkpoints in the background: the first far jump starts near its target', { skip: !built && 'renat-engine not built' }, async t => {
  const { Session, WARM_MIN_S } = await import('../src/host/session.ts')
  const s = Session.create(tmp(t), 'warm', 'Warm'); t.after(() => s.close())
  const H = (id: string) => s.store.registry.native(`renat.prim.${id}`).manifest.module.hash
  const h = s.store.current.head
  assert.ok((s.commit({ commandId: 'w1', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'w', ops: [
    ...['oscillator', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op), { op: 'setClock', rate_hz: 100, duration_s: 40, audio_hz: 8000 } as Op,
    { op: 'addNode', node: { id: 'o', module: H('oscillator'), label: 'o', params: { freq: 220, amp: 0.3 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, domain: 'audio' } },
    { op: 'addNode', node: { id: 'spk', module: H('audio_out'), label: 'spk', params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'connect', edge: { id: 'e', from: { node: 'o', port: 'out' }, to: { node: 'spk', port: 'left' } } }] }) as any).ok)
  assert.ok(40 >= WARM_MIN_S)
  const plan = buildRtPlan(s.store.current.content, s.store.registry, await s.renderForRealtime(), true)
  // a short piece gets none
  s.warmSeek({ ...plan, duration_s: 10 }, 'p2')
  // (a plan served after another stops the older one's filling: the long one last)
  s.warmSeek(plan, 'p1')
  for (let i = 0; i < 400 && !s.checkpointsOf('p1').includes(35); i++) await new Promise(r => setTimeout(r, 50))
  assert.deepEqual(s.checkpointsOf('p1'), [5, 10, 15, 20, 25, 30, 35])
  assert.deepEqual(s.checkpointsOf('p2'), [])
  assert.equal((await s.seekState(plan, 37, 'p1'))!.from_s, 35)
})
