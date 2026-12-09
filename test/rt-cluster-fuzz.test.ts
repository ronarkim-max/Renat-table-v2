/**
 * Random graphs with feedback (seeded): realtime = batch for the new loop scheduling (clusters, producers
 * run ahead of short delayed readers, the whole-graph fallback for control loops). Each graph: a few
 * sources, a chain of audio math/filter nodes with forward connections (zero delay) and backward ones
 * (delays 1..200, sometimes across loops), a control-rate loop now and then, all summed into the speaker.
 * Callbacks of 128 and 37 samples; then a jump to a random position and a repeated random section must
 * equal uninterrupted playback. A failure prints the seed.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Engine } from '../src/core/engine.ts'
import { RtGraph } from '../src/core/rtgraph.ts'
import { LiveGraph } from '../src/core/rtswap.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

function rng(seed: number) { let x = seed >>> 0 || 1; return () => ((x ^= x << 13, x ^= x >>> 17, x ^= x << 5) >>> 0) / 2 ** 32 }

test('random feedback graphs: realtime = batch (30 seeds, callbacks 128 and 37); seek and repeat exact', async t => {
  const failures: string[] = []
  const shapes: Record<string, number> = {}
  const only = Number(process.env.FUZZ_SEED ?? 0)
  for (let seed = 1; seed <= Number(process.env.FUZZ_N ?? 30); seed++) {
    if (only && seed !== only) continue
    const r = rng(seed * 7919)
    const s = WorkStore.create(tmp(t), `fz${seed}`)
    const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
    const ops: Op[] = ['oscillator', 'noise', 'math', 'filter', 'mix', 'audio_out', 'to_audio', 'delay', 'slew'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op)
    ops.push({ op: 'setClock', rate_hz: [100, 441, 1000][Math.floor(r() * 3)]!, duration_s: 0.25, audio_hz: 8000 })
    const node = (id: string, m: string, params: Record<string, unknown>, audio = true): Op =>
      ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed, protected: [], state: null, at: { x: 0, y: 0 }, ...(audio ? { domain: 'audio' } : {}) } })
    let ek = 0
    const taken = new Set<string>()
    const edge = (a: string, b: string, bp: string, delay?: number): Op | null => {
      if (taken.has(`${b}.${bp}`)) return null
      taken.add(`${b}.${bp}`)
      return { op: 'connect', edge: { id: `e${ek++}`, from: { node: a, port: 'out' }, to: { node: b, port: bp }, ...(delay ? { delay } : {}) } }
    }
    const push = (o: Op | null) => { if (o) ops.push(o) }
    ops.push(node('src0', 'oscillator', { freq: 50 + r() * 400, shape: ['sine', 'saw', 'square'][Math.floor(r() * 3)] }), node('src1', 'noise', { kind: 'white', amp: 0.5 }))
    const N = 4 + Math.floor(r() * 7), ids: string[] = [], ports: Record<string, [string, string | null]> = {}
    for (let i = 0; i < N; i++) {
      const id = `n${i}`; ids.push(id)
      const kind = r()
      // [first input, second input or null]; the second is where feedback usually lands
      if (kind < 0.3) { ops.push(node(id, 'math', { op: 'add' })); ports[id] = ['a', 'b'] }
      else if (kind < 0.5) { ops.push(node(id, 'math', { op: 'mul', b: 0.2 + r() * 0.3 })); ports[id] = ['a', 'b'] }
      else if (kind < 0.65) { ops.push(node(id, 'filter', { freq: 200 + r() * 3000, q: 0.5 + r() })); ports[id] = ['in', null] }
      else if (kind < 0.75) { ops.push(node(id, 'oscillator', { freq: 100 + r() * 300, amp: 0.3, shape: ['sine', 'saw', 'triangle'][Math.floor(r() * 3)] })); ports[id] = [r() < 0.5 ? 'phase_mod' : 'freq_mod', null] } // self-modulating oscillators
      else if (kind < 0.85) { ops.push(node(id, 'delay', { delay_s: 0.001 + r() * 0.01, max_delay_s: 0.05, feedback: r() * 0.5, mix: 0.5 })); ports[id] = ['in', null] }
      else { ops.push(node(id, 'slew', { time_s: 0.001 + r() * 0.02, fall_s: r() < 0.5 ? 0 : 0.0005 + r() * 0.005 })); ports[id] = ['in', null] }
    }
    for (let i = 0; i < N; i++) {
      const [p0, p1] = ports[ids[i]!]!
      // first input: a source or an earlier node (zero delay) — or, for a self-modulating oscillator, any node back through a delay
      const from = i === 0 || r() < 0.3 ? (r() < 0.5 ? 'src0' : 'src1') : ids[Math.floor(r() * i)]!
      if (p0 === 'phase_mod' || p0 === 'freq_mod') { const j = Math.floor(r() * N); push(j >= i ? edge(ids[j]!, ids[i]!, p0, 1 + Math.floor(r() * 30)) : edge(ids[j]!, ids[i]!, p0)) }
      else push(edge(from, ids[i]!, p0))
      // second input: maybe a backward (delayed) or forward connection
      if (p1 && r() < 0.6) {
        const j = Math.floor(r() * N)
        if (j >= i) push(edge(ids[j]!, ids[i]!, p1, 1 + Math.floor(r() < 0.5 ? r() * 8 : r() * 200)))
        else push(edge(ids[j]!, ids[i]!, p1, r() < 0.3 ? 1 + Math.floor(r() * 50) : undefined))
      }
    }
    // time-range overrides on some gains (they split blocks in realtime and take the batch loop's general path)
    for (const id of ids) {
      const o = ops.find(x => x.op === 'addNode' && (x as any).node.id === id) as any
      if (o?.node.params.op === 'mul' && r() < 0.4) { const f = r() * 0.15; ops.push({ op: 'setRegions', node: id, param: 'b', regions: [{ from_s: f, to_s: f + 0.02 + r() * 0.08, mode: 'mul', amount: 0.3 + r() }] } as Op) }
    }
    // keep loops stable: every feedback path goes through at least one ×(≤0.5) or a filter; add/sum nodes can grow, so scale the output
    if (r() < 0.3) {
      ops.push(node('ca', 'math', { op: 'add' }, false), node('cb', 'math', { op: 'mul', b: 0.5 }, false), node('cosc', 'oscillator', { freq: 3 }, false))
      push(edge('cosc', 'ca', 'a')); push(edge('ca', 'cb', 'a')); push(edge('cb', 'ca', 'b', 1 + Math.floor(r() * 3)))
      ops.push(node('cA', 'to_audio', {}, false)); push(edge('cb', 'cA', 'in')); ids.push('cA')
    }
    ops.push(node('mx', 'mix', { gain: 0.05 }))
    ids.slice(-8).forEach((id, k) => push(edge(id, 'mx', `in${k + 1}`)))
    ops.push({ op: 'addNode', node: { id: 'spk', module: H('audio_out'), label: 'spk', params: { gain: 1 } as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
    push(edge('mx', 'spk', 'left'))
    if (only) console.error(JSON.stringify(ops.filter(o => o.op !== 'pinModule').map(o => o.op === 'addNode' ? `${(o as any).node.id}:${JSON.stringify((o as any).node.params)}` : o.op === 'connect' ? `${(o as any).edge.from.node}->${(o as any).edge.to.node}.${(o as any).edge.to.port}${(o as any).edge.delay ? '@' + (o as any).edge.delay : ''}` : JSON.stringify(o))))
    const c = s.commit(cmd(s, ops))
    if (!c.ok) { shapes[`refused:${(c as any).code}`] = (shapes[`refused:${(c as any).code}`] ?? 0) + 1; s.close(); continue } // e.g. a zero-delay cycle by chance: nothing to compare
    const eng = new Engine(s.registry)
    try {
      const res = await eng.render(s.current.content)
      const bad = Object.entries(res.nodes).filter(([, x]) => x.status !== 'ok')
      if (bad.length) { shapes.unstable = (shapes.unstable ?? 0) + 1; continue } // grew without bound: batch refuses non-finite output
      const want = res.nodes['mx']!.outputs['out'] as Float64Array
      // a loop of plain sums grows without bound (finite in f64, past f32 in the device buffer): not comparable
      if (want.some(v => Math.abs(v) > 1e3)) { shapes.unstable = (shapes.unstable ?? 0) + 1; continue }
      for (const block of [128, 37]) {
        const g = new RtGraph(buildRtPlan(s.current.content, s.registry, res, true), 128)
        const sch = g.schedule(); shapes[`sub${sch.sub < 128 ? '<128' : '128'}+clusters${sch.clusters.length ? '>0' : '0'}`] = (shapes[`sub${sch.sub < 128 ? '<128' : '128'}+clusters${sch.clusters.length ? '>0' : '0'}`] ?? 0) + 1
        const L = new Float32Array(block), R = new Float32Array(block)
        let worst = 0
        for (let i = 0; i + block <= want.length; i += block) { g.process([L, R], block); for (let j = 0; j < block; j++) worst = Math.max(worst, Math.abs(L[j]! - Math.fround(want[i + j]!))) }
        if (!(worst < 1e-5)) failures.push(`seed ${seed} block ${block}: worst ${worst} (schedule ${JSON.stringify(sch)})`)
      }
      // seek and repeat on the same graph: exact against uninterrupted playback
      const plan = buildRtPlan(s.current.content, s.registry, res, true)
      const ref: number[] = []; { const g = new RtGraph(plan, 128), o = [new Float32Array(128), new Float32Array(128)]; while (ref.length < want.length) { g.process(o, 128); ref.push(...o[0]!) } }
      const target = Math.floor(r() * (want.length - 400)), a = Math.floor(r() * (want.length - 600)), b = a + 50 + Math.floor(r() * 400)
      const live = new LiveGraph(); live.set(new RtGraph(plan, 128)); live.ffBlocks = 3
      const o = [new Float32Array(37), new Float32Array(37)]
      live.process(o, 37); live.seek(new RtGraph(plan, 128), target)
      while (!(live.process(o, 37) as any)?.sought) { /* the old sound plays on */ }
      const got: number[] = []; for (let i = 0; i < 6; i++) { live.process(o, 37); got.push(...o[0]!) }
      if (got.some((v, i) => v !== ref[target + i])) failures.push(`seed ${seed}: seek to ${target} differs`)
      // the same jump computed on another thread: run a graph to the target, export its state (through a
      // structured clone, as postMessage does), import it into a fresh graph: it continues exactly
      { const A = new RtGraph(plan, 128), oa = [new Float32Array(37), new Float32Array(37)]
        while (A.position < target) A.process(oa, Math.min(37, target - A.position))
        const B = new RtGraph(plan, 128)
        if (!B.importState(structuredClone(A.exportState()))) failures.push(`seed ${seed}: state import refused`)
        const gb: number[] = []; for (let i = 0; i < 6; i++) { B.process(o, 37); gb.push(...o[0]!) }
        if (gb.some((v, i) => v !== ref[target + i])) failures.push(`seed ${seed}: imported state at ${target} differs`) }
      live.ffBlocks = 10000; live.setLoop(new RtGraph(plan, 128), a, b)
      // playing inside the section already: it plays on to the end of it, then repeats from the start
      const p0 = live.g!.position, exp: number[] = p0 >= a && p0 < b ? ref.slice(p0, b) : []
      const lp: number[] = []; while (lp.length < exp.length + 2.5 * (b - a)) { live.process(o, 37); lp.push(...o[0]!) }
      while (exp.length < lp.length) exp.push(...ref.slice(a, b))
      if (lp.some((v, i) => v !== exp[i])) failures.push(`seed ${seed}: repeat [${a}, ${b}) from ${p0} differs`)
    } finally { eng.dispose(); s.close() }
  }
  if (process.env.FUZZ_STATS) console.error(JSON.stringify(shapes))
  assert.deepEqual(failures, [])
  // the generator must actually exercise clusters
  assert.ok(Object.keys(shapes).some(k => k.endsWith('clusters>0')), JSON.stringify(shapes))
})
