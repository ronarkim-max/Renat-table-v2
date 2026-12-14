/**
 * Resonant Bowl — an experimental work (not a test): a law no world has. Eight spheres — glass, brass, porcelain — lie
 * still in a shallow stone dish; a ninth, of glass, falls into its middle. Here what rings pushes: every strike leaves
 * its ringing in both things (dying as each one's material rings — glass short and bright, brass long), and the
 * ringing pushes every other thing away from it (mesh_view 0.1.42 `ring_field = r * k`). The dish brings them back;
 * they strike again; the strikes ring again. A rhythm nobody wrote comes out of the law and the matter, and every
 * strike is heard as its own material (0.1.41: each contact rung through measured modes), placed where it is.
 *
 * What it needs that did not exist before: a force made of sound (two-way causality between sound and motion in one
 * physical step), materials that decide both how a thing sounds and how long it pushes, and the world's contacts as
 * an observation (`/api/world-events`) to read the rhythm that came out.
 *   node scripts/trials/resonant-bowl.ts <dir>     NOLAW=1 (an ordinary world), LAW (a law of your own), RING=k (r·k),
 *   BOUNCE (0.6), DISHR (the bowl's radius of curvature, 0.35 m), DISHH (its rim height, 0.3 m); resonant-bowl-pt.ts traced;
 *   SOUND=2 the second sound (below), OUT=<folder> to export the mix and its stems as WAV
 * The second sound (2026-12-15): the strikes stay the truth of the piece — each heard as its material, where it is — and
 * a resonator of sympathetic strings (Rings) rings along with them, struck by their own onsets: the clatter leaves a
 * chord in the air. Its structure and brightness breathe with the law's own ceiling (sin πt/16), so the swell of the
 * motion is the swell of the harmony; space and a master stage (glue, saturation, limiter) after.
 * Found by measuring (V2-IMPL-49): a plain r·k is ill-conditioned (nothing, then spheres thrown metres away within 0.5 s);
 * a shallow dish lets them out; a push that saturates — r·c / (1 + |r|·c / ceiling) — in a deep bowl keeps the
 * clatter going by itself for the whole piece, 10–17 strikes a second, every sphere inside (without the law: silent
 * after 1 s). The ceiling breathing with t gives the form: a swell, a long middle, a settling.
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'

const DUR = 16, CR = 200, AR = 48000
const K = Number(process.env.RING ?? 0), BOUNCE = Number(process.env.BOUNCE ?? 0.6), RD = Number(process.env.DISHR ?? 0.35), DH = Number(process.env.DISHH ?? 0.3)
// the law of this work: the push saturates (a limit cycle, not an explosion), its ceiling breathing over the piece
const LAW = process.env.LAW ?? (K > 0 ? `r * ${K}` : 'r * 10.0 / (1.0 + length(r) * 10.0 / (4.0 + 18.0 * sin(3.1416 * t / 16.0)))')
const SAMPLES = Number(process.env.RENAT_PATH_SAMPLES ?? 0)
const s = Session.create(process.argv[2] ?? 'trial-resonant-bowl', 'resonant-bowl', 'Resonant Bowl')
// a shallow dish of stone: a spherical shell (radius 0.9 m, 2 cm thick) cut 13 cm above its lowest point, on a floor
const DISH = `max(abs(length(p - vec3(0.0, 0.0, ${RD})) - ${RD}) - 0.01, p.z - ${DH})`
const ring = Array.from({ length: 8 }, (_, i) => { const a = (i / 8) * 2 * Math.PI; return [0.2 * Math.cos(a), 0.2 * Math.sin(a)] })
const sphere = (x: number, y: number, z: number, r: number) => `length(p - vec3(${x.toFixed(4)}, ${y.toFixed(4)}, ${z.toFixed(4)})) - ${r}`
// the dish's surface at radius ρ: z = 0.9 − √(0.81 − ρ²) (+1 cm shell); spheres of 3 cm just above it
const zAt = (x: number, y: number, r: number) => RD - Math.sqrt(RD * RD - x * x - y * y) + 0.012 + r
const group = (ids: number[]) => ids.map(i => sphere(ring[i]![0]!, ring[i]![1]!, zAt(ring[i]![0]!, ring[i]![1]!, 0.03), 0.03)).reduce((a, b) => `min(${a}, ${b})`)
const GLASS = group([0, 3, 6]), BRASS = group([1, 4, 7]), PORC = group([2, 5])
const FALL = sphere(0.01, -0.01, 0.75, 0.035)
const G = 'vec3(0.0, 0.0, -9.8) - 0.02 * v'
const SOUND1 = `room = faust(code=${JSON.stringify('import("stdfaust.lib");\nprocess = _,_ <: (*(0.8),*(0.8)), (re.zita_rev1_stereo(30, 200, 7000, 2.6, 2.2, 48000) : *(0.25),*(0.25)) :> _,_;')})
world.left -> room.in1; world.right -> room.in2
spk = audio_out(gain=0.4)
room.out1 -> spk.left; room.out2 -> spk.right`
const F = (code: string) => JSON.stringify('import("stdfaust.lib");\nt = ba.time / ma.SR;\nbreath = 0.5 + 0.5 * sin(3.1416 * t / 16.0);\n' + code)
const SOUND2 = `wsum = math(op=add)
world.left -> wsum.a; world.right -> wsum.b
pre = faust(code=${F('process = _, _ : (fi.highpass(2, 120) : *(0.6) : ma.tanh), !;')})
wsum -> pre.in1
strings = resonator(model=sympathetic_strings, polyphony=2, tonic=50, damping=0.75, position=0.35)
pre.out1 -> strings.in
ctl = faust(code=${F('process = 0.25 + 0.45 * breath, 0.35 + 0.4 * breath;')})
ctl.out1 -> strings.structure; ctl.out2 -> strings.brightness
dry = faust(code=${F('process = *(0.9), *(0.9);')})
world.left -> dry.in1; world.right -> dry.in2
res = faust(code=${F('g = 0.2 + 0.18 * breath;\nms(m, x) = g * (m * 0.5 + x * 0.25), g * (m * 0.5 - x * 0.25);\nprocess = fi.highpass(4, 260), fi.highpass(4, 260) : ms;')})
strings.out -> res.in1; strings.aux -> res.in2
l1 = math(op=add)
r1 = math(op=add)
dry.out1 -> l1.a; res.out1 -> l1.b; dry.out2 -> r1.a; res.out2 -> r1.b
room = faust(code=${F('process = re.greyhole(2.2, 0.1, 0.4, 0.7, 0.1, 0.2, 2.0) : *(0.35), *(0.35);')})
l1 -> room.in1; r1 -> room.in2
l2 = math(op=add)
r2 = math(op=add)
l1 -> l2.a; room.out1 -> l2.b; r1 -> r2.a; room.out2 -> r2.b
master = faust(code=${F('glue = co.compressor_stereo(1.6, -16, 0.01, 0.25);\nsat = ma.tanh(_ * 1.1) / 1.1;\nprocess = fi.highpass(2, 30), fi.highpass(2, 30) : glue : sat, sat : co.limiter_lad_stereo(0.01, 0.89, 0.001, 0.003, 0.08);')})
l2 -> master.in1; r2 -> master.in2
spk = audio_out(gain=1)
master.out1 -> spk.left; master.out2 -> spk.right`
const PIECE = `title "Resonant Bowl"
clock rate=${CR} duration=${DUR} audio=${AR}
dishm = field_mesh(field=${JSON.stringify(DISH)}, size=${Math.max(0.5, RD + 0.05)}, res=96, simplify=0.0003)
glassm = field_mesh(field=${JSON.stringify(GLASS)}, size=0.3, res=96)
brassm = field_mesh(field=${JSON.stringify(BRASS)}, size=0.3, res=96)
porcm = field_mesh(field=${JSON.stringify(PORC)}, size=0.3, res=96)
fallm = field_mesh(field=${JSON.stringify(FALL)}, size=0.8, res=96)
glass = mesh_view(motion=${JSON.stringify(G)}, bodies=pieces, bounce=${BOUNCE}, friction=0.2, sound="glass", render="studio", transmission=1, ior=1.5, thickness=0.06, roughness=0.03, metalness=0)
glassm -> glass.mesh
brass = mesh_view(motion=${JSON.stringify(G)}, bodies=pieces, bounce=${BOUNCE}, friction=0.2, sound="brass", resonance=1.5, render="studio", metalness=1, roughness=0.25, surface="vec3(0.78, 0.58, 0.26)")
brassm -> brass.mesh
porc = mesh_view(motion=${JSON.stringify(G)}, bodies=pieces, bounce=${BOUNCE}, friction=0.2, sound="porcelain", render="studio", roughness=0.15, clearcoat=1, surface="vec3(0.92, 0.92, 0.88)")
porcm -> porc.mesh
fall = mesh_view(motion=${JSON.stringify(G)}, bodies=pieces, bounce=${BOUNCE}, friction=0.2, sound="glass", render="studio", transmission=1, ior=1.5, thickness=0.07, roughness=0.03, metalness=0)
fallm -> fall.mesh
show = mesh_view(solid="p.z + 0.02", motion_hz=240, sound="stone", ground_sound="stone", ring_field=${JSON.stringify(process.env.NOLAW ? '' : LAW)}, render="studio", environment=stage, roughness=0.8, surface="vec3(0.10, 0.10, 0.11) * (0.8 + 0.2 * fbm(p * 9.0))", exposure=1.1, gi=4, reflect=1, tilt=18, zoom=1.3, orbit=20, vignette=0.5, bloom=0.1, film_grain=0.08, path_samples=${SAMPLES})
dishm -> show.mesh
glass.thing -> show.with1
brass.thing -> show.with2
porc.thing -> show.with3
fall.thing -> show.with4
world = world_sound(gain=1)
show.sounds -> world.sounds
${process.env.SOUND === '2' ? SOUND2 : SOUND1}
show.orbit @ 0..16 ramp 20..70`
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: resonant bowl', ops: low.ops }) as any
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
const out = await s.render()
const failed = Object.entries(out.nodes).filter(([, n]) => n.status !== 'ok' && n.status !== 'cached').map(([id, n]) => `${id}: ${n.error}`)
const ev = await s.worldEvents('show', { kind: 'strike', limit: 1e9 })
const perSec = Array.from({ length: DUR }, (_, k) => ev?.events.filter(e => e.t >= k && e.t < k + 1 && e.speed > 0.1).length ?? 0)
// where the spheres went: the farthest any is from the dish's middle (the dish is RD·sin(acos(1 − 0.13/RD)) wide), per second
const P = await s.motionPoses('show')
const far = P ? Array.from({ length: DUR }, (_, sec) => { let m = 0; for (let k = Math.round(sec * P.hz); k < Math.min(P.steps, Math.round((sec + 1) * P.hz)); k++) for (let b = 1; b < P.bodies; b++) { const o = (k * P.bodies + b) * 7; m = Math.max(m, Math.hypot(P.poses[o]!, P.poses[o + 1]!)) } return +m.toFixed(2) }) : []
const rim = +(RD * Math.sin(Math.acos(1 - DH / RD))).toFixed(2)
console.log(JSON.stringify({ failed, ms: Math.round(out.ms), strikes: ev?.total, strikes_over_0_1_per_s: perSec, farthest_per_s: far, rim, contained: far.every(m => m < rim), spk: (await s.probe('spk', 'out_left', 8) as any).line }, null, 1))
if (process.env.OUT) {
  const { mkdirSync, writeFileSync } = await import('node:fs')
  mkdirSync(process.env.OUT, { recursive: true })
  const name = process.env.SOUND === '2' ? 'Resonant Bowl - sound 2' : 'Resonant Bowl - sound 1'
  const w = await s.exportWav({ bits: 32 }) as any
  if (!w.ok) { console.log('export:', w.message); process.exit(1) }
  writeFileSync(`${process.env.OUT}/${name} - mix.wav`, w.bytes)
  // stems: each layer alone to the speaker (an Act rewiring, undone after)
  for (const [stem, l, r] of process.env.SOUND === '2' ? [['strikes', 'dry.out1', 'dry.out2'], ['strings', 'res.out1', 'res.out2'], ['room', 'room.out1', 'room.out2']] : []) {
    const at = s.store.current.head
    const lo = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, `${l} -> spk.left\n${r} -> spk.right`))
    if (!lo.ok) { console.log(JSON.stringify(lo.errors)); process.exit(1) }
    const c = s.commit({ commandId: 'stem-' + stem, expectedRevision: at.revision, expectedHash: at.hash, origin: 'human', label: 'stem ' + stem, ops: lo.ops }) as any
    if (!c.ok) { console.log(JSON.stringify(c)); process.exit(1) }
    const sw = await s.exportWav({ bits: 32 }) as any
    if (sw.ok) writeFileSync(`${process.env.OUT}/${name} - stem ${stem}.wav`, sw.bytes)
    s.undo('human')
  }
}
console.log('ok', s.store.current.head.hash)
s.close()
