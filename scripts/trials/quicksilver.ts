/**
 * Quicksilver — mirror steel (mesh_view 0.1.25 `reflect`).
 *
 * Seven polished steel balls hang on a rising spiral over a stone bowl, and are let go one after another, the
 * lowest first, 0.9 s apart (the force reads each ball's rest height, rounded to its tier: the score is written
 * into the form; a whole ball lets go at once). Each falls, runs
 * round the bowl and gathers with the others at the bottom, where they knock and mirror each other: what a ball
 * shows is the rest of the work. Every knock rings at the struck ball's pitch, as hard as they met; the small
 * balls ring high, the large low. It ends when the last has stopped.
 *
 * Different from the earlier works: mirror metal under a low dusk sun (the surfaces show the scene, not a colour
 * of their own); a time structure of accumulation, from one sound to a cluster and then stillness; the causes
 * gather to one place instead of spreading.
 *   node scripts/trials/quicksilver.ts <dir>
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'

const CR = 200, AR = 48000, DUR = 12
const s = Session.create(process.argv[2] ?? 'trial-quicksilver', 'quicksilver', 'Quicksilver')

// seven balls on a spiral (0.9 rad apart, 0.55 m out, 20 cm higher each), the larger ones first
const balls: string[] = []
for (let i = 0; i < 7; i++) {
  const a = 0.4 + 0.9 * i, R = 0.55, z = 0.15 + 0.2 * i, rad = 0.12 - 0.01 * i
  balls.push(`length(vec3(p.x - (${(R * Math.cos(a)).toFixed(3)}), p.y - (${(R * Math.sin(a)).toFixed(3)}), p.z - (${z.toFixed(3)}))) - ${rad.toFixed(3)}`)
}
const join = (xs: string[]): string => xs.length === 1 ? xs[0]! : `min(${join(xs.slice(0, xs.length >> 1))}, ${join(xs.slice(xs.length >> 1))})`
// the bowl: rising 0.5 r² from 45 cm below to a flat rim at 0 (the bowl alone met its wall in a knife edge, drawn
// as a saw), 2.3 m across above a flat base, edges rounded (4 cm)
const rmax = (a: string, b: string, r = 0.02) => `(min(max(${a}, ${b}), 0.0) + length(vec3(max(${a} + ${r}, 0.0), max(${b} + ${r}, 0.0), 0.0)) - ${r})`
const BOWL = rmax(rmax(rmax('p.z + 0.45 - 0.5 * (p.x * p.x + p.y * p.y)', 'p.z', 0.04), 'length(vec3(p.x, p.y, 0.0)) - 1.15', 0.04), '-0.6 - p.z', 0.04)

// surface laws (mesh_view 0.1.26), in the language of the form: the balls hand-hammered (shallow dents, one per
// Worley cell, 0.6 mm deep), the bowl a pale travertine — banded fractal colour, darker in its pores, and pitted
const HAMMERED = '0.0006 * smoothstep(0.0, 0.6, cells(p * 45.0))'
const STONE = 'mix(vec3(0.20, 0.15, 0.10), vec3(0.62, 0.52, 0.38), smoothstep(-0.35, 0.45, fbm(vec3(p.x * 2.0, p.y * 2.0, p.z * 9.0) + 0.6 * fbm(p * 3.0)))) * (0.78 + 0.22 * smoothstep(0.05, 0.35, cells(p * 18.0)))'
// the floor: dark slate flags 62 cm square with sunk joints, each stone a little different, fading into the dark
// away from the bowl (a pool of light, not a showroom floor)
const JOINT = 'smoothstep(0.0, 0.025, min(min(fract(p.x * 1.6), 1.0 - fract(p.x * 1.6)), min(fract(p.y * 1.6), 1.0 - fract(p.y * 1.6))))'
const SLATE = `mix(vec3(0.012, 0.012, 0.014), vec3(0.045, 0.044, 0.042), smoothstep(-0.5, 0.6, fbm(p * 1.3) + 0.15 * noise(floor(p * 1.6) * 7.0))) * (0.4 + 0.6 * ${JOINT}) * exp(-0.45 * length(vec3(p.x, p.y, 0.0)))`
const FLAGS = `0.004 * ${JOINT} + 0.0008 * fbm(p * 25.0)`
const PITS = '0.003 * smoothstep(0.0, 0.3, cells(p * 18.0)) + 0.0012 * fbm(p * 60.0)'

// a knock of steel on steel: a bright inharmonic bell (partials of a struck sphere), its pitch by the ball struck
// (the first ball is the largest and lowest: a falling scale read upward, D lydian)
const BELL = `import("stdfaust.lib");
piece = hslider("piece",0,0,6,1);
d = hslider("density",0,0,10000,0.01);
v = hslider("vel",0.5,0,1,0.001);
f = ba.selectn(7, int(piece), 587.33, 659.25, 739.99, 830.61, 880, 987.77, 1108.73);
strike = (no.noise : abs) > (1 - d * ${CR / AR});
process = strike * v : pm.modalModel(4, (f, f*2.76, f*5.40, f*8.93), (1.6, 0.9, 0.5, 0.25), (1, 0.5, 0.3, 0.15)) * 0.1 <: _, _;`

// the room the bowl stands in: Faust\'s zita-rev1 (Fons Adriaensen\'s reverb, in the Faust library), a long stone
// hall, mixed under the dry sound (a struck steel ball rings in a space, not in a vacuum)
const ROOM = `import("stdfaust.lib");
process = _,_ <: (*(0.8),*(0.8)), (re.zita_rev1_stereo(35, 180, 5500, 3.8, 3.0, 48000) : *(0.28),*(0.28)) :> _,_;`

const PIECE = `title "Quicksilver"
clock rate=${CR} duration=${DUR} audio=${AR}
balls = field_mesh(field=${JSON.stringify(join(balls))}, size=1.6, res=128)
show = mesh_view(motion="vec3(0.0, 0.0, -9.8 * step(0.8 + 0.9 * floor((r.z - 0.15) / 0.2 + 0.5), t))", solid=${JSON.stringify(BOWL)}, bounce=0.45, friction=0.08, damping=0.02, motion_hz=240, bodies=pieces, render="studio", environment=room, roughness=0.05, metalness=1.0, clearcoat=0.0, colour="vec3(0.86, 0.87, 0.9)", reflect=1, bump=${JSON.stringify(HAMMERED)}, bloom=0.12, vignette=0.55, film_grain=0.25, solid_surface=${JSON.stringify(STONE)}, solid_bump=${JSON.stringify(PITS)}, floor_surface=${JSON.stringify(SLATE)}, floor_bump=${JSON.stringify(FLAGS)}, fog=0.5, godrays=0.8, path_samples=${Number(process.env.RENAT_PATH_SAMPLES ?? 0)}, gi=4, tilt=-8, orbit=20)
balls -> show.mesh
bell = faust(code=${JSON.stringify(BELL)})
hard = map_range(in_min=0, in_max=1.5, out_min=0.08, out_max=1, clamp=true)
show.struck -> bell.piece; show.hits -> bell.density
show.impact -> hard.in; hard -> bell.vel
at = place(x=0, y=1.6, z=0, glide_s=0.01, head=1, max_dist_m=30)
cx = math(op=mul, b=4)
toa = to_audio()
show.centre_x -> cx.a; cx -> toa; toa -> at.x; bell.out1 -> at.in
spk = audio_out(gain=0.8)
room = faust(code=${JSON.stringify(ROOM)})
at.left -> room.in1; at.right -> room.in2
room.out1 -> spk.left; room.out2 -> spk.right
show.orbit @ 0..12 ramp 20..-25`

const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: quicksilver', ops: low.ops }) as any
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
const out = await s.render()
const failed = Object.entries(out.nodes).filter(([, n]) => n.status !== 'ok' && n.status !== 'cached').map(([id, n]) => `${id}: ${n.error}`)
const hits = out.nodes['show']?.outputs['hits'] as Float64Array | undefined, st = out.nodes['show']?.outputs['struck'] as Float64Array | undefined
// knocks per second, and which ball the first of each second struck
const perSec = hits ? Array.from({ length: DUR }, (_, sec) => { let n = 0; for (let i = sec * CR; i < (sec + 1) * CR; i++) if (hits[i]! > 0) n++; return n }) : []
const P = await s.motionPoses('show')
// the balls' mean height and spread from the bowl's axis at the end (gathered: small spread, low)
const end = P ? (() => { const k = P.steps - 1; let z = 0, rr = 0; for (let b = 0; b < P.bodies; b++) { const o = (k * P.bodies + b) * 7; z += P.poses[o + 2]!; rr += Math.hypot(P.poses[o]!, P.poses[o + 1]!) } return { mean_z: +(z / P.bodies).toFixed(3), mean_r: +(rr / P.bodies).toFixed(3) } })() : null
console.log(JSON.stringify({ failed, ms: Math.round(out.ms), pieces: P?.bodies, knocks_per_s: perSec, first: st && hits ? Array.from(hits.keys()).filter(i => hits[i]! > 0).slice(0, 10).map(i => `${(i / CR).toFixed(2)}s:${st[i]}`) : [], end, spk: (await s.probe('spk', 'out_left', 8) as any).line }, null, 1))
console.log('ok', s.store.current.head.hash)
s.close()
