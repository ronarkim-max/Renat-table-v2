/** Jumping to a position while playing (LiveGraph.seek): from the takeover on, exactly what uninterrupted playback plays there; the old sound continues until then. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RtGraph } from '../src/core/rtgraph.ts'
import { LiveGraph } from '../src/core/rtswap.ts'
import { SeekCache } from '../src/core/seekcache.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

function plan(t: any, loop = false) {
  const s = WorkStore.create(tmp(t), 'seek'); t.after(() => s.close())
  const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
  const n = (id: string, m: string, params: Record<string, unknown>, audio = true): Op =>
    ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 4, protected: [], state: null, at: { x: 0, y: 0 }, ...(audio ? { domain: 'audio' } : {}) } })
  const e = (id: string, a: string, ap: string, b: string, bp: string, delay?: number): Op => ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp }, ...(delay ? { delay } : {}) } })
  // stateful everywhere: a clocked step sequence (events), an envelope, a filter, a 1-sample loop and an echo line
  assert.ok(s.commit(cmd(s, [...['oscillator', 'steps', 'envelope', 'to_audio', 'math', 'filter', 'audio_out', 'noise'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op),
    { op: 'setClock', rate_hz: 200, duration_s: 3, audio_hz: 8000, ...(loop ? { loop: true } : {}) } as Op,
    n('clk', 'oscillator', { freq: 3, shape: 'square', amp: 0.5, offset: 0.5 }, false), n('pitch', 'steps', { values: '110 165 220 330 247' }, false), e('a', 'clk', 'out', 'pitch', 'clock'),
    n('env', 'envelope', { attack_s: 0.005, decay_s: 0.2, sustain: 0.2, release_s: 0.1 }, false), e('b', 'clk', 'out', 'env', 'gate'),
    n('pA', 'to_audio', {}, false), e('c', 'pitch', 'value', 'pA', 'in'), n('eA', 'to_audio', {}, false), e('d', 'env', 'out', 'eA', 'in'),
    n('osc', 'oscillator', { freq: 0, shape: 'saw' }), e('f', 'pA', 'out', 'osc', 'freq_mod'), n('vca', 'math', { op: 'mul' }), e('g', 'osc', 'out', 'vca', 'a'), e('h', 'eA', 'out', 'vca', 'b'),
    n('sum', 'math', { op: 'add' }), n('lp', 'filter', { freq: 1500 }), n('fb', 'math', { op: 'mul', b: 0.5 }),
    e('i', 'vca', 'out', 'sum', 'a'), e('j', 'sum', 'out', 'lp', 'in'), e('k', 'lp', 'out', 'fb', 'a'), e('l', 'fb', 'out', 'sum', 'b', 1),
    n('echo', 'math', { op: 'mul', b: 0.3 }), e('m', 'sum', 'out', 'echo', 'a', 900),
    n('mix', 'math', { op: 'add' }), e('o', 'sum', 'out', 'mix', 'a'), e('p', 'echo', 'out', 'mix', 'b'),
    { op: 'addNode', node: { id: 'spk', module: H('audio_out'), label: 'spk', params: { gain: 1 } as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }, e('q', 'mix', 'out', 'spk', 'left'),
  ])).ok)
  return buildRtPlan(s.current.content, s.registry, null, true)
}
const blocks = (g: { process: (o: Float32Array[], n: number) => unknown }, n: number, size = 128) => {
  const L: number[] = [], o = [new Float32Array(size), new Float32Array(size)]
  for (let i = 0; i < n; i++) { g.process(o, size); L.push(...o[0]!) }
  return L
}

test('seek: the old sound continues until the new position is ready, then exactly the uninterrupted sound from there', t => {
  const p = plan(t)
  const ref = blocks(new RtGraph(p, 128), 160) // 0 .. 20480 samples uninterrupted
  const live = new LiveGraph(); live.set(new RtGraph(p, 128))
  const before = blocks(live, 10) // 0..1280 played
  assert.deepEqual(before, ref.slice(0, 1280))
  const target = 128 * 100 + 37 // not on a block boundary
  live.ffBlocks = 7
  live.seek(new RtGraph(p, 128), target)
  const o = [new Float32Array(128), new Float32Array(128)]
  let callbacks = 0, took: any = null, during: number[] = []
  while (!took) { took = live.process(o, 128); callbacks++; if (!took) during.push(...o[0]!) }
  during.push(...o[0]!) // the callback in which it took over still played the old sound
  assert.ok(took.sought && took.at === target)
  assert.equal(callbacks, Math.ceil(Math.ceil(target / 128) / 7), 'ffBlocks blocks of fast-forward per callback')
  assert.deepEqual(during, ref.slice(1280, 1280 + during.length), 'the old sound went on while seeking')
  const after = blocks(live, 20)
  assert.deepEqual(after, ref.slice(target, target + after.length), 'from the takeover: the uninterrupted sound at the target')
})

test('seek on a looping piece wraps targets past the end to its last sample; a plan arriving while seeking seeks again with it', t => {
  const p = plan(t, true)
  const live = new LiveGraph(); live.set(new RtGraph(p, 128)); blocks(live, 3)
  live.ffBlocks = 1000
  live.seek(new RtGraph(p, 128), 10 ** 9)
  assert.equal(live.seeking!.target, 3 * 8000 - 1)
  live.ffBlocks = 2
  live.seek(new RtGraph(p, 128), 5000)
  blocks(live, 3)
  const r = live.set(new RtGraph(p, 128))
  assert.equal(r.kind, 'scheduled'); assert.equal(live.seeking!.next.position, 0, 'restarted with the new plan')
  live.ffBlocks = 1000; const o = [new Float32Array(128), new Float32Array(128)]
  assert.ok((live.process(o, 128) as any)?.sought)
  assert.deepEqual(blocks(live, 4), blocks((() => { const g = new RtGraph(p, 128); const s = [new Float32Array(128), new Float32Array(128)]; while (g.position < 5000) g.process(s, Math.min(128, 5000 - g.position)); return g })(), 4))
})

test('repeat a section: every pass is exactly playback-from-the-start over [a, b), at any callback size; a new plan ends it', t => {
  const p = plan(t)
  const ref = blocks(new RtGraph(p, 128), 40) // 0..5120
  const a = 1000, b = 3037
  for (const size of [128, 100, 37]) {
    const live = new LiveGraph(); live.set(new RtGraph(p, 128)); blocks(live, 3, size)
    live.ffBlocks = 1000
    assert.equal(live.setLoop(new RtGraph(p, 128), a, b), true)
    const got = blocks(live, Math.ceil((3 * (b - a)) / size), size) // three passes (and a bit)
    const want: number[] = []
    while (want.length < got.length) want.push(...ref.slice(a, b))
    assert.deepEqual(got, want.slice(0, got.length), `callback ${size}`)
    live.set(new RtGraph(p, 128))
    assert.equal(live.loop, null, 'a new plan ends the repeat')
  }
  const live = new LiveGraph()
  assert.equal(live.setLoop(new RtGraph(p, 128), 0, 100), false, 'nothing playing')
  live.set(new RtGraph(p, 128)); assert.equal(live.setLoop(new RtGraph(p, 128), 500, 500), false, 'empty section')
})

test('repeat with a fade: only the last and first F samples of the section are scaled (device output); the rest is exact', t => {
  const p = plan(t)
  const ref = blocks(new RtGraph(p, 128), 40)
  const a = 1000, b = 3037, F = 32
  const live = new LiveGraph(); live.set(new RtGraph(p, 128)); blocks(live, 3)
  live.ffBlocks = 1000; live.loopFade = F
  assert.ok(live.setLoop(new RtGraph(p, 128), a, b))
  const got = blocks(live, Math.ceil((2.2 * (b - a)) / 128))
  const n = b - a
  for (let i = 0; i < got.length; i++) {
    const p0 = a + (i % n), pass = Math.floor(i / n)
    const k = p0 >= b - F ? (b - p0) / F : p0 < a + F && pass > 0 ? (p0 - a + 1) / F : 1
    assert.ok(Math.abs(got[i]! - Math.fround(ref[p0]! * k)) < 1e-6, `sample ${i} (position ${p0}): ${got[i]} vs ${ref[p0]! * k}`)
  }
})

test('seek with a cross-fade: the first F samples blend the old sound out and the new in; then exact', t => {
  const p = plan(t)
  const ref = blocks(new RtGraph(p, 128), 160)
  const F = 100
  const live = new LiveGraph(); live.set(new RtGraph(p, 128)); live.seekFade = F; live.ffBlocks = 1000
  blocks(live, 10) // old at 1280
  const target = 12345
  live.seek(new RtGraph(p, 128), target)
  const o = [new Float32Array(128), new Float32Array(128)]
  assert.ok((live.process(o, 128) as any)?.sought, 'took over within one callback') // this callback: the old sound, 1280..1408
  const got = blocks(live, 4)
  for (let i = 0; i < got.length; i++) {
    const k = i < F ? (i + 1) / F : 1
    const want = i < F ? Math.fround(ref[target + i]!) * k + Math.fround(ref[1408 + i]!) * (1 - k) : ref[target + i]!
    assert.ok(Math.abs(got[i]! - want) < 1e-6, `sample ${i}: ${got[i]} vs ${want}`)
  }
})

test('random sequences of live actions (plans now / at a boundary / at a bar edge / held + fire, jumps, repeats, listening to a node) never throw, never go silent-forever or non-finite, and a plain jump is always exact', t => {
  const p = plan(t), q = plan(t, true) // two plans (the second loops)
  const ref = blocks(new RtGraph(p, 128), 200)
  const cache = new SeekCache(0.25)
  const rng = (seed: number) => { let x = seed; return () => ((x = (x * 1103515245 + 12345) >>> 0) / 2 ** 32) }
  for (let seed = 1; seed <= Number(process.env.LIVE_FUZZ_N ?? 40); seed++) {
    const r = rng(seed), live = new LiveGraph()
    live.seekFade = r() < 0.5 ? 0 : 50; live.loopFade = r() < 0.5 ? 0 : 20
    live.set(new RtGraph(p, 128))
    const o = [new Float32Array(128), new Float32Array(128)]
    let heard = 0
    for (let step = 0; step < 60; step++) {
      const a = r(), size = [128, 37, 64][Math.floor(r() * 3)]!
      try {
        if (a < 0.1) live.set(new RtGraph(r() < 0.5 ? p : q, 128))
        else if (a < 0.18) live.set(new RtGraph(p, 128), { every: 2000 })
        else if (a < 0.24) live.set(new RtGraph(p, 128), { edge: { node: 'clk', port: 'out' } })
        else if (a < 0.3) live.set(new RtGraph(p, 128), { hold: true })
        else if (a < 0.34) live.fire()
        else if (a < 0.42) { live.ffBlocks = 1 + Math.floor(r() * 50); live.seek(new RtGraph(p, 128), Math.floor(r() * 20000)) }
        else if (a < 0.5) { const s0 = Math.floor(r() * 15000); live.setLoop(new RtGraph(p, 128), s0, s0 + 100 + Math.floor(r() * 3000)) }
        else if (a < 0.54) live.clearLoop()
        else if (a < 0.6) live.monitor(r() < 0.5 ? 'osc' : null)
        else if (a < 0.66) {
          // the seek worker's path: a graph run elsewhere (through the checkpoint cache), its state imported, ffBlocks 0
          const tgt = Math.floor(r() * 20000), st = cache.seek(p, tgt / p.audio_hz), g = new RtGraph(p, 128)
          assert.ok(g.importState(structuredClone(st.state)))
          live.ffBlocks = r() < 0.5 ? 0 : 3; live.seek(g, g.position)
        }
      } catch (e) { assert.fail(`seed ${seed} step ${step}: ${(e as Error).message}`) }
      const res = live.process(o.map(c => c.subarray(0, size)), size)
      for (const c of o) for (let i = 0; i < size; i++) { assert.ok(Number.isFinite(c[i]!), `seed ${seed} step ${step}: non-finite`); if (c[i] !== 0) heard++ }
      void res
    }
    assert.ok(heard > 0, `seed ${seed}: never a sound`)
    // whatever came before: a plain jump (no fade, no repeat) is exact from the takeover
    live.seekFade = 0; live.clearLoop(); live.monitor(null)
    live.set(new RtGraph(p, 128), { fresh: true })
    live.ffBlocks = 100000; live.seek(new RtGraph(p, 128), 7777)
    while (!(live.process(o, 128) as any)?.sought) { /* until the takeover */ }
    const got = blocks(live, 3)
    assert.deepEqual(got, ref.slice(7777, 7777 + got.length), `seed ${seed}: the final jump is exact`)
    // and the same jump through the cache (imported state): exact too
    const st = cache.seek(p, 9999 / p.audio_hz), g2 = new RtGraph(p, 128); assert.ok(g2.importState(structuredClone(st.state)))
    live.ffBlocks = 0; live.seek(g2, g2.position)
    while (!(live.process(o, 128) as any)?.sought) { /* until the takeover */ }
    assert.deepEqual(blocks(live, 3), ref.slice(9999, 9999 + 384), `seed ${seed}: the final imported jump is exact`)
  }
})

test('fastForwarding covers a repeat approaching its start, not only a seek (the worklet budgets both)', t => {
  const p = plan(t)
  const live = new LiveGraph(); live.set(new RtGraph(p, 128)); blocks(live, 2)
  assert.equal(live.fastForwarding, false, 'plain playback')
  live.ffBlocks = 1
  assert.ok(live.setLoop(new RtGraph(p, 128), 4000, 5000))
  assert.equal(live.fastForwarding, true, 'start graph not at the section yet')
  assert.equal(live.loopArmed, false)
  let calls = 0
  while (live.fastForwarding && calls < 1000) { blocks(live, 1); calls++ }
  assert.equal(live.loopArmed, true)
  assert.ok(calls >= Math.floor(4000 / 128) - 1, `1 block per callback takes about 31 callbacks, took ${calls}`)
  live.seek(new RtGraph(p, 128), 2000)
  assert.equal(live.fastForwarding, true, 'a seek')
})

test('jump computed elsewhere (exported state): takes over at the next callback, exact; repeat start too; wrong plan refused', t => {
  for (const loop of [false, true]) {
    const p = plan(t, loop)
    const ref = blocks(new RtGraph(p, 128), 200)
    const at = (g: RtGraph, target: number) => { const o = [new Float32Array(100), new Float32Array(100)]; while (g.position < target) g.process(o, Math.min(100, target - g.position)); return structuredClone(g.exportState()) }
    const live = new LiveGraph(); live.set(new RtGraph(p, 128)); blocks(live, 4)
    const target = 15000, next = new RtGraph(p, 128)
    assert.ok(next.importState(at(new RtGraph(p, 128), target)))
    live.ffBlocks = 0 // no fast-forward left to do on the audio thread
    live.seek(next, target)
    const o = [new Float32Array(128), new Float32Array(128)]
    assert.ok((live.process(o, 128) as any)?.sought, 'takes over at the end of the next callback')
    const got = blocks(live, 8)
    for (let i = 0; i < got.length; i++) assert.equal(got[i], ref[target + i], `sample ${i} (loop ${loop})`)
    // repeat whose start state was computed elsewhere: ready at once, every pass = [a, b) of the reference
    const a = 9000, b = 9900, st = new RtGraph(p, 128)
    assert.ok(st.importState(at(new RtGraph(p, 128), a)))
    assert.ok(live.setLoop(st, a, b))
    const lp = blocks(live, 30), p0 = target + 128 * 8
    assert.equal(live.loopArmed, true, 'armed in the first callback, nothing run silently')
    const exp: number[] = p0 >= a && p0 < b ? ref.slice(p0, b) : []
    while (exp.length < lp.length) exp.push(...ref.slice(a, b))
    for (let i = 0; i < lp.length; i++) assert.equal(lp[i], exp[i], `repeat sample ${i}`)
  }
  const p = plan(t), other = plan(t, true)
  const s = new RtGraph(p, 128).exportState()
  s.kernels[0]!.id = 'nope'
  assert.equal(new RtGraph(other, 128).importState(s), false, 'a state from another plan is refused')
})

test('seek cache: answers through checkpoints are exact; back and forth reuses them; a new plan starts over; a budget stops keeping', t => {
  for (const loop of [false, true]) {
    const p = plan(t, loop) // 3 s at 8 kHz
    const ref = blocks(new RtGraph(p, 128), 200)
    const cache = new SeekCache(0.5) // a checkpoint every 4000 samples
    const cont = (st: any, n = 512) => { const g = new RtGraph(p, 128); assert.ok(g.importState(structuredClone(st))); const o = [new Float32Array(n), new Float32Array(n)]; g.process(o, n); return Array.from(o[0]!) }
    const check = (at_s: number, why: string) => {
      const r = cache.seek(p, at_s), got = cont(r.state)
      for (let i = 0; i < got.length; i++) assert.equal(got[i], Math.fround(ref[r.target + i]!), `${why}: sample ${i} after ${r.target} (loop ${loop})`)
      return r
    }
    check(1.3, 'first jump (runs from the start)')
    assert.equal(cache.checkpoints, 2, 'checkpoints at 0.5 s and 1 s on the way')
    while (cache.ahead(50)) { /* fill the rest of the piece */ }
    assert.equal(cache.checkpoints, 5, '0.5 … 2.5 s')
    const back = check(0.7, 'back')
    assert.equal(back.from, 4000, 'from the 0.5 s checkpoint, not the start')
    const fwd = check(2.9, 'near the end')
    assert.equal(fwd.from, 20000, 'from the 2.5 s checkpoint')
    check(0, 'the very start')
    if (loop) assert.equal(check(5, 'past the end of a repeating piece').target, 24000 - 1)
  }
  const a = plan(t), b = structuredClone(a), cache = new SeekCache(0.5)
  b.nodes[0]!.params = { ...b.nodes[0]!.params, freq: 4 } // an edit
  cache.seek(a, 2); assert.equal(cache.checkpoints, 4)
  cache.seek(b, 0.2); assert.equal(cache.checkpoints, 0, 'another plan: the old checkpoints are dropped')
  const small = new SeekCache(0.5, 1); small.seek(a, 2); assert.equal(small.checkpoints, 0, 'over budget: none kept, answers still come')
})
