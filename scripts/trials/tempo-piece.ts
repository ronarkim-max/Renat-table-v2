/**
 * Creative trial 4 (a test case, not a product feature): is musical time a document-format change, or
 * can tempo be a signal? A 16-bar piece whose tempo rises from 100 to 140 BPM, with a swung hi-hat and
 * a bass line, where every clock takes its rate from ONE tempo signal (beats per second) through
 * oscillator freq_mod: kick = 1 × tempo, hat grid = 3 × tempo (triplet eighths; swing = a `steps`
 * pattern "1 - 1" so the hat plays long-short), bar clock = tempo / 4 for the bass. Measures how far the
 * beats land from where the tempo integral says they should, whether the clocks stay in phase with each
 * other, and what a tempo change costs (how many edits).
 *   node scripts/trials/tempo-piece.ts <dir>
 */
import { Session } from '../../src/host/session.ts'
import { buildRtPlan } from '../../src/core/rtplan.ts'
import { RtGraph } from '../../src/core/rtgraph.ts'
import type { Op } from '../../src/core/types.ts'

const dir = process.argv[2] ?? 'trial-tempo'
const s = Session.create(dir, 'tempo', 'Tempo trial')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const used = ['oscillator', 'noise', 'math', 'filter', 'envelope', 'to_audio', 'audio_out', 'steps', 'mix', 'shaper']
const ops: Op[] = used.map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op)
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 2, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
let ek = 0
const edge = (a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: `e${ek++}`, from: { node: a, port: ap }, to: { node: b, port: bp } } })
const commit = (o: Op[], label: string) => { const h = s.store.current.head; const r = s.commit({ commandId: `t${h.revision}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label, ops: o }); if (!r.ok) throw new Error(`${label}: ${(r as any).message}`) }

const RATE = 1000, DUR = 40 // control rate (Hz), seconds — 16 bars from 100 to 140 BPM take ~34 s
ops.push({ op: 'setClock', rate_hz: RATE, duration_s: DUR, audio_hz: 48000 })
// the tempo, in beats per second: 100/60 at the start, rising linearly to 140/60 over 34 s, then held.
// one saw from 0 to 1 over 68 s, scaled → (100 + 40·t/34)/60 for t < 34 s (map_range clamps: after 34 s it holds)
ops.push(node('ramp', 'oscillator', { freq: 1 / 68, shape: 'saw', amp: 0.5, offset: 0.5 }),
  node('tempo', 'map_range', { in_min: 0, in_max: 0.5, out_min: 100 / 60, out_max: 140 / 60 }), edge('ramp', 'out', 'tempo', 'in'))
// clocks: oscillators at freq 0, freq_mod = k × tempo — they integrate the same signal so they stay in phase
const clock = (id: string, k: number) => [node(`${id}K`, 'math', { op: 'mul', b: k }), edge('tempo', 'out', `${id}K`, 'a'),
  node(id, 'oscillator', { freq: 0, shape: 'square', amp: 0.5, offset: 0.5 }), edge(`${id}K`, 'out', id, 'freq_mod')]
ops.push(...clock('beat', 1), ...clock('grid', 3), ...clock('bar', 0.25))
// kick on the beat
ops.push(node('kEnv', 'envelope', { attack_s: 0.001, decay_s: 0.15, sustain: 0, release_s: 0.05 }), edge('beat', 'out', 'kEnv', 'gate'),
  node('kPitch', 'math', { op: 'mul', b: 110 }), edge('kEnv', 'out', 'kPitch', 'a'), node('kPitchA', 'to_audio'), edge('kPitch', 'out', 'kPitchA', 'in'),
  node('kOsc', 'oscillator', { freq: 45, amp: 0.9 }, 'audio'), edge('kPitchA', 'out', 'kOsc', 'freq_mod'),
  node('kAmpA', 'to_audio'), edge('kEnv', 'out', 'kAmpA', 'in'), node('kVca', 'math', { op: 'mul' }, 'audio'), edge('kOsc', 'out', 'kVca', 'a'), edge('kAmpA', 'out', 'kVca', 'b'))
// swung hat: on the triplet grid, pattern "on - on" = long-short eighths
ops.push(node('swing', 'steps', { values: '1 - 1' }), edge('grid', 'out', 'swing', 'clock'),
  node('hEnv', 'envelope', { attack_s: 0.001, decay_s: 0.03, sustain: 0, release_s: 0.02 }), edge('swing', 'gate', 'hEnv', 'gate'),
  node('hNoise', 'noise', { kind: 'white', amp: 0.25 }, 'audio'), node('hHp', 'filter', { type: 'highpass', freq: 7000, q: 0.7 }, 'audio'), edge('hNoise', 'out', 'hHp', 'in'),
  node('hAmpA', 'to_audio'), edge('hEnv', 'out', 'hAmpA', 'in'), node('hVca', 'math', { op: 'mul' }, 'audio'), edge('hHp', 'out', 'hVca', 'a'), edge('hAmpA', 'out', 'hVca', 'b'))
// bass: one note per bar from the bar clock
ops.push(node('bSeq', 'steps', { values: '55 65.41 73.42 49' }), edge('bar', 'out', 'bSeq', 'clock'), node('bFreqA', 'to_audio'), edge('bSeq', 'value', 'bFreqA', 'in'),
  node('bOsc', 'oscillator', { freq: 0, shape: 'saw', bandlimit: true, amp: 0.3 }, 'audio'), edge('bFreqA', 'out', 'bOsc', 'freq_mod'),
  node('bLp', 'filter', { freq: 500, q: 2 }, 'audio'), edge('bOsc', 'out', 'bLp', 'in'))
ops.push(node('mix', 'mix', { g1: 1, g2: 0.8, g3: 1, gain: 0.7 }, 'audio'), edge('kVca', 'out', 'mix', 'in1'), edge('hVca', 'out', 'mix', 'in2'), edge('bLp', 'out', 'mix', 'in3'),
  node('soft', 'shaper', { drive: 1.2 }, 'audio'), edge('mix', 'out', 'soft', 'in'), node('spk', 'audio_out', { gain: 0.6 }), edge('soft', 'out', 'spk', 'left'), edge('soft', 'out', 'spk', 'right'))
ops.unshift({ op: 'pinModule', pin: s.store.registry.pinOf(H('map_range')) })
commit(ops, 'build tempo piece')

const t0 = performance.now()
const r = await s.render()
const renderMs = performance.now() - t0
const failed = Object.entries(r.nodes).filter(([, n]) => n.status !== 'ok').map(([id, n]) => `${id}: ${n.error}`)
const rises = (id: string, port = 'out') => { const x = r.nodes[id]!.outputs[port] as Float64Array, t: number[] = []; for (let i = 0; i < x.length; i++) if (x[i]! > 0.5 && (i === 0 || x[i - 1]! <= 0.5)) t.push(i / RATE); return t }
// where beat n should be: the time the tempo integral reaches n (beats counted from 0 at t = 0)
const tempoAt = (t: number) => (100 + 40 * Math.min(t, 34) / 34) / 60
const ideal: number[] = []
{ let acc = 0, n = 0; const dt = 1e-5; for (let t = 0; t < DUR; t += dt) { if (acc >= n - 1e-12) { ideal.push(t); n++ } acc += tempoAt(t + dt / 2) * dt } }
const beats = rises('beat'), grid = rises('grid'), bars = rises('bar')
const err = beats.map((t, i) => Math.abs(t - ideal[i]!))
// phase between clocks: every 3rd grid edge and every 4th beat edge should coincide with a beat / bar
const gridOff = beats.map((t, i) => Math.abs((grid[3 * i] ?? NaN) - t)).filter(Number.isFinite)
const barOff = bars.map((t, i) => Math.abs((beats[4 * i] ?? NaN) - t)).filter(Number.isFinite)
const hat = rises('swing', 'gate')
const bpmEnd = 60 / (beats.at(-1)! - beats.at(-2)!), bpmStart = 60 / (beats[1]! - beats[0]!)

const plan = buildRtPlan(s.store.current.content, s.store.registry, r, true)
const g = new RtGraph(plan, 128), blk = [new Float32Array(128), new Float32Array(128)]
const t1 = performance.now()
for (let i = 0; i < 48000 * 6; i += 128) g.process(blk, 128)
const rtPct = ((performance.now() - t1) / 6000) * 100
// a tempo change: the whole piece 10 % faster is one edit (the tempo map's output range)
commit([{ op: 'setParam', node: 'tempo', param: 'out_min', value: 110 / 60 }, { op: 'setParam', node: 'tempo', param: 'out_max', value: 154 / 60 }], 'whole piece 10 % faster')
const c = s.store.current.content
console.log(JSON.stringify({
  nodes: Object.keys(c.nodes).length, edges: Object.keys(c.edges).length, control_hz: RATE,
  batch_render_ms: Math.round(renderMs), realtime_load_pct_48k: +rtPct.toFixed(1), failed,
  beats: { count: beats.length, bpm_first: +bpmStart.toFixed(2), bpm_last: +bpmEnd.toFixed(2),
    max_err_vs_tempo_integral_ms: +(Math.max(...err) * 1000).toFixed(2), mean_err_ms: +(err.reduce((a, b) => a + b, 0) / err.length * 1000).toFixed(2) },
  phase: { grid_vs_beat_max_ms: +(Math.max(...gridOff) * 1000).toFixed(2), bar_vs_beat_max_ms: +(Math.max(...barOff) * 1000).toFixed(2) },
  swing: { hats: hat.length, first_gaps_ms: hat.slice(1, 7).map((t, i) => Math.round((t - hat[i]!) * 1000)) },
  tempo_change: { edits: 1, ops: 2, note: 'one command changes the tempo of every clock' },
  history: s.store.history().undo.map(x => x.label),
}, null, 1))
s.close()
