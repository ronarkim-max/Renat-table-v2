/**
 * Creative trial 6 (a test case, not a product feature): a plucked string (Karplus–Strong) built by hand
 * from a feedback loop — the thing the new feedback UI makes possible. Asks three questions:
 *   A. Fixed strings: exciter → sum → low-pass → ×g → back to sum through a delayed connection of N
 *      samples. Is the pitch right (N is an integer: how far off is it)? How long does it ring? What does
 *      it cost in realtime?
 *   B. A playable string: the pitch has to change while it rings, but a connection's delay is part of the
 *      structure (not a live value). Put the `delay` primitive (fractional, modulatable) inside the loop and
 *      close it with a 1-sample connection. Is the pitch right, and what does a 1-sample loop cost (every
 *      sub-block of the whole graph shrinks to the smallest delay)?
 * Built with the current primitives only; prints the measurements.
 *   node scripts/trials/pluck-piece.ts <dir>
 */
import { Session } from '../../src/host/session.ts'
import { buildRtPlan } from '../../src/core/rtplan.ts'
import { RtGraph } from '../../src/core/rtgraph.ts'
import type { Op } from '../../src/core/types.ts'

const SR = 48000
const dir = process.argv[2] ?? 'trial-pluck'
const s = Session.create(dir, 'pluck', 'Pluck trial')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const used = ['oscillator', 'noise', 'math', 'filter', 'delay', 'envelope', 'to_audio', 'audio_out', 'steps', 'mix']
const ops: Op[] = used.map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op)
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 5, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
let ek = 0
const edge = (a: string, ap: string, b: string, bp: string, delay?: number): Op =>
  ({ op: 'connect', edge: { id: `e${ek++}`, from: { node: a, port: ap }, to: { node: b, port: bp }, ...(delay ? { delay } : {}) } })

ops.push({ op: 'setClock', rate_hz: 1000, duration_s: 6, audio_hz: SR })
// one pluck trigger for everything: a 1 Hz clock into a `steps` gate (pluck on beat 1 of 2)
ops.push(node('clk', 'oscillator', { freq: 1, shape: 'square', amp: 0.5, offset: 0.5 }), node('pat', 'steps', { values: '1 0' }), edge('clk', 'out', 'pat', 'clock'),
  node('env', 'envelope', { attack_s: 0, decay_s: 0.004, sustain: 0, release_s: 0.001 }), edge('pat', 'gate', 'env', 'gate'), node('envA', 'to_audio'), edge('env', 'out', 'envA', 'in'),
  node('nz', 'noise', { kind: 'white', amp: 1 }, 'audio'), node('exc', 'math', { op: 'mul' }, 'audio'), edge('nz', 'out', 'exc', 'a'), edge('envA', 'out', 'exc', 'b'))
// A: three fixed strings
const FREQS = [110, 220, 440, 880]
const strings = FREQS.map(f => ({ f, N: Math.round(SR / f) }))
for (const { f, N } of strings) {
  const k = `s${f}`
  ops.push(node(`${k}sum`, 'math', { op: 'add' }, 'audio'), node(`${k}lp`, 'filter', { type: 'lowpass', freq: 5000, q: 0.5 }, 'audio'), node(`${k}g`, 'math', { op: 'mul', b: 0.995 }, 'audio'),
    edge('exc', 'out', `${k}sum`, 'a'), edge(`${k}sum`, 'out', `${k}lp`, 'in'), edge(`${k}lp`, 'out', `${k}g`, 'a'), edge(`${k}g`, 'out', `${k}sum`, 'b', N))
}
ops.push(node('outA', 'mix', { g1: 0.25, g2: 0.25, g3: 0.25, g4: 0.25 }, 'audio'), ...strings.map(({ f }, i) => edge(`s${f}sum`, 'out', 'outA', `in${i + 1}`)),
  node('spk', 'audio_out', { gain: 0.5 }), edge('outA', 'out', 'spk', 'left'), edge('outA', 'out', 'spk', 'right'))
const h0 = s.store.current.head
const r0 = s.commit({ commandId: 'a', expectedRevision: h0.revision, expectedHash: h0.hash, origin: 'human', label: 'fixed strings', ops })
if (!r0.ok) throw new Error((r0 as any).message)

/** pitch by autocorrelation (parabolic peak) over [t0, t0+len) */
function pitch(x: Float64Array, t0: number, len = 0.2): number {
  const a = Math.round(t0 * SR), n = Math.round(len * SR)
  let best = 0, lag = 0
  const ac = (L: number) => { let v = 0; for (let i = a; i < a + n; i++) v += x[i]! * x[i + L]!; return v }
  for (let L = Math.round(SR / 2000); L < SR / 50; L++) { const v = ac(L); if (v > best) { best = v; lag = L } }
  const y0 = ac(lag - 1), y1 = best, y2 = ac(lag + 1)
  return SR / (lag + 0.5 * (y0 - y2) / (y0 - 2 * y1 + y2))
}
const rms = (x: Float64Array, t0: number, len = 0.05) => { let v = 0; const a = Math.round(t0 * SR), n = Math.round(len * SR); for (let i = a; i < a + n; i++) v += x[i]! ** 2; return Math.sqrt(v / n) }
const cents = (f: number, ref: number) => 1200 * Math.log2(f / ref)
const rtLoad = (plan: ReturnType<typeof buildRtPlan>) => {
  const g = new RtGraph(plan, 128), blk = [new Float32Array(128), new Float32Array(128)]
  for (let i = 0; i < SR; i += 128) g.process(blk, 128) // warm up
  const t = performance.now(); for (let i = 0; i < SR * 4; i += 128) g.process(blk, 128)
  return +(((performance.now() - t) / 4000) * 100).toFixed(2)
}

const rA = await s.render()
const A = strings.map(({ f, N }) => {
  const x = rA.nodes[`s${f}sum`]!.outputs['out'] as Float64Array
  const p = pitch(x, 0.05), r1 = rms(x, 0.05), r2 = rms(x, 0.45)
  const dbPerS = 20 * Math.log10(r2 / r1) / 0.4
  return { target_hz: f, delay_samples: N, measured_hz: +p.toFixed(2), error_cents: +cents(p, f).toFixed(1), t60_s: +(-60 / dbPerS).toFixed(2) }
})
const loadA = rtLoad(buildRtPlan(s.store.current.content, s.store.registry, rA, true))

// B: one playable string — the `delay` primitive inside the loop, pitch from a step sequence, loop closed by a 1-sample connection
const melody = [220, 247, 262, 294, 330, 349] // one note per pluck... and one change mid-ring
const B: Op[] = [
  node('pitch', 'steps', { values: melody.map(f => (1 / f - 1 / SR).toFixed(7)).join(' ') }), edge('clk', 'out', 'pitch', 'clock'), node('pitchA', 'to_audio'), edge('pitch', 'value', 'pitchA', 'in'),
  node('psum', 'math', { op: 'add' }, 'audio'), node('pdl', 'delay', { delay_s: 0, max_delay_s: 0.05, feedback: 0, mix: 1 }, 'audio'),
  node('plp', 'filter', { type: 'lowpass', freq: 5000, q: 0.5 }, 'audio'), node('pg', 'math', { op: 'mul', b: 0.995 }, 'audio'),
  edge('exc', 'out', 'psum', 'a'), edge('psum', 'out', 'pdl', 'in'), edge('pitchA', 'out', 'pdl', 'time_mod'), edge('pdl', 'out', 'plp', 'in'), edge('plp', 'out', 'pg', 'a'), edge('pg', 'out', 'psum', 'b', 1),
]
const h1 = s.store.current.head
const r1 = s.commit({ commandId: 'b', expectedRevision: h1.revision, expectedHash: h1.hash, origin: 'human', label: 'playable string', ops: B })
if (!r1.ok) throw new Error((r1 as any).message)
const rB = await s.render()
const xb = rB.nodes['psum']!.outputs['out'] as Float64Array
// the steps clock advances on every rising edge (each 1 s); the pluck gate is every other step
const playable = [0, 1, 2, 3].map(sec => ({ at_s: sec, target_hz: melody[sec % melody.length]!, measured_hz: +pitch(xb, sec + 0.05, 0.15).toFixed(2) }))
  .map(o => ({ ...o, error_cents: +cents(o.measured_hz, o.target_hz).toFixed(1) }))
const loadAB = rtLoad(buildRtPlan(s.store.current.content, s.store.registry, rB, true))
// cost of the 1-sample loop alone: remove the fixed strings
const h2 = s.store.current.head
s.commit({ commandId: 'c', expectedRevision: h2.revision, expectedHash: h2.hash, origin: 'human', label: 'only the playable string',
  ops: [...strings.flatMap(({ f }) => [`${f}sum`, `${f}lp`, `${f}g`].map(id => ({ op: 'removeNode', id: `s${id}` }) as Op)), { op: 'removeNode', id: 'outA' }, edge('psum', 'out', 'spk', 'left')] })
const loadB = rtLoad(buildRtPlan(s.store.current.content, s.store.registry, await s.render(), true))

console.log(JSON.stringify({
  A_fixed_strings: { strings: A, realtime_load_pct: loadA, nodes: 4 * 3 + 7 },
  B_playable_string: { notes: playable, realtime_load_pct_alone: loadB, realtime_load_pct_with_A: loadAB },
}, null, 1))
s.close()
