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

import { fuzzOps } from './fuzz-graphs.ts'

test('random feedback graphs: realtime = batch (30 seeds, callbacks 128 and 37); seek and repeat exact', async t => {
  const failures: string[] = []
  const shapes: Record<string, number> = {}
  const only = Number(process.env.FUZZ_SEED ?? 0)
  for (let seed = 1; seed <= Number(process.env.FUZZ_N ?? 30); seed++) {
    if (only && seed !== only) continue
    const s = WorkStore.create(tmp(t), `fz${seed}`)
    const { ops, r } = fuzzOps(seed, s)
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
