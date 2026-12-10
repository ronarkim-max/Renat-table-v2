/**
 * Trial 19 (a test case, not a product feature): the audience shakes the bowl. Points of a small form rest in a
 * bowl (`points_motion`, a solid, bounce); the room's level (a take marked live → peak → a short hold) lifts
 * them out of it; each new contact as they fall back strikes a noise burst. The rehearsal is a quiet room, so the rendered piece
 * settles and falls silent. While the live input is on, the host steps the motion as the room's level comes
 * (Session.liveMotion) and the collisions it answers replace the rendered ones in the audio thread.
 * Asks:
 *   1. Cost: commands and nodes.
 *   2. Without the audience (the rendered piece): the points settle, the collisions stop.
 *   3. With the audience: the same motion stepped live, fed claps, collides again while the room is loud, and
 *      the live run equals the batch run where the signals are the same (before the first clap).
 *   4. Host cost of a live step at this size (the time a frame's steps take).
 *   node scripts/trials/audience-bowl.ts <dir>     (needs the Rust engine)
 */
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Session } from '../../src/host/session.ts'
import { buildRtPlan } from '../../src/core/rtplan.ts'
import { motionSignals } from '../../src/core/engine.ts'
import type { Op } from '../../src/core/types.ts'

const CR = 200, AR = 48000, DUR = 6, HZ = 240
const dir = process.argv[2] ?? 'trial-audience-bowl'
const s = Session.create(dir, 'bowl', 'Audience bowl')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
let k = 0
const edge = (a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: `e${k++}`, from: { node: a, port: ap }, to: { node: b, port: bp } } })
// the rehearsal: a quiet room
const quiet = new Float32Array(DUR * AR), bytes = Buffer.from(quiet.buffer), asset = createHash('sha256').update(bytes).digest('hex')
mkdirSync(join(dir, 'assets'), { recursive: true }); writeFileSync(join(dir, 'assets', `${asset}.f32`), bytes)
const ops: Op[] = [...['take', 'to_control', 'slew', 'map_range', 'sweep_tube', 'points_motion', 'envelope', 'to_audio', 'noise', 'math', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
  { op: 'setClock', rate_hz: CR, duration_s: DUR, audio_hz: AR } as Op,
  node('room', 'take', { asset, rate_hz: AR, live: 1 }, 'audio'), node('level', 'to_control', { mode: 'peak' }), edge('room', 'out', 'level', 'in'),
  node('hold', 'slew', { time_s: 0.005, fall_s: 0.15 }), edge('level', 'out', 'hold', 'in'),
  node('push', 'map_range', { in_min: 0, in_max: 1.2, out_min: 0, out_max: 12 }), edge('hold', 'out', 'push', 'in'),
  node('form', 'sweep_tube', { segments: 12, sides: 8, radius: 0.5, turns: 1, height: 0.6, tube: 0.12, depth: 0 }),
  node('pts', 'points_motion', { motion: 'vec3(0.0, 0.0, -9.8 + s1 * 1.6)', solid: 'p.z + 0.6 - 0.8 * (p.x * p.x + p.y * p.y)', bounce: 0.5, friction: 0.05, damping: 0.6, motion_hz: HZ }),
  edge('form', 'mesh', 'pts', 'mesh'), edge('push', 'out', 'pts', 's1'),
  node('env', 'envelope', { attack_s: 0.001, decay_s: 0.03, sustain: 0, release_s: 0.01 }), edge('pts', 'hits', 'env', 'gate'),
  node('envA', 'to_audio'), edge('env', 'out', 'envA', 'in'), node('nz', 'noise', { kind: 'white' }, 'audio'),
  node('burst', 'math', { op: 'mul' }, 'audio'), edge('nz', 'out', 'burst', 'a'), edge('envA', 'out', 'burst', 'b'),
  node('spk', 'audio_out', { gain: 0.5 }), edge('burst', 'out', 'spk', 'left'), edge('burst', 'out', 'spk', 'right')]
const h = s.store.current.head
const c = s.commit({ commandId: 'bowl', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'audience bowl', ops }) as any
if (!c.ok) throw new Error(c.message)
const r = await s.render()
const hits = r.nodes['pts']!.outputs['hits'] as Float64Array
const sum = (x: ArrayLike<number>, a: number, b: number) => { let t = 0; for (let i = a; i < b; i++) t += x[i]!; return t }
const plan = buildRtPlan(s.store.current.content, s.store.registry, r, true)
// 3. live: the rendered signals until 2 s, then a clap each second for 3 s lifts the points (s1 jumps and falls with the hold)
const base = Array.from(motionSignals(r.nodes['pts']!.outputs, DUR * CR, CR, HZ, true)), steps = base.length / 4
const live = base.slice()
for (let q = 2 * HZ; q < steps; q++) { const t = q / HZ - 2, ph = t % 1; live[q * 4] = t < 3 ? 12 * Math.exp(-ph / 0.1) : 0 }
const got: number[] = [], ms: number[] = []
const FRAME = 4 // steps per request: a 60 Hz frame at 240 Hz
for (let q = 0; q < steps; q += FRAME) {
  const t0 = performance.now(), a = (await s.liveMotion('pts', q, live.slice(q * 4, Math.min(steps, q + FRAME) * 4)))!
  ms.push(performance.now() - t0); got.push(...a.hits)
}
const perSecond = (x: number[]) => Array.from({ length: DUR }, (_, i) => sum(x, i * HZ, (i + 1) * HZ))
const probe = await s.liveMotion('pts', 0, base.slice(0, 2 * HZ * 4)) // a fresh run: the batch steps up to 2 s
ms.sort((a, b) => a - b)
console.log(JSON.stringify({
  trial: 19, commands: 1, ops: ops.length, nodes: Object.keys(s.store.current.content.nodes).length,
  rendered: { hits_per_second: Array.from({ length: DUR }, (_, i) => sum(hits, i * CR, (i + 1) * CR)) },
  live_plan: plan.live_motion,
  live: { hits_per_second: perSecond(got), same_as_rendered_before_the_claps: JSON.stringify(got.slice(0, 2 * HZ)) === JSON.stringify(probe!.hits) },
  host_ms_per_frame: { median: +ms[ms.length >> 1]!.toFixed(2), p95: +ms[Math.floor(ms.length * 0.95)]!.toFixed(2) },
}, null, 1))
s.close()
