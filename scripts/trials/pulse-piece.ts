/**
 * Creative trial (a test case, not a product feature): build an 8-bar 120 BPM pulse piece with only the
 * current primitives — kick (pitch-dropping sine), hi-hat (enveloped noise), a 4-note bass line, a form
 * that swells with the kick and turns with the bass — then edit the bass line during playback.
 * Trial 2: the bass line is a `steps` sequencer clocked once per bar; its value is a signal, so it also
 * turns the form (trial 1 wrote the line as 8 time ranges and turned the form from a separate clock).
 * The voices meet in one `mix` node with a gain per voice (trial 1 chained two adders).
 * Prints what it took (nodes, edges, regions) and the realtime load, to find missing expression.
 *   node scripts/trials/pulse-piece.ts <dir>
 */
import { Session } from '../../src/host/session.ts'
import { buildRtPlan } from '../../src/core/rtplan.ts'
import { RtGraph } from '../../src/core/rtgraph.ts'
import type { Op } from '../../src/core/types.ts'

const dir = process.argv[2] ?? 'trial-pulse'
const s = Session.create(dir, 'pulse', 'Pulse trial')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
let ops: Op[] = ['oscillator', 'noise', 'math', 'filter', 'envelope', 'shaper', 'to_audio', 'to_control', 'audio_out', 'sweep_tube', 'mesh_view', 'map_range', 'steps', 'mix']
  .map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op)
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 3, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
let ek = 0
const edge = (a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: `e${ek++}`, from: { node: a, port: ap }, to: { node: b, port: bp } } })
const commit = (o: Op[], label: string) => { const h = s.store.current.head; const r = s.commit({ commandId: `t${h.revision}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label, ops: o }); if (!r.ok) throw new Error(`${label}: ${(r as any).message}`) }
ops.push({ op: 'setClock', rate_hz: 200, duration_s: 16, audio_hz: 48000 }) // 8 bars of 4/4 at 120 BPM = 16 s
// clock pulses: quarter notes (2 Hz) for the kick, eighths (4 Hz) for the hat — a square wave as a gate
ops.push(node('beat', 'oscillator', { freq: 2, shape: 'square', amp: 0.5, offset: 0.5 }), node('eighth', 'oscillator', { freq: 4, shape: 'square', amp: 0.5, offset: 0.5, phase: 0.5 }))
// kick: envelope → pitch drop on a sine, and → amplitude
ops.push(node('kEnv', 'envelope', { attack_s: 0.001, decay_s: 0.18, sustain: 0, release_s: 0.05 }), edge('beat', 'out', 'kEnv', 'gate'),
  node('kPitch', 'math', { op: 'mul', b: 120 }), edge('kEnv', 'out', 'kPitch', 'a'), node('kPitchA', 'to_audio'), edge('kPitch', 'out', 'kPitchA', 'in'),
  node('kOsc', 'oscillator', { freq: 45, amp: 0.9 }, 'audio'), edge('kPitchA', 'out', 'kOsc', 'freq_mod'),
  node('kAmpA', 'to_audio'), edge('kEnv', 'out', 'kAmpA', 'in'), node('kVca', 'math', { op: 'mul' }, 'audio'), edge('kOsc', 'out', 'kVca', 'a'), edge('kAmpA', 'out', 'kVca', 'b'))
// hat: white noise → high-pass → short envelope
ops.push(node('hEnv', 'envelope', { attack_s: 0.001, decay_s: 0.04, sustain: 0, release_s: 0.02 }), edge('eighth', 'out', 'hEnv', 'gate'),
  node('hNoise', 'noise', { kind: 'white', amp: 0.3 }, 'audio'), node('hHp', 'filter', { type: 'highpass', freq: 7000, q: 0.7 }, 'audio'), edge('hNoise', 'out', 'hHp', 'in'),
  node('hAmpA', 'to_audio'), edge('hEnv', 'out', 'hAmpA', 'in'), node('hVca', 'math', { op: 'mul' }, 'audio'), edge('hHp', 'out', 'hVca', 'a'), edge('hAmpA', 'out', 'hVca', 'b'))
// bass: a step sequencer clocked once per bar (0.5 Hz) → its value drives the saw's frequency → low-pass
const line = '55 65.41 73.42 49' // A1 C2 D2 G1, one per bar, repeated
ops.push(node('bar', 'oscillator', { freq: 0.5, shape: 'square', amp: 0.5, offset: 0.5 }), node('bSeq', 'steps', { values: line }), edge('bar', 'out', 'bSeq', 'clock'),
  node('bFreqA', 'to_audio'), edge('bSeq', 'value', 'bFreqA', 'in'),
  node('bOsc', 'oscillator', { freq: 0, shape: 'saw', bandlimit: true, amp: 0.35 }, 'audio'), edge('bFreqA', 'out', 'bOsc', 'freq_mod'),
  node('bLp', 'filter', { freq: 600, q: 2 }, 'audio'), edge('bOsc', 'out', 'bLp', 'in'))
// mix: one mixer, a gain per voice (trial 1 chained two two-input adders)
ops.push(node('mix', 'mix', { g1: 1, g2: 0.8, g3: 1 }, 'audio'), edge('kVca', 'out', 'mix', 'in1'), edge('hVca', 'out', 'mix', 'in2'), edge('bLp', 'out', 'mix', 'in3'),
  node('soft', 'shaper', { drive: 1.2 }, 'audio'), edge('mix', 'out', 'soft', 'in'), node('spk', 'audio_out', { gain: 0.5 }), edge('soft', 'out', 'spk', 'left'), edge('soft', 'out', 'spk', 'right'))
// visual: the form swells with the kick and turns with the bass pitch (49..73 Hz → 0..1 turn)
ops.push(node('kLevel', 'to_control', { mode: 'rms' }), edge('kVca', 'out', 'kLevel', 'in'), node('swellAmt', 'math', { op: 'mul', b: 0.4 }), edge('kLevel', 'out', 'swellAmt', 'a'),
  node('turnBass', 'map_range', { in_min: 49, in_max: 73.42, out_min: 0, out_max: 1 }), edge('bSeq', 'value', 'turnBass', 'in'),
  node('form', 'sweep_tube', { segments: 400, sides: 24, turns: 3 }), node('show', 'mesh_view', {}), edge('form', 'mesh', 'show', 'mesh'), edge('swellAmt', 'out', 'show', 'swell'), edge('turnBass', 'out', 'show', 'turn'))
commit(ops, 'build pulse piece')
const t0 = performance.now()
const r = await s.render()
const renderMs = performance.now() - t0
const bv = r.nodes['bSeq']!.outputs['value'] as Float64Array
const barNotes = Array.from({ length: 8 }, (_, bar) => +bv[Math.round((bar * 2 + 1) * 200)]!.toFixed(2)) // mid-bar, control rate 200 Hz
const failed = Object.entries(r.nodes).filter(([, n]) => n.status !== 'ok')
const plan = buildRtPlan(s.store.current.content, s.store.registry, r, true)
const g = new RtGraph(plan, 128), blk = [new Float32Array(128), new Float32Array(128)]
const t1 = performance.now()
for (let i = 0; i < 48000 * 4; i += 128) g.process(blk, 128)
const rtPct = ((performance.now() - t1) / 4000) * 100
// edit during playback: a new bass line (one parameter), continued from the running graph
commit([{ op: 'setParam', node: 'bSeq', param: 'values', value: '55 82.41 73.42 61.74' }], 'new bass line')
const plan2 = buildRtPlan(s.store.current.content, s.store.registry, await s.render(), true)
const g2 = new RtGraph(plan2, 128)
const carried = g2.adopt(g)
for (let i = 0; i < 48000 * 4; i += 128) g2.process(blk, 128) // two more bars on the new line
const k2 = (g2 as any).n.find((x: any) => x.plan.id === 'bSeq').k
const c = s.store.current.content
console.log(JSON.stringify({
  nodes: Object.keys(c.nodes).length, edges: Object.keys(c.edges).length, bass_line: c.nodes['bSeq']!.params['values'],
  bass_per_bar: barNotes, after_edit: { at_s: g.time_s, then_s: g2.time_s, step: k2.idx, value: k2.vals[k2.idx] },
  batch_render_ms: Math.round(renderMs), realtime_load_pct_48k: +rtPct.toFixed(1), failed: failed.map(([id, n]) => `${id}: ${n.error}`),
  edit_during_playback: { carried, at_s: g.time_s },
  history: s.store.history().undo.map(x => x.label),
}, null, 1))
s.close()
