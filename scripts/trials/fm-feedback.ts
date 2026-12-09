/**
 * Trial 8 (a test case, not a product feature): feedback FM — an oscillator modulating itself through a
 * 1-sample loop: (a) out → ×k·f → its own freq_mod, (b) out → ×k/2π → its own phase_mod (oscillator 0.1.2). A classic way to get from a sine to a bright,
 * saw-like tone with one knob. Asks: does the hand-built loop behave like feedback FM (brightness grows with
 * k), is realtime = batch, what does it cost, and does turning the knob during playback stay a live value
 * (no new plan, no restart)?
 *   node scripts/trials/fm-feedback.ts <dir>
 */
import { Session } from '../../src/host/session.ts'
import { buildRtPlan } from '../../src/core/rtplan.ts'
import { RtGraph } from '../../src/core/rtgraph.ts'
import { planSignature } from '../../src/host/plansig.ts'
import type { Op } from '../../src/core/types.ts'

const SR = 48000, F = 220
const dir = process.argv[2] ?? 'trial-fm'
const s = Session.create(dir, 'fmfb', 'Feedback FM trial')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const node = (id: string, m: string, params: Record<string, unknown>, audio = true): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, ...(audio ? { domain: 'audio' } : {}) } })
const commit = (ops: Op[], label: string) => { const h = s.store.current.head; const r = s.commit({ commandId: label.replace(/\W/g, ''), expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label, ops }); if (!r.ok) throw new Error((r as any).message) }
commit([...['oscillator', 'math', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
  { op: 'setClock', rate_hz: 100, duration_s: 2, audio_hz: SR },
  node('osc', 'oscillator', { freq: F, amp: 0.5 }), node('fb', 'math', { op: 'mul', b: 0 }),
  { op: 'connect', edge: { id: 'e1', from: { node: 'osc', port: 'out' }, to: { node: 'fb', port: 'a' } } },
  { op: 'connect', edge: { id: 'e2', from: { node: 'fb', port: 'out' }, to: { node: 'osc', port: 'freq_mod' }, delay: 1 } },
  node('spk', 'audio_out', { gain: 1 }, false), { op: 'connect', edge: { id: 'e3', from: { node: 'osc', port: 'out' }, to: { node: 'spk', port: 'left' } } }], 'build')

/** spectrum by direct DFT with a Hann window: the strongest frequency (1 Hz grid), its 2nd and 3rd harmonics and DC, in dB below it */
function tone(x: Float64Array, a: number, n: number) {
  const w = Float64Array.from({ length: n }, (_, i) => x[a + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1))))
  const pow = (f: number) => { let re = 0, im = 0; const d = (2 * Math.PI * f) / SR; for (let i = 0; i < n; i++) { re += w[i]! * Math.cos(d * i); im += w[i]! * Math.sin(d * i) } return re * re + im * im }
  let f0 = 0, p0 = 0
  for (let f = 40; f <= 1000; f++) { const p = pow(f); if (p > p0) { p0 = p; f0 = f } }
  const db = (p: number) => +(10 * Math.log10(Math.max(p, 1e-30) / p0)).toFixed(1)
  return { pitch_hz: f0, h2_db: db(pow(2 * f0)), h3_db: db(pow(3 * f0)), dc_db: db(pow(0)) }
}
const rows = []
// (a) through freq_mod (Hz): gain k·f; (b) through phase_mod (cycles, oscillator ≥ 0.1.2): gain k/2π (β = k radians per unit output)
for (const [via, k] of [['freq_mod', 0], ['freq_mod', 0.3], ['freq_mod', 0.7], ['freq_mod', 1.2], ['phase_mod', 0.3], ['phase_mod', 0.7], ['phase_mod', 1.2]] as const) {
  if (via === 'phase_mod' && s.store.current.content.edges['e2']) commit([{ op: 'disconnect', id: 'e2' }, { op: 'connect', edge: { id: 'e2p', from: { node: 'fb', port: 'out' }, to: { node: 'osc', port: 'phase_mod' }, delay: 1 } }], 'via phase_mod')
  commit([{ op: 'setParam', node: 'fb', param: 'b', value: via === 'freq_mod' ? k * F : k / (2 * Math.PI) }], `${via} k ${k}`)
  const r = await s.render()
  const x = r.nodes['osc']!.outputs['out'] as Float64Array
  const g = new RtGraph(buildRtPlan(s.store.current.content, s.store.registry, r, true), 128), blk = [new Float32Array(128), new Float32Array(128)]
  let worst = 0
  const t = performance.now()
  for (let i = 0; i + 128 <= x.length; i += 128) { g.process(blk, 128); for (let j = 0; j < 128; j++) worst = Math.max(worst, Math.abs(blk[0]![j]! - Math.fround(x[i + j]!))) }
  const load = ((performance.now() - t) / (x.length / SR * 1000)) * 100
  rows.push({ via, k, ...tone(x, SR / 2, 9600), realtime_vs_batch_max_diff: worst, realtime_load_pct: +load.toFixed(2), schedule: g.schedule() })
}
// the knob is a live value: changing it keeps the plan signature (the page sends a param message, not a new plan)
const sig = (c: any) => planSignature(buildRtPlan(c, s.store.registry, null, true))
const before = sig(s.store.current.content)
commit([{ op: 'setParam', node: 'fb', param: 'b', value: 0.5 / (2 * Math.PI) }], 'k 0.5')
console.log(JSON.stringify({ rows, knob_is_live: sig(s.store.current.content) === before }, null, 1))
s.close()
