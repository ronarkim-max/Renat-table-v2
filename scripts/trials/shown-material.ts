/**
 * Shown Material — a material that does not exist, shown by hand, becomes one law that glass, light and sound all
 * obey (V2-IMPL-90). The person pulls an invisible jelly aside and lets it go: it wobbles, and the further it is
 * pulled the faster it wobbles (it stiffens). Only the hand's position is seen (through the camera's tracker); the
 * velocity is read from it. The learner finds the law of the motion, a spring that stiffens with the cube of its
 * stretch (integral-form SINDy, degree 3), as a text in Table's field language. That one text then:
 *   - lives on every point of a glass body (mesh_view bodies=field): each point is pulled by a different amount, so
 *     the top, pulled far, wobbles faster than the bottom: the material's stiffening is visible as a twist of
 *     timing across the form, and the light refracts through the changing shape (transmission 1, ior 1.45);
 *   - runs as a law node whose stretch drives a voice: the pitch rises with the stretch, so the sound sweeps the way
 *     the material stiffens.
 * Then the person edits the one coefficient of stiffening (halves it) and every medium follows: the law's own swing
 * slows at large stretch, and the sound's pitch movement changes with it. Measured, not described.
 *   node scripts/trials/shown-material.ts <dir>
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { HandTracker, type Landmark } from '../../src/core/hand.ts'
import { discoverDynamics } from '../../src/core/learn.ts'
import { Session } from '../../src/host/session.ts'

function hand(x: number, y: number): Landmark[] {
  const base: [number, number][] = [[0, 0], [-0.3, 0.25], [-0.45, 0.45], [-0.55, 0.65], [-0.6, 0.85], [-0.25, 0.9], [0, 0], [0, 0], [0, 0], [0, 1], [0, 0], [0, 0], [0, 0], [0.22, 0.95], [0, 0], [0, 0], [0, 0], [0.42, 0.85], [0, 0], [0, 0], [0, 0]]
  const pts = base.map(p => [...p] as [number, number])
  for (const m of [5, 9, 13, 17]) { let [px, py] = pts[m]!, a = Math.PI / 2; for (let j = 1; j <= 3; j++) { px += 0.33 * Math.cos(a); py += 0.33 * Math.sin(a); pts[m + j] = [px, py] } }
  return pts.map(([u, v]) => ({ x: 1 - (x + 0.15 * u), y: 1 - (y + 0.15 * v), z: 0 }))
}
// the shown material (unknown to the learner): x'' = −9x − 0.3x' − 60x³, pulled 0.3 aside and released; 10 s at 60 Hz
const K = 9, Cd = 0.3, B = 60, rate = 60, n = 10 * rate, dt = 1 / rate
const sim = (x0: number, k: number, c: number, b: number, steps: number) => { let x = x0, v = 0; const xs: number[] = []
  for (let i = 0; i < steps; i++) { xs.push(x); for (let s = 0; s < 20; s++) { const h = dt / 20, a = (p: number, q: number) => -k * p - c * q - b * p ** 3
    const mx = x + 0.5 * h * v, mv = v + 0.5 * h * a(x, v); x += h * mv; v += h * a(mx, mv) } } return xs }
let seed = 11; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32)
const truth = sim(0.3, K, Cd, B, n), tr = new HandTracker(), seen: number[] = []
for (let i = 0; i < n; i++) seen.push(tr.frame([{ landmarks: hand(0.5 + truth[i]! * 0.5 + (rnd() - 0.5) * 0.002, 0.5) }], i / rate)['r.x']! - 0.5)
const pos = seen.map(x => x / 0.5)
const vel = pos.map((_, i) => (pos[Math.min(i + 1, n - 1)]! - pos[Math.max(i - 1, 0)]!) / ((Math.min(i + 1, n - 1) - Math.max(i - 1, 0)) * dt))
const t0 = performance.now()
const D = discoverDynamics({ state: [pos, vel], rate, degree: 3 })
const ms = performance.now() - t0
const cx = (j: number, t: string) => { const q = D.terms[j]!.indexOf(t); return q < 0 ? 0 : D.coef[j]![q]! }
const found = { k: -cx(1, 'r.x'), c: -cx(1, 'r.y'), b: -cx(1, 'r.x * r.x * r.x') }

// the sound: a voice whose pitch rises with the stretch (and its loudness with it)
const VOICE = `import("stdfaust.lib");
x = hslider("x",0,-2,2,0.0001) : si.smoo;
a = abs(x);
process = os.osc(220 * (1 + 1.5 * a)) * (0.03 + 0.4 * a) <: _, _;`
// every point of the glass starts pulled aside by its height: 0.1 at the bottom .. 0.6 at the top
const START = 'vec3(0.35 + 0.625 * p.z, 0.0, 0.0)'
const DUR = 8
// the other matter: twenty pebbles on a slate; the jelly's stretch (s1 of the world they are in) pushes them out from
// the centre when it swells and draws them in when it swings back — the material's law as a force on other things
const tree = (xs: string[]): string => xs.length === 1 ? xs[0]! : `min(${tree(xs.slice(0, xs.length >> 1))}, ${tree(xs.slice(xs.length >> 1))})`
const PEBBLES = tree(Array.from({ length: 20 }, (_, i) => `length(p - vec3(${(0.3 * Math.cos(i * 2.4) * Math.sqrt(i / 20)).toFixed(3)}, ${(0.3 * Math.sin(i * 2.4) * Math.sqrt(i / 20)).toFixed(3)}, 0.03)) - 0.025`))
const PUSH = 'normalize(vec3(p.x, p.y + 0.0001, 0.0)) * 12.0 * s1 * step(0.0, p.z - 0.005) + vec3(0.0, 0.0, -9.8) - 0.6 * v'
const piece = (law: string, flow: string) => `title "Shown Material"
clock rate=${rate} duration=${DUR} audio=48000
jelly = law(law=${JSON.stringify(law)}, r0x=0.6, r0y=0) @control
voice = faust(code=${JSON.stringify(VOICE)})
spk = audio_out(gain=0.8)
jelly.out -> voice.x
voice.out1 -> spk.left; voice.out2 -> spk.right
glassm = field_mesh(field="length(p) - 0.4", size=0.5, res=40)
glass = mesh_view(bodies=field, motion=${JSON.stringify(flow)}, field_start=${JSON.stringify(START)}, field_height=0.25, field_sub=4, motion_hz=60, render="studio", environment=stage, transmission=1, ior=1.45, thickness=0.4, roughness=0.05, surface=${JSON.stringify('mix(vec3(0.75, 0.9, 1.0), vec3(1.0, 0.7, 0.5), smoothstep(0.0, 0.3, abs(r.x)))')}, tilt=20)
glassm -> glass.mesh
slabm = field_mesh(field="max(max(abs(p.x) - 0.5, abs(p.y) - 0.5), abs(p.z + 0.02) - 0.02)", size=0.6, res=40)
pebm = field_mesh(field=${JSON.stringify(PEBBLES)}, size=0.4, res=96)
pebs = mesh_view(motion=${JSON.stringify(PUSH)}, bodies=pieces, bounce=0.35, friction=0.4, sound="stone")
pebm -> pebs.mesh
jelly.out -> show.s1
show = mesh_view(sound="slate", motion_hz=${rate})
slabm -> show.mesh
pebs.thing -> show.with1
world = world_sound(gain=1)
show.sounds -> world.sounds
wspk = audio_out(gain=0.8)
world.left -> wspk.left; world.right -> wspk.right`

const s = Session.create(process.argv[2] ?? 'trial-shown-material', 'shown-material', 'Shown Material')
async function put(text: string, label: string, origin: 'human' = 'human') {
  const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, text))
  if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
  const h = s.store.current.head
  const c = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin, label, ops: low.ops })
  if (!c.ok) { console.log(JSON.stringify(c)); process.exit(1) }
}
await put(piece(D.law, D.flow), 'act: shown material')

// measures: zero crossings of a swing in its first 2 s (how fast it wobbles), the voice's pitch over time
// when the k-th zero crossing comes (s): how fast it wobbles, finer than a count
const kth = (a: ArrayLike<number>, k: number) => { let c = 0; for (let i = 1; i < a.length; i++) if (Math.sign(a[i]!) !== Math.sign(a[i - 1]!) && ++c === k) return +(i / rate).toFixed(3); return null }
const cross = (a: ArrayLike<number>, from: number, to: number) => { let c = 0; for (let i = from + 1; i < to; i++) if (Math.sign(a[i]!) !== Math.sign(a[i - 1]!)) c++; return c }
const lawSwing = (x0: number, law: { k: number; c: number; b: number }) => sim(x0, law.k, law.c, law.b, 4 * rate)
function pitchTrack(y: Float64Array, sr: number, win = 0.05) {
  // zero-crossing rate per window → frequency (the voice is one sine)
  const w = Math.round(sr * win), out: number[] = []
  for (let i = 0; i + w < y.length; i += w) out.push(cross(y, i, i + w) / 2 / win)
  return out
}
const corr = (a: number[], b: number[]) => { const m = Math.min(a.length, b.length), ma = a.slice(0, m).reduce((p, q) => p + q, 0) / m, mb = b.slice(0, m).reduce((p, q) => p + q, 0) / m
  let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < m; i++) { sxy += (a[i]! - ma) * (b[i]! - mb); sxx += (a[i]! - ma) ** 2; syy += (b[i]! - mb) ** 2 } return sxy / Math.sqrt(sxx * syy) }
async function measure() {
  const r = await s.render()
  const failed = Object.entries(r.nodes).filter(([, x]) => x.status !== 'ok' && x.status !== 'cached').map(([id, x]) => `${id}: ${x.error}`)
  const jelly = r.nodes['jelly']?.outputs['out'] as Float64Array, spk = r.nodes['spk']?.outputs['out_left'] as Float64Array | undefined
  const sr = 48000, left = spk ?? new Float64Array()
  const pt = pitchTrack(left, sr)
  // the pitch the law asks for, window by window (control rate 60: 3 steps per 50 ms window)
  const want = pt.map((_, i) => 220 * (1 + 1.5 * Math.abs(jelly[Math.min(jelly.length - 1, i * 3 + 1)]!)))
  const fa = r.nodes['glass']?.outputs['field_a'] as Float64Array | undefined
  const hits = r.nodes['show']?.outputs['hits'] as Float64Array | undefined
  const strikes = hits ? Array.from(hits).reduce((x, y) => x + y, 0) : null
  return { failed, jelly_4th_crossing_s: kth(jelly, 4), pitch_hz: { min: Math.round(Math.min(...pt.slice(2))), max: Math.round(Math.max(...pt.slice(2))) },
    pitch_follows_law: +corr(pt.slice(2), want.slice(2)).toFixed(3), glass_field_mean_range: fa ? +(Math.max(...fa) - Math.min(...fa)).toFixed(4) : null, glass_frames: fa?.length ?? 0, pebble_strikes: strikes }
}
const before = await measure()
{ const h = s.store.current.head
  s.commit({ commandId: 'still', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'the jelly held still', ops: [{ op: 'setParam', node: 'jelly', param: 'law', value: 'vec3(0.0, 0.0, 0.0)' }] }) }
const still = await measure()
{ const h = s.store.current.head
  s.commit({ commandId: 'moving', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'the jelly moving again', ops: [{ op: 'setParam', node: 'jelly', param: 'law', value: D.law }] }) }
// the person's edit: halve the stiffening, in the law text itself (the one coefficient of r.x³) — both texts
const coefText = D.coef[1]![D.terms[1]!.indexOf('r.x * r.x * r.x')]!
// the coefficient as the law text writes it (5 decimals), every occurrence (the midpoint step repeats it)
const f6x = (x: number) => { const t = (Math.round(x * 1e5) / 1e5).toString(); return t.includes('.') || t.includes('e') ? t : t + '.0' }
const halve = (t: string) => t.includes(f6x(coefText)) ? t.split(f6x(coefText)).join(f6x(coefText / 2)) : null
const law2 = halve(D.law), flow2 = halve(D.flow)
let after: Awaited<ReturnType<typeof measure>> | null = null
if (law2 && flow2) {
  const h = s.store.current.head
  const ok = s.commit({ commandId: 'edit-stiffness', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'halve the stiffening',
    ops: [{ op: 'setParam', node: 'jelly', param: 'law', value: law2 }, { op: 'setParam', node: 'glass', param: 'motion', value: flow2 }] }).ok
  if (ok) after = await measure()
}
console.log(JSON.stringify({
  discover_ms: Math.round(ms), shown: { k: K, c: Cd, b: B }, found: Object.fromEntries(Object.entries(found).map(([q, v]) => [q, +v.toFixed(3)])), terms: D.terms,
  heldout_rollout_error: +D.heldout.toFixed(4),
  // the material's character, from the found law: a small pull wobbles slower than a big one (stiffening)
  // the 4th zero crossing: a big pull comes back sooner (stiffer) — in the found law as in the material
  found_law_4th_crossing_s: { pull_0_1: kth(lawSwing(0.1, found), 4), pull_0_6: kth(lawSwing(0.6, found), 4) },
  material_4th_crossing_s: { pull_0_1: kth(sim(0.1, K, Cd, B, 4 * rate), 4), pull_0_6: kth(sim(0.6, K, Cd, B, 4 * rate), 4) },
  before, jelly_held_still: still, edit: law2 && flow2 ? 'stiffening halved in both texts' : 'coefficient literal not found', after,
}, null, 1))
console.log('ok', s.store.current.head.hash)
s.close()
