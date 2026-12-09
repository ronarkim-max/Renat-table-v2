/**
 * Creative trial 3 (a test case, not a product feature): a non-metric, 60 s ambient piece — a detuned
 * drone under a slow filter drift, sparse random bell pings with echoes, and a form whose size follows the
 * drone level, whose colour follows the filter drift and which swells on each ping. Then two edits during
 * playback (a new pitch set for the pings, a wider detune). Built with the current primitives only;
 * prints what it took and where the workarounds were, to see which missing expression this kind of piece
 * needs (the pulse trial asked for musical time; does this one?).
 *   node scripts/trials/drone-piece.ts <dir>
 */
import { Session } from '../../src/host/session.ts'
import { buildRtPlan } from '../../src/core/rtplan.ts'
import { RtGraph } from '../../src/core/rtgraph.ts'
import type { Op } from '../../src/core/types.ts'

const dir = process.argv[2] ?? 'trial-drone'
const s = Session.create(dir, 'drone', 'Drone trial')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const used = ['oscillator', 'noise', 'math', 'map_range', 'filter', 'delay', 'envelope', 'shaper', 'slew', 'to_audio', 'to_control', 'audio_out', 'sweep_tube', 'mesh_view', 'steps', 'mix']
const ops: Op[] = used.map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op)
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 11, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
let ek = 0
const edge = (a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: `e${ek++}`, from: { node: a, port: ap }, to: { node: b, port: bp } } })
const commit = (o: Op[], label: string) => { const h = s.store.current.head; const r = s.commit({ commandId: `t${h.revision}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label, ops: o }); if (!r.ok) throw new Error(`${label}: ${(r as any).message}`) }
const workaround: Record<string, string[]> = {}
const note = (what: string, ids: string[]) => { workaround[what] = ids }

ops.push({ op: 'setClock', rate_hz: 200, duration_s: 60, audio_hz: 48000 })
// drone: three detuned saws into one mixer → low-pass whose cutoff drifts slowly (smooth noise, ±1.5 octaves)
ops.push(node('d1', 'oscillator', { freq: 55, shape: 'saw', bandlimit: true }, 'audio'), node('d2', 'oscillator', { freq: 55.4, shape: 'saw', bandlimit: true }, 'audio'),
  node('d3', 'oscillator', { freq: 82.7, shape: 'saw', bandlimit: true }, 'audio'),
  node('dMix', 'mix', { g1: 0.3, g2: 0.3, g3: 0.2 }, 'audio'), edge('d1', 'out', 'dMix', 'in1'), edge('d2', 'out', 'dMix', 'in2'), edge('d3', 'out', 'dMix', 'in3'),
  node('drift', 'noise', { kind: 'smooth', rate: 0.08, amp: 1.5 }), node('driftA', 'to_audio'), edge('drift', 'out', 'driftA', 'in'),
  node('dLp', 'filter', { freq: 400, q: 1.2 }, 'audio'), edge('dMix', 'out', 'dLp', 'in'), edge('driftA', 'out', 'dLp', 'cutoff_mod'))
// random pings: white noise at the control rate, thresholded into a gate (about 1 sample in 600 = one ping per ~3 s)
ops.push(node('chance', 'noise', { kind: 'white', amp: 1 }), node('thr', 'math', { op: 'add', b: -0.9967 }), edge('chance', 'out', 'thr', 'a'),
  node('sharp', 'shaper', { mode: 'hard', drive: 1000 }), edge('thr', 'out', 'sharp', 'in'),
  node('gate01', 'map_range', { in_min: -1, in_max: 1, out_min: 0, out_max: 1 }), edge('sharp', 'out', 'gate01', 'in'),
  // a trigger is one control sample: hold it so the envelope sees a gate (slew up fast, down slow) — no sample & hold or trigger length
  node('hold', 'slew', { time_s: 0.002 }), edge('gate01', 'out', 'hold', 'in'))
note('random trigger with a probability (no comparator / chance gate)', ['chance', 'thr', 'sharp', 'gate01', 'hold'])
// ping pitch: a pentatonic list stepped by each ping (no sample & hold of a random value, so the order repeats)
ops.push(node('pitch', 'steps', { values: '440 523.25 587.33 659.25 783.99 880' }), edge('hold', 'out', 'pitch', 'clock'),
  node('pitchA', 'to_audio'), edge('pitch', 'value', 'pitchA', 'in'),
  node('bell', 'oscillator', { freq: 0, amp: 0.25 }, 'audio'), edge('pitchA', 'out', 'bell', 'freq_mod'),
  node('bEnv', 'envelope', { attack_s: 0.002, decay_s: 1.8, sustain: 0, release_s: 0.5 }), edge('hold', 'out', 'bEnv', 'gate'),
  node('bEnvA', 'to_audio'), edge('bEnv', 'out', 'bEnvA', 'in'), node('bVca', 'math', { op: 'mul' }, 'audio'), edge('bell', 'out', 'bVca', 'a'), edge('bEnvA', 'out', 'bVca', 'b'),
  node('echo', 'delay', { delay_s: 0.61, max_delay_s: 2, feedback: 0.55, mix: 0.45 }, 'audio'), edge('bVca', 'out', 'echo', 'in'))
note('random pitch per ping (no sample & hold): a stepped list instead, so pitches cycle in order', ['pitch'])
// out: drone + bells → gentle saturation → both channels
ops.push(node('out', 'mix', { g1: 1, g2: 0.7, gain: 0.8 }, 'audio'), edge('dLp', 'out', 'out', 'in1'), edge('echo', 'out', 'out', 'in2'),
  node('soft', 'shaper', { drive: 1.1 }, 'audio'), edge('out', 'out', 'soft', 'in'), node('spk', 'audio_out', { gain: 0.7 }), edge('soft', 'out', 'spk', 'left'), edge('soft', 'out', 'spk', 'right'))
// visual: size from the drone level, colour from the drift, a swell on every ping, a very slow turn
ops.push(node('dLevel', 'to_control', { mode: 'rms' }), edge('dLp', 'out', 'dLevel', 'in'), node('size', 'map_range', { in_min: 0, in_max: 0.3, out_min: 0.8, out_max: 1.3 }), edge('dLevel', 'out', 'size', 'in'),
  node('hueOf', 'map_range', { in_min: -1.5, in_max: 1.5, out_min: 0.55, out_max: 0.75 }), edge('drift', 'out', 'hueOf', 'in'),
  node('slowTurn', 'oscillator', { freq: 1 / 60, shape: 'saw', amp: 0.5, offset: 0.5 }),
  node('form', 'sweep_tube', { segments: 300, sides: 32, turns: 1.5 }), node('show', 'mesh_view', {}), edge('form', 'mesh', 'show', 'mesh'),
  edge('size', 'out', 'show', 'scale'), edge('hueOf', 'out', 'show', 'hue'), edge('bEnv', 'out', 'show', 'swell'), edge('slowTurn', 'out', 'show', 'turn'))
commit(ops, 'build drone piece')

const t0 = performance.now()
const r = await s.render()
const renderMs = performance.now() - t0
const failed = Object.entries(r.nodes).filter(([, n]) => n.status !== 'ok').map(([id, n]) => `${id}: ${n.error}`)
// pings: rising edges of the held gate; their spacing; the pitches they took
const hold = r.nodes['hold']!.outputs['out'] as Float64Array, pv = r.nodes['pitch']!.outputs['value'] as Float64Array
const pings: number[] = []
for (let i = 1; i < hold.length; i++) if (hold[i]! > 0.5 && hold[i - 1]! <= 0.5) pings.push(i / 200)
const gaps = pings.slice(1).map((t, i) => t - pings[i]!)
const spk = r.nodes['soft']!.outputs['out'] as Float64Array
let peak = 0, clip = 0
for (let i = 0; i < spk.length; i++) { const a = Math.abs(spk[i]!); if (a > peak) peak = a; if (a >= 1) clip++ }

const plan = buildRtPlan(s.store.current.content, s.store.registry, r, true)
const g = new RtGraph(plan, 128), blk = [new Float32Array(128), new Float32Array(128)]
const t1 = performance.now()
for (let i = 0; i < 48000 * 6; i += 128) g.process(blk, 128)
const rtPct = ((performance.now() - t1) / 6000) * 100
// edits during playback: a new pitch set (one parameter), then a wider detune (one parameter)
commit([{ op: 'setParam', node: 'pitch', param: 'values', value: '392 440 493.88 587.33 659.25' }], 'new ping pitches')
commit([{ op: 'setParam', node: 'd2', param: 'freq', value: 56.1 }], 'wider detune')
const g2 = new RtGraph(buildRtPlan(s.store.current.content, s.store.registry, await s.render(), true), 128)
const carried = g2.adopt(g)
const c = s.store.current.content
console.log(JSON.stringify({
  nodes: Object.keys(c.nodes).length, edges: Object.keys(c.edges).length, regions: 0,
  batch_render_ms: Math.round(renderMs), realtime_load_pct_48k: +rtPct.toFixed(1), failed,
  pings: { count: pings.length, first_s: pings.slice(0, 6), mean_gap_s: +(gaps.reduce((a, b) => a + b, 0) / Math.max(1, gaps.length)).toFixed(2), min_gap_s: +Math.min(...gaps).toFixed(3),
    pitches: pings.slice(0, 8).map(t => +pv[Math.round(t * 200) + 1]!.toFixed(2)) },
  out: { peak: +peak.toFixed(3), clipped_samples: clip },
  edit_during_playback: { carried, at_s: g.time_s },
  workarounds: Object.fromEntries(Object.entries(workaround).map(([k, v]) => [k, `${v.length} node(s): ${v.join(', ')}`])),
  history: s.store.history().undo.map(x => x.label),
}, null, 1))
s.close()
