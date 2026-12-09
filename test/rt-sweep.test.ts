/**
 * Realtime = batch for every native signal primitive, across clock rates, audio rates, block sizes and
 * both domains (where the primitive allows either). Each case: one node of the primitive, every input
 * fed by its own square-ish oscillator (starts away from 0, has edges), all outputs compared sample by
 * sample, and a reload mid-playback (adopt, and the exported state of the seek worker) must continue bit-identically. Written after the to_audio defect (only 100 Hz was ever compared) to find the same kind of
 * gap elsewhere instead of one at a time.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Engine } from '../src/core/engine.ts'
import { RtGraph } from '../src/core/rtgraph.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

// primitive → parameter variants worth exercising (defaults first)
const VARIANTS: Record<string, Record<string, unknown>[]> = {
  oscillator: [{}, { shape: 'saw', bandlimit: true, freq: 5 }, { shape: 'square', freq: 7, phase: 0.3 }],
  noise: [{}, { kind: 'white' }],
  math: [{}, { op: 'div' }, { op: 'pow', b: 0.5 }],
  map_range: [{ in_min: 0, in_max: 2, out_min: -1, out_max: 3 }],
  integrator: [{ leak: 2, initial: 0.3 }],
  filter: [{ freq: 20 }, { type: 'bandpass', freq: 30, q: 3 }],
  delay: [{ delay_s: 0.013, feedback: 0.5 }],
  envelope: [{ attack_s: 0.01, decay_s: 0.05, sustain: 0.4, release_s: 0.03 }],
  shaper: [{}, { mode: 'fold', drive: 3 }],
  slew: [{ time_s: 0.02 }, { time_s: 0.05, fall_s: 0.005 }],
  to_audio: [{}],
  to_control: [{}, { mode: 'rms' }, { mode: 'peak' }],
  mix: [{ g1: 0.5, g4: -1, g8: 2, gain: 0.7 }],
  steps: [{ values: '3 - 1.5 7 2' }],
  chance: [{ rate_hz: 9, min_gap_s: 0.03, values: '1 2 5' }, { probability: 0.6, length_s: 0.01, lo: -2, hi: 2 }],
}
const RATES = [50, 200, 441], AUDIO = [8000, 44100], BLOCKS = [128, 100]

test('every signal primitive: realtime = batch at several clock rates, audio rates, block sizes and domains', async t => {
  const s0 = WorkStore.create(tmp(t), 'probe')
  const prims = Object.keys(VARIANTS)
  const mans = Object.fromEntries(prims.map(id => [id, s0.registry.native(`renat.prim.${id}`).manifest]))
  const man = (id: string) => mans[id]!
  s0.close()
  const failures: string[] = []
  let cases = 0
  for (const prim of prims) {
    const m = man(prim)
    const poly = m.capabilities.includes('signal.domain-polymorphic')
    const domains: ('control' | 'audio' | undefined)[] = poly ? ['control', 'audio'] : [undefined]
    for (const variant of VARIANTS[prim]!) for (const domain of domains) for (const rate_hz of RATES) for (const audio_hz of AUDIO) for (const block of BLOCKS) {
      if (block !== 128 && (rate_hz !== 200 || audio_hz !== 44100)) continue // block size: one rate pair is enough
      const label = `${prim} ${JSON.stringify(variant)} ${domain ?? 'fixed'} ${rate_hz}/${audio_hz} block ${block}`
      const s = WorkStore.create(tmp(t), `sw${cases}`)
      const H = (id: string) => s.registry.native(`renat.prim.${id}`).manifest.module.hash
      const ops: Op[] = [...new Set([prim, 'oscillator', 'audio_out'])].map(x => ({ op: 'pinModule', pin: s.registry.pinOf(H(x)) }) as Op)
      ops.push({ op: 'setClock', rate_hz, duration_s: 1, audio_hz })
      ops.push({ op: 'addNode', node: { id: 'p', module: H(prim), label: 'p', params: variant as any, seed: 9, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
      m.ports.filter(p => p.direction === 'in' && p.type === 'signal').forEach((p, i) => {
        const d = poly ? domain! : p.time_domain as 'control' | 'audio'
        ops.push({ op: 'addNode', node: { id: `s${i}`, module: H('oscillator'), label: `s${i}`, params: { freq: 3 + 2.3 * i, shape: i % 2 ? 'square' : 'sine', amp: 0.5, offset: 0.6, phase: 0.1 * i } as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, ...(d === 'audio' ? { domain: 'audio' } : {}) } })
        ops.push({ op: 'connect', edge: { id: `e${i}`, from: { node: `s${i}`, port: 'out' }, to: { node: 'p', port: p.id } } })
      })
      const r0 = s.commit(cmd(s, ops))
      if (!r0.ok) { failures.push(`${label}: cannot build (${(r0 as any).code}: ${(r0 as any).message})`); s.close(); continue }
      const e = new Engine(s.registry)
      const r = await e.render(s.current.content)
      e.dispose()
      const plan = buildRtPlan(s.current.content, s.registry, r, true)
      const g = new RtGraph(plan, 128) as any
      const node = g.n.find((x: any) => x.plan.id === 'p')
      const got: number[][] = node.plan.outs.map(() => [])
      const orig = node.k.process.bind(node.k)
      node.k.process = (ins: any, inN: any, outs: Float64Array[], n: number) => { orig(ins, inN, outs, n); outs.forEach((o, k) => { for (let i = 0; i < n; i++) got[k]!.push(o[i]!) }) }
      const blk = [new Float32Array(128), new Float32Array(128)]
      for (let i = 0; i < audio_hz; i += block) g.process(blk, Math.min(block, audio_hz - i))
      node.plan.outs.forEach((port: string, k: number) => {
        const ref = r.nodes['p']!.outputs[port] as Float64Array
        const a = got[k]!
        if (a.length !== ref.length) { failures.push(`${label} ${port}: ${a.length} realtime samples vs ${ref.length} batch`); return }
        let d = 0, at = -1
        for (let i = 0; i < a.length; i++) { const x = Math.abs(a[i]! - ref[i]!) / Math.max(1, Math.abs(ref[i]!)); if (x > d) { d = x; at = i } }
        if (d > 1e-9) failures.push(`${label} ${port}: max diff ${d.toExponential(2)} at ${at}`)
      })
      // the same plan reloaded mid-playback (adopt) must continue bit-identically
      if (block === 128) {
        const play = (swapAt: number, viaState = false) => {
          let h = new RtGraph(plan, 128) as any
          const L: number[] = [], b2 = [new Float32Array(128), new Float32Array(128)]
          const grab = (gr: any) => { const nd = gr.n.find((x: any) => x.plan.id === 'p'); const o = nd.k.process.bind(nd.k); nd.k.process = (ins: any, inN: any, outs: Float64Array[], n: number) => { o(ins, inN, outs, n); for (const out of outs) for (let i = 0; i < n; i++) L.push(out[i]!) } }
          grab(h)
          for (let i = 0; i < audio_hz; i += 128) {
            if (i === swapAt) { const nh = new RtGraph(plan, 128) as any; if (viaState) { if (!nh.importState(structuredClone(h.exportState()))) failures.push(`${label}: state import refused`) } else nh.adopt(h); grab(nh); h = nh }
            h.process(b2, Math.min(128, audio_hz - i))
          }
          return L
        }
        const ref2 = play(-1), cont = play(128 * Math.floor(audio_hz / 128 / 2))
        if (cont.length !== ref2.length || cont.some((x, i) => x !== ref2[i])) failures.push(`${label}: reload mid-playback does not continue bit-identically`)
        // the seek worker's path: the whole state exported, cloned (postMessage), imported into a fresh graph
        const viaSt = play(128 * Math.floor(audio_hz / 128 / 2), true)
        if (viaSt.length !== ref2.length || viaSt.some((x, i) => x !== ref2[i])) failures.push(`${label}: exported/imported state does not continue bit-identically`)
      }
      s.close()
      cases++
    }
  }
  console.log(`rt-sweep: ${cases} cases`)
  assert.ok(cases > 100, `${cases} cases ran`)
  assert.deepEqual(failures, [], `${failures.length} failing case(s) of ${cases}:\n${failures.slice(0, 40).join('\n')}`)
})
