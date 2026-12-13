/**
 * Veil — silk in a breath of air (mesh_view 0.1.28 `bodies = soft`, Jolt Physics).
 *
 * A sheet of silk falls over a stone and settles on it. The air is a field of the work's own: still at first, then a
 * slow breath that rises and falls (its strength follows the sound's own swell, s1, sharpened into gusts), lifting
 * the silk off the stone and letting it sink back, each time in other folds. Each touch of silk on stone is heard as a hush of
 * air: filtered noise shaped by how much of the cloth met the stone and how fast.
 *
 * Different from the earlier works: a textile (the form bends and folds, it has no pieces); a breathing time
 * structure (rise, hold, fall — twice), cause flowing from the sound to the air to the cloth and back to the sound;
 * a woven surface law (warp and weft in the field language) under a low warm sun.
 *   node scripts/trials/veil.ts <dir>
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'

const CR = 200, AR = 48000, DUR = 14
const s = Session.create(process.argv[2] ?? 'trial-veil', 'veil', 'Veil')

// the stone the silk falls over: a rounded boulder, half sunk in a flat floor (min(shape, plane): the floor is
// the studio's floor, the stone a surface)
const STONE = 'min(length(vec3(p.x * 0.9, p.y, (p.z - 0.12) * 1.3)) - 0.42 + 0.035 * fbm(p * 3.0), p.z)'
// the air: a breath from below and aside (it lifts the silk), its strength the swell s1 cubed (gusts), turbulence from
// the work's fractal noise moving with time; gravity under it; drag toward the air's speed
const AIR = 'vec3(0.25, 0.4, 1.0) * (14.5 * pow(s1, 3.0)) * (0.8 + 0.5 * fbm(p * 1.2 + vec3(0.0, 0.0, 0.9 * t))) - 0.8 * v + vec3(0.0, 0.0, -9.8)'
// silk: a fine twill (warp and weft as two crossed fine stripes), ivory with a warm cast, and the weave's relief
const SILK = 'mix(vec3(0.62, 0.52, 0.40), vec3(0.80, 0.70, 0.56), 0.5 + 0.25 * sin(p.x * 260.0 + p.y * 40.0) * sin(p.y * 260.0)) * (0.92 + 0.08 * fbm(p * 9.0))'
const WEAVE = '0.00015 * sin(p.x * 260.0 + p.y * 40.0) * sin(p.y * 260.0)'
// the ground: dark raked sand, fading away from the stone
const EARTH = 'mix(vec3(0.05, 0.042, 0.032), vec3(0.16, 0.13, 0.095), 0.5 + 0.5 * sin(length(vec3(p.x, p.y, 0.0)) * 38.0 + 0.6 * fbm(p * 2.0))) * (0.85 + 0.15 * fbm(p * 30.0)) * exp(-0.35 * length(vec3(p.x, p.y, 0.0)))'
const RIPPLE = '0.003 * sin(length(vec3(p.x, p.y, 0.0)) * 38.0 + 0.6 * fbm(p * 2.0))'
const MOSS = 'mix(vec3(0.16, 0.15, 0.13), vec3(0.36, 0.34, 0.29), smoothstep(-0.4, 0.5, fbm(p * 4.0))) * (0.8 + 0.2 * smoothstep(0.0, 0.4, cells(p * 9.0)))'
const GRAIN = '0.006 * fbm(p * 14.0) + 0.002 * smoothstep(0.0, 0.3, cells(p * 30.0))'

// the hush: noise through a band whose centre rises with the speed of the touch, as loud as how much touched
const HUSH = `import("stdfaust.lib");
d = hslider("density",0,0,100000,0.01);
v = hslider("vel",0,0,1,0.001);
amt = d * 0.05 : min(1) : si.smooth(0.998);
process = no.noise * amt * (0.2 + v) : fi.resonbp(500 + 2500 * v, 1.2, 1) * 1.2 <: _, _;`
// the room: Faust's zita-rev1, a wooden hall, mixed under
const ROOM = `import("stdfaust.lib");
process = _,_ <: (*(0.75),*(0.75)), (re.zita_rev1_stereo(25, 200, 4000, 2.6, 2.2, 48000) : *(0.3),*(0.3)) :> _,_;`
// the breath itself, heard: a low drone of air whose loudness is the swell
const BREATH = `import("stdfaust.lib");
g = hslider("swell",0,0,1,0.001) : si.smooth(0.999);
process = no.pink_noise * g * 0.5 : fi.lowpass(2, 300 + 900 * g) <: _, _;`

const PIECE = `title "Veil"
clock rate=${CR} duration=${DUR} audio=${AR}
silk = sheet(width=1.8, length=1.8, cells=34, height=0.95)
up = oscillator(shape=sine, freq=0.16, amp=0.5, offset=0.5, phase=0.75)
show = mesh_view(motion=${JSON.stringify(AIR)}, solid=${JSON.stringify(STONE)}, bodies=soft, stretch=0, limp=6, friction=0.6, bounce=0, damping=0.4, motion_hz=120, render="studio", environment=sky, sun_elevation=7, sun_azimuth=-55, haze=1.6, clouds=0.45, roughness=0.55, metalness=0, clearcoat=0, surface=${JSON.stringify(SILK)}, bump=${JSON.stringify(WEAVE)}, solid_surface=${JSON.stringify(MOSS)}, solid_bump=${JSON.stringify(GRAIN)}, floor_surface=${JSON.stringify(EARTH)}, floor_bump=${JSON.stringify(RIPPLE)}, gi=4, tilt=-20, orbit=-30, vignette=0.45, film_grain=0.2, bloom=0.1)
silk -> show.mesh
up -> show.s1
hush = faust(code=${JSON.stringify(HUSH)})
hard = map_range(in_min=0, in_max=2, out_min=0, out_max=1, clamp=true)
show.hits -> hush.density
show.impact -> hard.in; hard -> hush.vel
air = faust(code=${JSON.stringify(BREATH)})
up -> air.swell
mixL = mix(g1=1, g2=1)
mixR = mix(g1=1, g2=1)
hush.out1 -> mixL.in1; air.out1 -> mixL.in2
hush.out2 -> mixR.in1; air.out2 -> mixR.in2
room = faust(code=${JSON.stringify(ROOM)})
mixL -> room.in1; mixR -> room.in2
spk = audio_out(gain=0.9)
room.out1 -> spk.left; room.out2 -> spk.right
show.orbit @ 0..14 ramp -30..15`

const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: veil', ops: low.ops }) as any
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
const out = await s.render()
const failed = Object.entries(out.nodes).filter(([, n]) => n.status !== 'ok' && n.status !== 'cached').map(([id, n]) => `${id}: ${n.error}`)
const hits = out.nodes['show']?.outputs['hits'] as Float64Array | undefined
const perSec = hits ? Array.from({ length: DUR }, (_, sec) => { let n = 0; for (let i = sec * CR; i < (sec + 1) * CR; i++) n += hits[i]! > 0 ? 1 : 0; return n }) : []
const P = await s.motionPoses('show')
// the cloth's lowest and highest points and its free edge's height, each second
const shape = P ? Array.from({ length: Math.floor(P.steps / P.hz) }, (_, sec) => { const k = Math.min(P.steps - 1, Math.round((sec + 1) * P.hz) - 1); let lo = 9, hi = -9; for (let b = 0; b < P.bodies; b++) { const z = P.poses[(k * P.bodies + b) * 7 + 2]!; lo = Math.min(lo, z); hi = Math.max(hi, z) } return `${lo.toFixed(2)}..${hi.toFixed(2)}` }) : null
console.log(JSON.stringify({ failed, ms: Math.round(out.ms), vertices: P?.bodies, frames: P?.steps, hz: P?.hz, touches_per_s: perSec, z_by_second: shape, spk: (await s.probe('spk', 'out_left', 8) as any).line }, null, 1))
console.log('ok', s.store.current.head.hash)
s.close()
