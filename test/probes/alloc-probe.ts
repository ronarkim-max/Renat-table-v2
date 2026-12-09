/**
 * Run with --expose-gc: steady-state heap growth of the realtime paths (clusters, ahead reads, repeat with
 * fade, monitor, guard). Prints JSON { paths: { name: bytesPerCallback } }.
 */
import { RtGraph } from '../../src/core/rtgraph.ts'
import { LiveGraph } from '../../src/core/rtswap.ts'
import { OutputGuard } from '../../src/core/outguard.ts'
import { buildRtPlan } from '../../src/core/rtplan.ts'
import { WorkStore } from '../../src/core/store.ts'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const gc = (globalThis as any).gc as () => void
const s = WorkStore.create(join(mkdtempSync(join(tmpdir(), 'alloc-')), 'w'), 'al')
const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
const n = (id: string, m: string, p: any, audio = true) => ({ op: 'addNode', node: { id, module: H(m), label: id, params: p, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(audio ? { domain: 'audio' } : {}) } })
const e = (id: string, a: string, b: string, bp: string, delay?: number) => ({ op: 'connect', edge: { id, from: { node: a, port: 'out' }, to: { node: b, port: bp }, ...(delay ? { delay } : {}) } })
const h = s.current.head
s.commit({ commandId: 'b', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'b', ops: [
  ...['oscillator', 'math', 'filter', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) })),
  { op: 'setClock', rate_hz: 1000, duration_s: 4, audio_hz: 48000 },
  n('osc', 'oscillator', { freq: 220, shape: 'saw' }), n('sum', 'math', { op: 'add' }), n('lp', 'filter', { freq: 3000 }), n('g', 'math', { op: 'mul', b: 0.5 }), n('late', 'math', { op: 'mul', b: 0.3 }),
  e('a', 'osc', 'sum', 'a'), e('b', 'sum', 'lp', 'in'), e('c', 'lp', 'g', 'a'), e('d', 'g', 'sum', 'b', 1), e('f', 'sum', 'late', 'a', 7),
  { op: 'addNode', node: { id: 'spk', module: H('audio_out'), label: 'spk', params: { gain: 1 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }, e('o', 'late', 'spk', 'left')] } as any)
const plan = buildRtPlan(s.current.content, s.registry, null, true)
const o = [new Float32Array(128), new Float32Array(128)]
function measure(name: string, setup: () => { step: () => void }, warm = 3000, runs = 20000) {
  // the smallest of three tries: a stray allocation elsewhere in the process (timers, the test runner) is noise
  let best = Infinity
  for (let k = 0; k < 3; k++) {
    const { step } = setup()
    for (let i = 0; i < warm; i++) step() // warm up (JIT, lazily created state)
    gc(); const before = process.memoryUsage().heapUsed
    for (let i = 0; i < runs; i++) step()
    gc(); const after = process.memoryUsage().heapUsed
    best = Math.min(best, (after - before) / runs)
  }
  return [name, best] as const
}
const paths = Object.fromEntries([
  measure('rtgraph cluster + ahead read', () => { const g = new RtGraph(plan, 128); return { step: () => g.process(o, 128) } }),
  measure('live repeat with fade + monitor + guard', () => {
    const l = new LiveGraph(); l.loopFade = 96; l.set(new RtGraph(plan, 128)); l.ffBlocks = 100000; l.setLoop(new RtGraph(plan, 128), 1000, 9000); l.monitor('lp')
    const gd = new OutputGuard(1e9)
    return { step: () => { l.process(o, 128); gd.process(o, 128) } }
  }),
  // a jump in progress: the old graph plays and the new one is run ahead one block per callback
  measure('seek fast-forward in progress', () => {
    const l = new LiveGraph(); l.set(new RtGraph(plan, 128)); l.ffBlocks = 1; l.seek(new RtGraph(plan, 128), 4 * 48000 - 1)
    return { step: () => { l.process(o, 128) } }
  }, 200, 1200),
])
console.log(JSON.stringify({ paths }))
s.close()
