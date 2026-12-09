/**
 * Reference output of the TypeScript realtime graph for the Rust port (rust/renat-dsp) to be compared on:
 *   node scripts/rust-golden.ts <dir>            then   cargo run --release --bin renat-golden -- <dir>
 * Cases (each <dir>/<name>.json + <name>.bin, f64 little-endian):
 *  - prim:  every primitive case of test/rt-sweep.test.ts (node `p`'s outputs, block 128 or 100)
 *  - fuzz:  the random feedback graphs of test/rt-cluster-fuzz.test.ts (device left channel, blocks 128/37)
 *  - state: a fuzz graph exported by TypeScript halfway (exportState) — Rust imports it and must go on
 *           like the uninterrupted TypeScript graph (the state layout is interchangeable)
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Engine } from '../src/core/engine.ts'
import { RtGraph } from '../src/core/rtgraph.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { VARIANTS, RATES, AUDIO, BLOCKS } from '../test/sweep-cases.ts'
import { fuzzOps } from '../test/fuzz-graphs.ts'

const dir = process.argv[2] ?? 'rust-golden'
mkdirSync(dir, { recursive: true })
const work = mkdtempSync(join(tmpdir(), 'renat-golden-'))
let wk = 0
const store = (id: string) => WorkStore.create(join(work, `w${wk++}`), id)
const commit = (s: WorkStore, ops: Op[]) => { const h = s.current.head; return s.commit({ commandId: `g${wk}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'golden', ops }) }
const planOf = (p: any) => ({ ...p, externals: p.externals.map((x: any) => ({ ...x, data: Array.from(x.data) })) })
function save(name: string, meta: Record<string, unknown>, arrays: ArrayLike<number>[]) {
  const total = arrays.reduce((a, x) => a + x.length, 0), buf = new Float64Array(total)
  let o = 0
  for (const a of arrays) { buf.set(a as any, o); o += a.length }
  writeFileSync(join(dir, `${name}.bin`), Buffer.from(buf.buffer))
  writeFileSync(join(dir, `${name}.json`), JSON.stringify({ ...meta, lengths: arrays.map(a => a.length) }))
}

let n = 0
// ---------------------------------------------------------------- every primitive (node outputs)
{
  const s0 = store('probe')
  const man = (id: string) => s0.registry.native(`renat.prim.${id}`).manifest
  for (const prim of Object.keys(VARIANTS)) {
    const m = man(prim), poly = m.capabilities.includes('signal.domain-polymorphic')
    const domains: ('control' | 'audio' | undefined)[] = poly ? ['control', 'audio'] : [undefined]
    for (const variant of VARIANTS[prim]!) for (const domain of domains) for (const rate_hz of RATES) for (const audio_hz of AUDIO) for (const block of BLOCKS) {
      if (block !== 128 && (rate_hz !== 200 || audio_hz !== 44100)) continue
      const s = store(`sw${n}`), H = (id: string) => s.registry.native(`renat.prim.${id}`).manifest.module.hash
      const ops: Op[] = [...new Set([prim, 'oscillator', 'audio_out'])].map(x => ({ op: 'pinModule', pin: s.registry.pinOf(H(x)) }) as Op)
      ops.push({ op: 'setClock', rate_hz, duration_s: 1, audio_hz })
      ops.push({ op: 'addNode', node: { id: 'p', module: H(prim), label: 'p', params: variant as any, seed: 9, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
      m.ports.filter(p => p.direction === 'in' && p.type === 'signal').forEach((p, i) => {
        const d = poly ? domain! : p.time_domain as 'control' | 'audio'
        ops.push({ op: 'addNode', node: { id: `s${i}`, module: H('oscillator'), label: `s${i}`, params: { freq: 3 + 2.3 * i, shape: i % 2 ? 'square' : 'sine', amp: 0.5, offset: 0.6, phase: 0.1 * i } as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, ...(d === 'audio' ? { domain: 'audio' } : {}) } })
        ops.push({ op: 'connect', edge: { id: `e${i}`, from: { node: `s${i}`, port: 'out' }, to: { node: 'p', port: p.id } } })
      })
      if (!commit(s, ops).ok) { s.close(); continue }
      const e = new Engine(s.registry), r = await e.render(s.current.content); e.dispose()
      const plan = buildRtPlan(s.current.content, s.registry, r, true)
      const g = new RtGraph(plan, 128) as any
      const node = g.n.find((x: any) => x.plan.id === 'p')
      const got: number[][] = node.plan.outs.map(() => [])
      const orig = node.k.process.bind(node.k)
      node.k.process = (ins: any, inN: any, outs: Float64Array[], k: number) => { orig(ins, inN, outs, k); outs.forEach((o, j) => { for (let i = 0; i < k; i++) got[j]!.push(o[i]!) }) }
      const blk = [new Float32Array(128), new Float32Array(128)]
      for (let i = 0; i < audio_hz; i += block) g.process(blk, Math.min(block, audio_hz - i))
      save(`prim-${String(n).padStart(3, '0')}`, { kind: 'node', label: `${prim} ${JSON.stringify(variant)} ${domain ?? 'fixed'} ${rate_hz}/${audio_hz} block ${block}`, block, frames: audio_hz, node: 'p', ports: node.plan.outs, plan: planOf(plan) }, got)
      s.close(); n++
    }
  }
  s0.close()
}
// ---------------------------------------------------------------- random feedback graphs (device output)
let nf = 0, ns = 0
for (let seed = 1; seed <= Number(process.env.GOLDEN_FUZZ_N ?? 60); seed++) {
  const s = store(`fz${seed}`)
  const { ops } = fuzzOps(seed, s)
  if (!commit(s, ops).ok) { s.close(); continue }
  const e = new Engine(s.registry), res = await e.render(s.current.content); e.dispose()
  if (Object.values(res.nodes).some(x => x.status !== 'ok') || (res.nodes['mx']!.outputs['out'] as Float64Array).some(v => Math.abs(v) > 1e3)) { s.close(); continue }
  const plan = buildRtPlan(s.current.content, s.registry, res, true)
  const frames = Math.round(plan.duration_s * plan.audio_hz)
  for (const block of [128, 37]) {
    const g = new RtGraph(plan, 128), L = new Float32Array(block), R = new Float32Array(block), out: number[] = []
    for (let i = 0; i + block <= frames; i += block) { g.process([L, R], block); out.push(...L) }
    save(`fuzz-${String(seed).padStart(3, '0')}-b${block}`, { kind: 'device', label: `fuzz seed ${seed} block ${block}`, block, frames: out.length, schedule: g.schedule(), plan: planOf(plan) }, [out])
    nf++
  }
  // the state halfway, from TypeScript: Rust imports it and continues
  {
    const g = new RtGraph(plan, 128), L = new Float32Array(128), R = new Float32Array(128), half = Math.floor(frames / 2 / 128) * 128
    for (let i = 0; i < half; i += 128) g.process([L, R], 128)
    const state = g.exportState()
    const st = { ...state, rings: state.rings.map(r => ({ ...r, buf: Array.from(r.buf) })), kernels: state.kernels.map(k => ({ ...k, v: Object.fromEntries(Object.entries(k.v).map(([a, b]) => [a, b instanceof Float64Array ? Array.from(b) : b])) })) }
    const out: number[] = []
    for (let i = half; i + 128 <= frames; i += 128) { g.process([L, R], 128); out.push(...L) }
    save(`state-${String(seed).padStart(3, '0')}`, { kind: 'state', label: `fuzz seed ${seed}: TypeScript state at ${half}, then 128-sample blocks`, block: 128, frames: out.length, state: st, plan: planOf(plan) }, [out])
    ns++
  }
  s.close()
}
console.log(JSON.stringify({ dir, primitive_cases: n, fuzz_cases: nf, state_cases: ns }))
