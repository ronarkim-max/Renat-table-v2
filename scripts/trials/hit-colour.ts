/**
 * Trial 7 (a test case, not a product feature): a colour per hit. P2 trial 1 listed "change the colour on
 * every hit" as missing visual breadth. Now `steps` gives a value per hit as a signal, so: a 2 Hz clock →
 * `steps` (four hues) → mesh_view hue, and an envelope per hit → swell; plus the kick it belongs to. Reads
 * the live-view taps the audio thread publishes per 128-sample callback and checks when each new hue
 * becomes visible relative to the hit (the clock edge).
 *   node scripts/trials/hit-colour.ts <dir>
 */
import { Session } from '../../src/host/session.ts'
import { buildRtPlan } from '../../src/core/rtplan.ts'
import { RtGraph, TAP_HEADER, tapBufferSize } from '../../src/core/rtgraph.ts'
import type { Op } from '../../src/core/types.ts'

const s = Session.create(process.argv[2] ?? 'trial-hit', 'hit', 'Hit colour trial')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const ops: Op[] = ['oscillator', 'steps', 'envelope', 'to_audio', 'math', 'audio_out', 'sweep_tube', 'mesh_view'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op)
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
let k = 0
const edge = (a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: `e${k++}`, from: { node: a, port: ap }, to: { node: b, port: bp } } })
ops.push({ op: 'setClock', rate_hz: 200, duration_s: 4, audio_hz: 48000 },
  node('clk', 'oscillator', { freq: 2, shape: 'square', amp: 0.5, offset: 0.5 }), node('hue', 'steps', { values: '0.05 0.3 0.55 0.8' }), edge('clk', 'out', 'hue', 'clock'),
  node('env', 'envelope', { attack_s: 0.002, decay_s: 0.2, sustain: 0, release_s: 0.05 }), edge('clk', 'out', 'env', 'gate'),
  node('kick', 'oscillator', { freq: 55 }, 'audio'), node('envA', 'to_audio'), edge('env', 'out', 'envA', 'in'), node('vca', 'math', { op: 'mul' }, 'audio'), edge('kick', 'out', 'vca', 'a'), edge('envA', 'out', 'vca', 'b'),
  node('spk', 'audio_out', { gain: 0.5 }), edge('vca', 'out', 'spk', 'left'),
  node('form', 'sweep_tube', { segments: 200, sides: 24 }), node('show', 'mesh_view', {}), edge('form', 'mesh', 'show', 'mesh'), edge('hue', 'value', 'show', 'hue'), edge('env', 'out', 'show', 'swell'))
const h = s.store.current.head
const r0 = s.commit({ commandId: 'a', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'hit colour', ops })
if (!r0.ok) throw new Error((r0 as any).message)
const r = await s.render()
const plan = buildRtPlan(s.store.current.content, s.store.registry, r, true)
const taps = plan.taps ?? []
const hi = taps.findIndex(t => t.view === 'show' && t.input === 'hue'), si = taps.findIndex(t => t.view === 'show' && t.input === 'swell')
const g = new RtGraph(plan, 128), buf = new Float64Array(tapBufferSize(taps.length)); g.setTapBuffer(buf)
const blk = [new Float32Array(128), new Float32Array(128)]
const changes: { t_s: number; hue: number; swell: number }[] = []
let prev = NaN
for (let i = 0; i < 48000 * 4; i += 128) {
  g.process(blk, 128)
  const v = buf[TAP_HEADER + hi]!, sw = buf[TAP_HEADER + si]!
  if (v !== prev) { changes.push({ t_s: +((i + 128) / 48000).toFixed(4), hue: +v.toFixed(2), swell: +sw.toFixed(2) }); prev = v }
}
// hits: rising edges of the clock (control samples at 200 Hz)
const clk = r.nodes['clk']!.outputs['out'] as Float64Array
const hits: number[] = []
for (let i = 1; i < clk.length; i++) if (clk[i]! > 0.5 && clk[i - 1]! <= 0.5) hits.push(i / 200)
const lag = changes.slice(1).map((c, i) => hits[i] === undefined ? null : +((c.t_s - hits[i]!) * 1000).toFixed(2))
console.log(JSON.stringify({ hits: hits.slice(0, 8), hue_changes: changes.slice(0, 9), lag_after_hit_ms: lag.slice(0, 8), max_lag_ms: Math.max(...lag.filter((x): x is number => x !== null)) }, null, 1))
s.close()
