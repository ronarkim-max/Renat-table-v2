/**
 * Trial 14 (a test case, not a product feature): a fly-by. A 600 Hz tone passes the listener in a straight line
 * (x −30 → +30 m at y = 3 m, 15 m/s, 4 s); the picture shows the same object at the same x. One position source
 * drives both the sound (place) and the view (mesh_view s1, shape p + (s1/10, 0, 0)).
 * Asks:
 *   1. What does it cost to make sound and picture share one position?
 *   2. Is the sound right by physics: pitch while approaching / receding, f·c/(c ∓ v·cosθ) at emission time;
 *      left before, right after?
 *   3. When does the sound cross the centre compared with the picture? Physics: 3 m / 343 m/s = 8.7 ms after.
 *      Anything more is the work's own lag (rate conversion, the position's glide).
 *   node scripts/trials/fly-by.ts <dir> [glide_s]
 */
import { Session } from '../../src/host/session.ts'
import type { Op } from '../../src/core/types.ts'

const CR = 200, AR = 48000, DUR = 4, F = 600, V = 15, Y = 3
const glide = process.argv[3] === undefined ? undefined : Number(process.argv[3]) // default: place's own
const s = Session.create(process.argv[2] ?? 'trial-fly-by', 'fb', 'Fly-by trial')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
let k = 0, n = 0
const edge = (a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: `e${k++}`, from: { node: a, port: ap }, to: { node: b, port: bp } } })
const commit = (ops: Op[], label: string) => { const h = s.store.current.head; const r = s.commit({ commandId: `c${n++}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label, ops }) as any; if (!r.ok) throw new Error(r.message); return ops.length }

const ops: Op[] = [...['oscillator', 'to_audio', 'place', 'audio_out', 'sweep_tube', 'mesh_view'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
  { op: 'setClock', rate_hz: CR, duration_s: DUR, audio_hz: AR } as Op,
  // the position: a constant whose offset is automated (−30 → 30 m over the piece)
  node('pos', 'oscillator', { freq: 0, amp: 0, offset: -30 }), node('posA', 'to_audio'), edge('pos', 'out', 'posA', 'in'),
  node('tone', 'oscillator', { freq: F }, 'audio'), node('at', 'place', { x: 0, y: Y, ...(glide === undefined ? {} : { glide_s: glide }) }, 'audio'),
  edge('tone', 'out', 'at', 'in'), edge('posA', 'out', 'at', 'x'),
  node('spk', 'audio_out', { gain: 1 }), edge('at', 'left', 'spk', 'left'), edge('at', 'right', 'spk', 'right'),
  node('form', 'sweep_tube', { segments: 40, sides: 12, radius: 0.5, turns: 0, height: 1 }), node('show', 'mesh_view', { shape: 'p + vec3(s1 * 0.1, 0.0, 0.0)' }),
  edge('form', 'mesh', 'show', 'mesh'), edge('pos', 'out', 'show', 's1')]
const nBuild = commit(ops, 'fly-by')
commit([{ op: 'setRegions', node: 'pos', param: 'offset', regions: [{ from_s: 0, to_s: DUR, mode: 'ramp', amount: -30, to: 30 }] } as Op], 'the path')

const r = await s.render()
for (const [id, x] of Object.entries(r.nodes)) if (x.status !== 'ok') throw new Error(`${id}: ${x.error}`)
const L = r.nodes['at']!.outputs['left'] as Float64Array, R = r.nodes['at']!.outputs['right'] as Float64Array, pos = r.nodes['pos']!.outputs['out'] as Float64Array
// pitch from zero crossings of the mono sum in windows; the physics at the emission time of that sound
const mono = L.map((x, i) => x + R[i]!)
function pitch(t0: number, t1: number): number {
  const ups: number[] = []
  for (let i = Math.round(t0 * AR); i < t1 * AR; i++) if (mono[i - 1]! < 0 && mono[i]! >= 0) ups.push(i - 1 + mono[i - 1]! / (mono[i - 1]! - mono[i]!))
  return (ups.length - 1) / ((ups.at(-1)! - ups[0]!) / AR)
}
const xAt = (t: number) => -30 + 60 * (t / DUR)
function physics(tHeard: number): number {
  let te = tHeard; for (let i = 0; i < 20; i++) te = tHeard - Math.hypot(xAt(te), Y) / 343 // emission time
  const x = xAt(te), vr = V * x / Math.hypot(x, Y) // radial velocity (+: receding)
  return F * 343 / (343 + vr)
}
const windows = [[0.4, 0.6], [1.2, 1.4], [1.8, 1.9], [2.1, 2.2], [2.6, 2.8], [3.4, 3.6]].map(([a, b]) => {
  const got = pitch(a!, b!), want = (physics(a!) + physics(b!)) / 2
  return { from_s: a, to_s: b, heard_hz: +got.toFixed(2), physics_hz: +want.toFixed(2), cents: +(1200 * Math.log2(got / want)).toFixed(2) }
})
// 3. centre crossings: the picture's (s1 = 0) and the sound's (left = right)
const cross = (a: ArrayLike<number>, rate: number) => { for (let i = 1; i < a.length; i++) if (a[i - 1]! < 0 && a[i]! >= 0) return (i - 1 + a[i - 1]! / (a[i - 1]! - a[i]!)) / rate; return NaN }
const bal = new Float64Array(L.length)
for (let i = 0; i < L.length; i++) { const a = Math.abs(L[i]!), b = Math.abs(R[i]!); bal[i] = b - a }
// envelopes: |L| and |R| over 2 ms
const env = (x: Float64Array) => { const o = new Float64Array(x.length); let m = 0; const c = Math.exp(-1 / (0.002 * AR)); for (let i = 0; i < x.length; i++) { m = Math.max(Math.abs(x[i]!), m * c); o[i] = m } return o }
const eL = env(L), eR = env(R), balE = eR.map((x, i) => x - eL[i]!)
const tPicture = cross(pos, CR), tSound = cross(balE, AR)
const balanceBefore = { left: +eL[Math.round(1 * AR)]!.toFixed(4), right: +eR[Math.round(1 * AR)]!.toFixed(4) }, balanceAfter = { left: +eL[Math.round(3 * AR)]!.toFixed(4), right: +eR[Math.round(3 * AR)]!.toFixed(4) }
console.log(JSON.stringify({
  glide_s: glide ?? 'default (0.005)',
  cost: { commands: 2, ops: nBuild + 1, nodes_for_the_shared_position: ['pos', 'posA'], note: 'one position source; the audio side needs a rate converter (to_audio) because place runs at audio rate' },
  pitch: windows,
  worst_cents: Math.max(...windows.map(w => Math.abs(w.cents))),
  balance: { at_1s: balanceBefore, at_3s: balanceAfter },
  centre: { picture_s: +tPicture.toFixed(4), sound_s: +tSound.toFixed(4), after_ms: +((tSound - tPicture) * 1000).toFixed(2), physics_ms: +((Y / 343) * 1000).toFixed(2) },
}, null, 1))
s.close()
