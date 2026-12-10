/**
 * Trial 18 (a test case, not a product feature): the audience plays the drone. A low saw drone through a
 * low-pass filter; a take marked live (take 0.1.2 `live`) is the room: its level, held and let fall (`slew`),
 * opens the filter and swells the form on screen. The audience's sound itself is not sent to the speakers; it
 * only shapes the piece. The take's recording is a rehearsal (claps), so the piece renders and replays without
 * anyone in the room.
 * Asks:
 *   1. Cost: commands and nodes for "the room opens the drone and swells the form".
 *   2. Reproducible: without a live input the realtime graph plays exactly the batch render (the rehearsal).
 *   3. Live: with a live input (synthetic claps, then silence) the drone gets brighter while the room is loud
 *      and settles back after; the view's swell follows the same level.
 *   4. Edit: how long the room's sound lingers is one value (`fall_s`); the brightness decays faster.
 *   node scripts/trials/audience.ts <dir>
 */
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Session } from '../../src/host/session.ts'
import { RtGraph, TAP_HEADER, tapBufferSize } from '../../src/core/rtgraph.ts'
import { buildRtPlan } from '../../src/core/rtplan.ts'
import type { Op } from '../../src/core/types.ts'

const CR = 200, AR = 48000, DUR = 6
const dir = process.argv[2] ?? 'trial-audience'
const s = Session.create(dir, 'audience', 'Audience trial')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
let k = 0, n = 0
const edge = (a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: `e${k++}`, from: { node: a, port: ap }, to: { node: b, port: bp } } })
const commit = (ops: Op[], label: string) => { const h = s.store.current.head; const r = s.commit({ commandId: `c${n++}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label, ops }) as any; if (!r.ok) throw new Error(r.message); return ops.length }

// the rehearsal: claps (short noise bursts) twice a second for 2 s, then a quiet room
let seed = 7
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 * 2 - 1 }
const claps = (secs: number, until: number) => Array.from({ length: Math.round(secs * AR) }, (_, i) => {
  const t = i / AR, ph = t % 0.5
  return t < until && ph < 0.03 ? 0.8 * rnd() * Math.exp(-ph / 0.008) : 0
})
const rehearsal = claps(DUR, 2)
const bytes = Buffer.from(new Float32Array(rehearsal).buffer), asset = createHash('sha256').update(bytes).digest('hex')
mkdirSync(join(dir, 'assets'), { recursive: true }); writeFileSync(join(dir, 'assets', `${asset}.f32`), bytes)

const ops: Op[] = [...['take', 'to_control', 'slew', 'map_range', 'to_audio', 'oscillator', 'mix', 'filter', 'audio_out', 'sweep_tube', 'mesh_view'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
  { op: 'setClock', rate_hz: CR, duration_s: DUR, audio_hz: AR } as Op,
  // the drone
  node('d1', 'oscillator', { freq: 55, shape: 'saw', bandlimit: true }, 'audio'), node('d2', 'oscillator', { freq: 82.5, shape: 'saw', bandlimit: true }, 'audio'),
  node('dm', 'mix', { g1: 0.4, g2: 0.3 }, 'audio'), edge('d1', 'out', 'dm', 'in1'), edge('d2', 'out', 'dm', 'in2'),
  node('lp', 'filter', { freq: 180, q: 1.5 }, 'audio'), edge('dm', 'out', 'lp', 'in'),
  node('spk', 'audio_out', { gain: 0.8 }), edge('lp', 'out', 'spk', 'left'), edge('lp', 'out', 'spk', 'right'),
  // the room: its level, held and let fall, opens the filter (0..4 octaves) and swells the form
  node('room', 'take', { asset, rate_hz: AR, live: 1 }, 'audio'),
  node('level', 'to_control', { mode: 'peak' }), edge('room', 'out', 'level', 'in'),
  node('linger', 'slew', { time_s: 0.005, fall_s: 0.6 }), edge('level', 'out', 'linger', 'in'),
  node('oct', 'map_range', { in_min: 0, in_max: 0.8, out_min: 0, out_max: 4 }), edge('linger', 'out', 'oct', 'in'),
  node('octA', 'to_audio'), edge('oct', 'out', 'octA', 'in'), edge('octA', 'out', 'lp', 'cutoff_mod'),
  node('form', 'sweep_tube', { segments: 200, sides: 24 }), node('show', 'mesh_view', {}), edge('form', 'mesh', 'show', 'mesh'), edge('linger', 'out', 'show', 'swell')]
const cmds = commit(ops, 'audience drone')
const nodes = Object.keys(s.store.current.content.nodes).length

const r = await s.render()
const batch = r.nodes['lp']!.outputs['out'] as Float64Array
const plan = buildRtPlan(s.store.current.content, s.store.registry, r, false)
// brightness of a stretch: RMS of the first difference over RMS (higher = more high partials)
const bright = (x: ArrayLike<number>, a: number, b: number) => { let e = 0, d = 0; for (let i = a + 1; i < b; i++) { e += x[i]! ** 2; d += (x[i]! - x[i - 1]!) ** 2 } return Math.sqrt(d / Math.max(e, 1e-30)) }
const run = (p: typeof plan, live: ((i: number) => number) | null, secs: number) => {
  const g = new RtGraph(p, 128), L = new Float32Array(128), R = new Float32Array(128), out = new Float64Array(Math.round(secs * AR)), swell: number[] = []
  const tb = new Float64Array(tapBufferSize(p.taps?.length ?? 0)); g.setTapBuffer(tb)
  const si = (p.taps ?? []).findIndex(t => t.view === 'show' && t.input === 'swell'), mic = new Float32Array(128)
  for (let i = 0; i + 128 <= out.length; i += 128) {
    if (live) { for (let j = 0; j < 128; j++) mic[j] = live(i + j); g.setLiveInput(mic) } else g.setLiveInput(null)
    g.process([L, R], 128); for (let j = 0; j < 128; j++) out[i + j] = L[j]! / 0.8
    if (si >= 0 && (i / 128) % 75 === 0) swell.push(+tb[TAP_HEADER + si]!.toFixed(3))
  }
  return { out, swell }
}
// 2. reproducible: no live input = the batch render
const rep = run(plan, null, DUR)
let worst = 0; for (let i = 0; i < rep.out.length; i++) worst = Math.max(worst, Math.abs(rep.out[i]! - batch[i]!))
// 3. live: claps for the first second and a half (a different pattern from the rehearsal), then silence
const audience = claps(DUR, 1.5).map((x, i) => 0.6 * x * (i % 3 === 0 ? 1 : 0.7))
const live = run(plan, i => audience[i] ?? 0, DUR)
const sec = (x: Float64Array, a: number, b: number) => +bright(x, Math.round(a * AR), Math.round(b * AR)).toFixed(4)
const loud = sec(live.out, 0.5, 1.5), after = sec(live.out, 4, 6), quiet = sec(run(plan, () => 0, DUR).out, 0.5, 1.5)
// 4. edit: the room lingers 0.15 s instead of 0.6 s (one value)
commit([{ op: 'setParam', node: 'linger', param: 'fall_s', value: 0.15 }], 'shorter linger')
const r2 = await s.render(), plan2 = buildRtPlan(s.store.current.content, s.store.registry, r2, false)
const live2 = run(plan2, i => audience[i] ?? 0, DUR)
// how long after the last clap (1.5 s) the brightness is back within 10 % of the quiet room
const settle = (x: Float64Array) => { for (let t = 1.5; t < DUR - 0.1; t += 0.05) if (bright(x, Math.round(t * AR), Math.round((t + 0.1) * AR)) < quiet * 1.1) return +(t - 1.5).toFixed(2); return null }
console.log(JSON.stringify({
  trial: 18, commands: 1, ops: cmds, nodes,
  reproducible: { worst_abs_diff_rt_vs_batch: worst },
  live: { brightness_quiet_room: quiet, brightness_while_clapping: loud, brightness_after: after, view_swell_every_200ms: live.swell.slice(0, 20), live_inputs: plan.live_inputs },
  edit: { fall_s: [0.6, 0.15], settles_after_last_clap_s: [settle(live.out), settle(live2.out)] },
}, null, 1))
s.close()
