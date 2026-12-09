/**
 * Trial 10 (a test case, not a product feature): an arrangement over time — a 32 s piece with a fade-in,
 * an 8 s filter build, a drop where the kick enters, and a fade-out. In a DAW this is automation (lines
 * drawn over time). Built from current primitives only: a time-range override (Regional, `set`) opens a
 * gate at a moment; an envelope with a long attack turns the gate into a straight ramp; × octaves into the
 * filter's `cutoff_mod` makes it an exponential sweep in Hz. Asks:
 *   1. How close are the ramps to the lines a person would draw (fade-in linear in gain, build linear in
 *      octaves), and what does the fade-out look like (release is exponential)?
 *   2. What does an edit cost (make the build 12 s instead of 8)?
 *   3. A curve with several bends (up, down, up again): how many nodes and values?
 *   4. Realtime = batch.
 *   node scripts/trials/build-drop.ts <dir>
 */
import { Session } from '../../src/host/session.ts'
import { buildRtPlan } from '../../src/core/rtplan.ts'
import { RtGraph } from '../../src/core/rtgraph.ts'
import type { Op } from '../../src/core/types.ts'

const SR = 48000, CR = 200, DUR = 32
const s = Session.create(process.argv[2] ?? 'trial-build-drop', 'bd', 'Build and drop trial')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 3, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
let k = 0
const edge = (a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: `e${k++}`, from: { node: a, port: ap }, to: { node: b, port: bp } } })
let commits = 0
const commit = (ops: Op[], label: string) => { const h = s.store.current.head; const r = s.commit({ commandId: `c${commits++}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label, ops }); if (!r.ok) throw new Error((r as any).message); return ops.length }
/** a gate (0/1 control signal) that is 1 during [from, to): a constant source whose level a time range sets */
const gate = (id: string, from: number, to: number): Op[] => [node(id, 'oscillator', { freq: 0, amp: 0, offset: 0 }),
  { op: 'setRegions', node: id, param: 'offset', regions: [{ from_s: from, to_s: to, mode: 'set', amount: 1 }] } as Op]
const ramp = (id: string, rise_s: number, fall_s = 0.01): Op => node(id, 'envelope', { attack_s: rise_s, decay_s: 0.01, sustain: 1, release_s: fall_s })

const OCT = Math.log2(4000 / 200)
const build = [...['oscillator', 'envelope', 'to_audio', 'math', 'filter', 'mix', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
  { op: 'setClock', rate_hz: CR, duration_s: DUR, audio_hz: SR } as Op,
  // pad: three detuned saws → low-pass whose cutoff rises from 200 Hz to 4 kHz between 8 and 16 s
  node('s1', 'oscillator', { freq: 110, shape: 'saw', bandlimit: true, amp: 0.3 }, 'audio'), node('s2', 'oscillator', { freq: 110.7, shape: 'saw', bandlimit: true, amp: 0.3 }, 'audio'),
  node('s3', 'oscillator', { freq: 164.9, shape: 'saw', bandlimit: true, amp: 0.2 }, 'audio'),
  node('pad', 'mix', { g1: 1, g2: 1, g3: 1 }, 'audio'), edge('s1', 'out', 'pad', 'in1'), edge('s2', 'out', 'pad', 'in2'), edge('s3', 'out', 'pad', 'in3'),
  ...gate('gBuild', 8, DUR), ramp('rBuild', 8), edge('gBuild', 'out', 'rBuild', 'gate'),
  node('oct', 'math', { op: 'mul', b: OCT }), edge('rBuild', 'out', 'oct', 'a'), node('octA', 'to_audio'), edge('oct', 'out', 'octA', 'in'),
  node('lp', 'filter', { type: 'lowpass', freq: 200, q: 1.2 }, 'audio'), edge('pad', 'out', 'lp', 'in'), edge('octA', 'out', 'lp', 'cutoff_mod'),
  // fade-in over the first 4 s, fade-out from 28 s (the gate closes; release ~1 s)
  ...gate('gMain', 0, 28), ramp('rMain', 4, 1), edge('gMain', 'out', 'rMain', 'gate'), node('rMainA', 'to_audio'), edge('rMain', 'out', 'rMainA', 'in'),
  node('vca', 'math', { op: 'mul' }, 'audio'), edge('lp', 'out', 'vca', 'a'), edge('rMainA', 'out', 'vca', 'b'),
  // the drop: a 2 Hz kick from 16 s (the clock's level is set by a time range)
  node('clk', 'oscillator', { freq: 2, shape: 'square', amp: 0, offset: 0 }), { op: 'setRegions', node: 'clk', param: 'amp', regions: [{ from_s: 16, to_s: 28, mode: 'set', amount: 0.5 }] } as Op,
  { op: 'setRegions', node: 'clk', param: 'offset', regions: [{ from_s: 16, to_s: 28, mode: 'set', amount: 0.5 }] } as Op,
  node('kenv', 'envelope', { attack_s: 0.001, decay_s: 0.15, sustain: 0, release_s: 0.01 }), edge('clk', 'out', 'kenv', 'gate'), node('kenvA', 'to_audio'), edge('kenv', 'out', 'kenvA', 'in'),
  node('kosc', 'oscillator', { freq: 52 }, 'audio'), node('kick', 'math', { op: 'mul' }, 'audio'), edge('kosc', 'out', 'kick', 'a'), edge('kenvA', 'out', 'kick', 'b'),
  node('out', 'mix', { g1: 1, g2: 0.8, gain: 0.6 }, 'audio'), edge('vca', 'out', 'out', 'in1'), edge('kick', 'out', 'out', 'in2'),
  node('spk', 'audio_out', { gain: 1 }), edge('out', 'out', 'spk', 'left'), edge('out', 'out', 'spk', 'right')]
const buildOps = commit(build, 'arrangement')

const r = await s.render()
const ctl = (id: string) => r.nodes[id]!.outputs['out'] as Float64Array
// 1. ramps against the lines a person would draw
const dev = (x: Float64Array, a_s: number, b_s: number, want: (t: number) => number) => { let m = 0; for (let i = Math.ceil(a_s * CR); i < b_s * CR; i++) m = Math.max(m, Math.abs(x[i]! - want(i / CR))); return m }
const octs = ctl('oct'), main = ctl('rMain')
const buildCents = 1200 * dev(octs, 8, 16, t => OCT * Math.min(1, Math.max(0, (t - 8) / 8)))
const fadeIn = dev(main, 0, 4, t => t / 4)
// the cutoff the filter actually used = 200 Hz × 2^oct: check the end points
const cutAt = (t: number) => 200 * 2 ** octs[Math.round(t * CR)]!
// fade-out: release is exponential: level at 28 + 1 s, and the time to −60 dB
const at = (t: number) => main[Math.min(main.length - 1, Math.round(t * CR))]!
let t60 = NaN; for (let i = 28 * CR; i < main.length; i++) if (main[i]! < 1e-3) { t60 = i / CR - 28; break }
const dB = (v: number) => +(20 * Math.log10(Math.max(v, 1e-12))).toFixed(1)

// 4. realtime = batch at the speaker
const plan = buildRtPlan(s.store.current.content, s.store.registry, r, true)
const g = new RtGraph(plan, 128), o = [new Float32Array(128), new Float32Array(128)]
const spk = r.nodes['out']!.outputs['out'] as Float64Array
let worst = 0
for (let i = 0; i + 128 <= spk.length; i += 128) { g.process(o, 128); for (let j = 0; j < 128; j++) worst = Math.max(worst, Math.abs(o[0]![j]! - Math.fround(spk[i + j]! * 1))) }

// 2. the edit: build 12 s instead of 8 (from 4 s to 16 s): the attack and the gate's start
const h = s.store.current.head
const editOps: Op[] = [{ op: 'setParam', node: 'rBuild', param: 'attack_s', value: 12 } as Op, { op: 'setRegions', node: 'gBuild', param: 'offset', regions: [{ from_s: 4, to_s: DUR, mode: 'set', amount: 1 }] } as Op]
const re = s.commit({ commandId: 'edit', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'longer build', ops: editOps })
if (!re.ok) throw new Error((re as any).message)
const r2 = await s.render()
const build12 = 1200 * dev(r2.nodes['oct']!.outputs['out'] as Float64Array, 4, 16, t => OCT * Math.min(1, Math.max(0, (t - 4) / 12)))

// 3. a curve with bends: cutoff up 8–12 s, down 12–14 s, up again 14–16 s. Ramps add up: each bend is one
// more rising ramp scaled by the change in slope (a negative scale makes the sum fall). Each segment =
// gate (oscillator + time range) + envelope + scale node, then a chain of sums. Count what it takes.
const segments = [[8, 12, +1], [12, 14, -0.5], [14, 16, +0.5]] as const
const segOps: Op[] = []
segments.forEach(([a, b, octs2], i) => {
  segOps.push(...gate(`sg${i}`, a, DUR), ramp(`sr${i}`, b - a), edge(`sg${i}`, 'out', `sr${i}`, 'gate'), node(`ss${i}`, 'math', { op: 'mul', b: octs2 * OCT }), edge(`sr${i}`, 'out', `ss${i}`, 'a'))
})
segOps.push(node('sum01', 'math', { op: 'add' }), edge('ss0', 'out', 'sum01', 'a'), edge('ss1', 'out', 'sum01', 'b'), node('sum012', 'math', { op: 'add' }), edge('sum01', 'out', 'sum012', 'a'), edge('ss2', 'out', 'sum012', 'b'))
const h3 = s.store.current.head
const r3 = s.commit({ commandId: 'bends', expectedRevision: h3.revision, expectedHash: h3.hash, origin: 'human', label: 'curve with bends', ops: segOps })
if (!r3.ok) throw new Error((r3 as any).message)
const rr = await s.render()
const curve = rr.nodes['sum012']!.outputs['out'] as Float64Array
const want = (t: number) => OCT * (t < 8 ? 0 : t < 12 ? (t - 8) / 4 : t < 14 ? 1 - 0.5 * (t - 12) / 2 : t < 16 ? 0.5 + 0.5 * (t - 14) / 2 : 1)
const bendCents = 1200 * dev(curve, 0, 20, want)

// ---------------------------------------------------------------- B: the same arrangement with ramp regions (2026-12-10)
// After this trial, time ranges got `ramp` (a straight line between two points, stepping at the control
// rate). The same piece again: ramps on the gain (fade in, straight fade out) and on one control signal in
// octaves (the build, and the 3-bend curve as ramps of the same signal).
const sB = Session.create((process.argv[2] ?? 'trial-build-drop') + '-ramps', 'bd2', 'Build and drop with ramps')
const HB = (m: string) => sB.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const nodeB = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: HB(m), label: id, params: params as any, seed: 3, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
let cb = 0
const commitB = (ops: Op[], label: string) => { const h = sB.store.current.head; const r = sB.commit({ commandId: `b${cb++}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label, ops }); if (!r.ok) throw new Error((r as any).message); return ops.length }
const opsB: Op[] = [...['oscillator', 'to_audio', 'math', 'filter', 'mix', 'audio_out', 'envelope'].map(m => ({ op: 'pinModule', pin: sB.store.registry.pinOf(HB(m)) }) as Op),
  { op: 'setClock', rate_hz: CR, duration_s: DUR, audio_hz: SR } as Op,
  nodeB('s1', 'oscillator', { freq: 110, shape: 'saw', bandlimit: true, amp: 0.3 }, 'audio'), nodeB('s2', 'oscillator', { freq: 110.7, shape: 'saw', bandlimit: true, amp: 0.3 }, 'audio'),
  nodeB('s3', 'oscillator', { freq: 164.9, shape: 'saw', bandlimit: true, amp: 0.2 }, 'audio'),
  nodeB('pad', 'mix', { g1: 1, g2: 1, g3: 1 }, 'audio'), edge('s1', 'out', 'pad', 'in1'), edge('s2', 'out', 'pad', 'in2'), edge('s3', 'out', 'pad', 'in3'),
  nodeB('oct', 'oscillator', { freq: 0, amp: 0, offset: 0 }), nodeB('octA', 'to_audio'), edge('oct', 'out', 'octA', 'in'),
  nodeB('lp', 'filter', { type: 'lowpass', freq: 200, q: 1.2 }, 'audio'), edge('pad', 'out', 'lp', 'in'), edge('octA', 'out', 'lp', 'cutoff_mod'),
  nodeB('vca', 'math', { op: 'mul', b: 1 }, 'audio'), edge('lp', 'out', 'vca', 'a'),
  nodeB('clk', 'oscillator', { freq: 2, shape: 'square', amp: 0, offset: 0 }),
  nodeB('kenv', 'envelope', { attack_s: 0.001, decay_s: 0.15, sustain: 0, release_s: 0.01 }), edge('clk', 'out', 'kenv', 'gate'), nodeB('kenvA', 'to_audio'), edge('kenv', 'out', 'kenvA', 'in'),
  nodeB('kosc', 'oscillator', { freq: 52 }, 'audio'), nodeB('kick', 'math', { op: 'mul' }, 'audio'), edge('kosc', 'out', 'kick', 'a'), edge('kenvA', 'out', 'kick', 'b'),
  nodeB('out', 'mix', { g1: 1, g2: 0.8, gain: 0.6 }, 'audio'), edge('vca', 'out', 'out', 'in1'), edge('kick', 'out', 'out', 'in2'),
  nodeB('spk', 'audio_out', { gain: 1 }), edge('out', 'out', 'spk', 'left'), edge('out', 'out', 'spk', 'right'),
  // the automation: three commands
  { op: 'setRegions', node: 'vca', param: 'b', regions: [{ from_s: 0, to_s: 4, mode: 'ramp', amount: 0, to: 1 }, { from_s: 28, to_s: DUR, mode: 'ramp', amount: 1, to: 0 }] } as Op,
  { op: 'setRegions', node: 'oct', param: 'offset', regions: [{ from_s: 8, to_s: 16, mode: 'ramp', amount: 0, to: OCT }, { from_s: 16, to_s: DUR, mode: 'set', amount: OCT }] } as Op,
  { op: 'setRegions', node: 'clk', param: 'amp', regions: [{ from_s: 16, to_s: 28, mode: 'set', amount: 0.5 }] } as Op,
  { op: 'setRegions', node: 'clk', param: 'offset', regions: [{ from_s: 16, to_s: 28, mode: 'set', amount: 0.5 }] } as Op]
const opsBCount = commitB(opsB, 'arrangement with ramps')
const rB = await sB.render()
const octB = rB.nodes['oct']!.outputs['out'] as Float64Array, gainB = (() => { const p = buildRtPlan(sB.store.current.content, sB.store.registry, rB, true); return p.nodes.find(x => x.id === 'vca')!.breaks!.find(b => b.param === 'b')! })()
const buildB = 1200 * dev(octB, 8, 16, t => OCT * Math.min(1, Math.max(0, (t - 8) / 8)))
// the fade-out is now a straight line: gain values at 29, 30, 31 s
const gAt = (t: number) => { const k = Math.round(t * SR); let v = gainB.values[0]!; for (let i = 0; i < gainB.at.length && gainB.at[i]! <= k; i++) v = gainB.values[i]!; return v }
// edit: build 12 s (4–16 s) = one value
const editB: Op[] = [{ op: 'setRegions', node: 'oct', param: 'offset', regions: [{ from_s: 4, to_s: 16, mode: 'ramp', amount: 0, to: OCT }, { from_s: 16, to_s: DUR, mode: 'set', amount: OCT }] } as Op]
commitB(editB, 'longer build')
const buildB12 = 1200 * dev((await sB.render()).nodes['oct']!.outputs['out'] as Float64Array, 4, 16, t => OCT * Math.min(1, Math.max(0, (t - 4) / 12)))
// the 3-bend curve: three ramps of the same control signal, no new node
const bendB: Op[] = [{ op: 'setRegions', node: 'oct', param: 'offset', regions: [{ from_s: 8, to_s: 12, mode: 'ramp', amount: 0, to: OCT }, { from_s: 12, to_s: 14, mode: 'ramp', amount: OCT, to: OCT / 2 }, { from_s: 14, to_s: 16, mode: 'ramp', amount: OCT / 2, to: OCT }, { from_s: 16, to_s: DUR, mode: 'set', amount: OCT }] } as Op]
commitB(bendB, 'curve with bends')
const rB3 = await sB.render()
const bendBCents = 1200 * dev(rB3.nodes['oct']!.outputs['out'] as Float64Array, 0, 20, want)
const planB = buildRtPlan(sB.store.current.content, sB.store.registry, rB3, true)
const gB = new RtGraph(planB, 128), spkB = rB3.nodes['out']!.outputs['out'] as Float64Array
let worstB = 0
for (let i = 0; i + 128 <= spkB.length; i += 128) { gB.process(o, 128); for (let j = 0; j < 128; j++) worstB = Math.max(worstB, Math.abs(o[0]![j]! - Math.fround(spkB[i + j]!))) }
const withRamps = {
  nodes: Object.keys(sB.store.current.content.nodes).length, ops_to_build: opsBCount,
  build_8s_max_error_cents: +buildB.toFixed(2), fade_out_gain_at_29_30_31_s: [29, 30, 31].map(t => +gAt(t).toFixed(4)), fade_out_shape: 'straight line (ramp 1 → 0 over 28–32 s)',
  edit_build_to_12s: { ops: editB.length, values_changed: ['the ramp start'], max_error_cents_after: +buildB12.toFixed(2) },
  curve_with_3_segments: { nodes_added: 0, ops: bendB.length, max_error_cents: +bendBCents.toFixed(2) },
  realtime_vs_batch_max_diff: worstB,
}
sB.close()

console.log(JSON.stringify({
  piece: { seconds: DUR, control_hz: CR, nodes: Object.keys(s.store.current.content.nodes).length - segOps.filter(x => x.op === 'addNode').length, ops_to_build: buildOps },
  ramps: {
    build_8s_max_error_cents: +buildCents.toFixed(2), cutoff_at_8s_hz: +cutAt(8).toFixed(1), cutoff_at_12s_hz: +cutAt(12).toFixed(1), cutoff_at_16s_hz: +cutAt(16).toFixed(1),
    fade_in_4s_max_error: +fadeIn.toExponential(2),
    fade_out_from_28s: { level_db_at_28_5: dB(at(28.5)), level_db_at_29: dB(at(29)), level_db_at_30: dB(at(30)), seconds_to_minus_60_db: t60, shape: 'exponential (envelope release), not a straight line' },
  },
  edit_build_to_12s: { ops: editOps.length, values_changed: ['rBuild.attack_s', 'gBuild offset time range start'], max_error_cents_after: +build12.toFixed(2) },
  curve_with_3_segments: { nodes_added: segOps.filter(x => x.op === 'addNode').length, ops: segOps.length, max_error_cents: +bendCents.toFixed(2) },
  realtime_vs_batch_max_diff: worst,
  with_ramps: withRamps,
}, null, 1))
s.close()
