/**
 * Creative trial (a test case, not a product feature): build an 8-bar 120 BPM pulse piece with only the
 * current primitives — kick (pitch-dropping sine), hi-hat (enveloped noise), a 4-note bass line, a form
 * that swells with the kick and turns with the bass — then edit the bass line during playback.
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
let ops: Op[] = ['oscillator', 'noise', 'math', 'filter', 'envelope', 'shaper', 'to_audio', 'to_control', 'audio_out', 'sweep_tube', 'mesh_view', 'map_range']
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
// bass: saw → low-pass; the 4-note line is written as time ranges on the saw's frequency (no step sequencer)
ops.push(node('bOsc', 'oscillator', { freq: 55, shape: 'saw', bandlimit: true, amp: 0.35 }, 'audio'), node('bLp', 'filter', { freq: 600, q: 2 }, 'audio'), edge('bOsc', 'out', 'bLp', 'in'))
// mix: Math has two inputs, so three voices need two adders
ops.push(node('mix1', 'math', { op: 'add' }, 'audio'), edge('kVca', 'out', 'mix1', 'a'), edge('hVca', 'out', 'mix1', 'b'),
  node('mix2', 'math', { op: 'add' }, 'audio'), edge('mix1', 'out', 'mix2', 'a'), edge('bLp', 'out', 'mix2', 'b'),
  node('soft', 'shaper', { drive: 1.2 }, 'audio'), edge('mix2', 'out', 'soft', 'in'), node('spk', 'audio_out', { gain: 0.5 }), edge('soft', 'out', 'spk', 'left'), edge('soft', 'out', 'spk', 'right'))
// visual: the form swells with the kick, turns with ... (the bass pitch is a parameter, not a signal: use the beat instead)
ops.push(node('kLevel', 'to_control', { mode: 'rms' }), edge('kVca', 'out', 'kLevel', 'in'), node('swellAmt', 'math', { op: 'mul', b: 0.4 }), edge('kLevel', 'out', 'swellAmt', 'a'),
  node('turnClock', 'oscillator', { freq: 0.0625, shape: 'saw', amp: 0.5, offset: 0.5 }), // one turn per 8 s
  node('form', 'sweep_tube', { segments: 400, sides: 24, turns: 3 }), node('show', 'mesh_view', {}), edge('form', 'mesh', 'show', 'mesh'), edge('swellAmt', 'out', 'show', 'swell'), edge('turnClock', 'out', 'show', 'turn'))
commit(ops, 'build pulse piece')
const line = [55, 65.41, 73.42, 49] // A1 C2 D2 G1, one per bar, repeated
const bassRegions = (notes: number[]) => Array.from({ length: 8 }, (_, bar) => ({ from_s: bar * 2, to_s: bar * 2 + 2, mode: 'set' as const, amount: notes[bar % notes.length]! }))
commit([{ op: 'setRegions', node: 'bOsc', param: 'freq', regions: bassRegions(line) }], 'bass line as time ranges')
const t0 = performance.now()
const r = await s.render()
const renderMs = performance.now() - t0
const failed = Object.entries(r.nodes).filter(([, n]) => n.status !== 'ok')
const plan = buildRtPlan(s.store.current.content, s.store.registry, r, true)
const g = new RtGraph(plan, 128), blk = [new Float32Array(128), new Float32Array(128)]
const t1 = performance.now()
for (let i = 0; i < 48000 * 4; i += 128) g.process(blk, 128)
const rtPct = ((performance.now() - t1) / 4000) * 100
// edit during playback: a new bass line, continued from the running graph at a bar boundary (2 s)
commit([{ op: 'setRegions', node: 'bOsc', param: 'freq', regions: bassRegions([55, 82.41, 73.42, 61.74]) }], 'new bass line')
const plan2 = buildRtPlan(s.store.current.content, s.store.registry, await s.render(), true)
const g2 = new RtGraph(plan2, 128)
const carried = g2.adopt(g)
const c = s.store.current.content
console.log(JSON.stringify({
  nodes: Object.keys(c.nodes).length, edges: Object.keys(c.edges).length, regions: c.nodes['bOsc']!.regions!['freq']!.length,
  batch_render_ms: Math.round(renderMs), realtime_load_pct_48k: +rtPct.toFixed(1), failed: failed.map(([id, n]) => `${id}: ${n.error}`),
  edit_during_playback: { carried, at_s: g.time_s },
  history: s.store.history().undo.map(x => x.label),
}, null, 1))
s.close()
