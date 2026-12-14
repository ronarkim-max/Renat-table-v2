/**
 * Lanterns — a work (not a test). Night on a shore of black sand among a few dark stones. Seven paper lanterns lie
 * among the stones, already lit. One by one they lift on their own warm air and drift up and away on a slow night
 * wind, lighting the stones and the sand below them as they go — their light is the only light there is; the sky is
 * the faint glow long after sunset. When two lanterns touch, they knock softly: a low wooden tone each.
 *
 * What it needs (mesh_view 0.1.35–0.1.40): things that are lights (`emission`, path traced as light sources: the
 * lanterns light the stones), a world's own field (`world_field`, the night wind on every lantern), each lantern
 * released by its own force at its own moment (pieces in one Rapier world, landing on and leaving the still stones),
 * each thing its own voice (`struck_part`).
 *   node scripts/trials/lanterns.ts <dir>        RENAT_PATH_SAMPLES (default 0: raster) for a traced film
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'

const CR = 200, AR = 48000, DUR = 14
const s = Session.create(process.argv[2] ?? 'trial-lanterns', 'lanterns', 'Lanterns')

// stones: four rounded boulders half in the sand, roughened by the work's noise
const stone = (x: number, y: number, r: number, sq: number) => `(length(vec3((p.x - ${x}) / ${1 + sq}, p.y - ${y}, p.z / ${1 - sq * 0.6})) - ${r} + 0.02 * fbm(p * 6.0))`
const STONES = [stone(-0.55, 0.25, 0.28, 0.3), stone(0.35, 0.45, 0.2, 0.1), stone(0.1, -0.35, 0.16, 0.4), stone(0.75, -0.1, 0.12, 0.2)].reduce((a, b) => `min(${a}, ${b})`)
const STONE = 'mix(vec3(0.03, 0.03, 0.032), vec3(0.11, 0.105, 0.1), smoothstep(-0.3, 0.6, fbm(p * 5.0))) * (0.8 + 0.2 * smoothstep(0.0, 0.3, cells(p * 14.0)))'
const STONE_B = '0.004 * fbm(p * 12.0) + 0.0015 * smoothstep(0.0, 0.3, cells(p * 30.0))'
const SAND = 'mix(vec3(0.006, 0.0055, 0.005), vec3(0.02, 0.018, 0.016), smoothstep(-0.5, 0.6, fbm(p * 30.0)))'
const SAND_B = '0.0012 * fbm(p * 40.0)'
// seven lanterns: paper cylinders 16 cm across, 22 cm high, rounded, resting among the stones
// (on a 25 cm grid offset by half a cell: each lantern lies inside one cell, so its release time below is the same
// at every point of it — computed from the rest position r, which differs across a lantern)
const spots = [[-0.125, 0.125], [0.125, 0.375], [-0.375, -0.375], [0.375, 0.125], [-0.125, -0.125], [0.375, -0.375], [-0.625, -0.125]]
const LANTERNS = spots.map(([x, y], k) => `(length(vec3(max(length(vec3(p.x - ${x}, p.y - ${y}, 0.0)) - 0.065, 0.0), max(abs(p.z - ${(0.12 + 0.01 * k).toFixed(3)}) - 0.095, 0.0), 0.0)) - 0.015)`).reduce((a, b) => `min(${a}, ${b})`)
// each lantern's own warm air: it lifts when the time passes its turn (from its rest position), against air drag
const LIFT = 'vec3(0.0, 0.0, 0.75 * step(1.0 + 9.0 * fract(floor(r.x * 4.0 + 8.0) * 0.618 + floor(r.y * 4.0 + 8.0) * 0.414), t)) - vec3(0.0, 0.0, 9.8) * (1.0 - step(1.0 + 9.0 * fract(floor(r.x * 4.0 + 8.0) * 0.618 + floor(r.y * 4.0 + 8.0) * 0.414), t)) - 1.2 * v'
// the night wind, the world's field: on every lantern, slow and turning, stronger higher up
const WIND = 'vec3(0.35 + 0.5 * fbm(vec3(p.x * 0.4, p.y * 0.4, t * 0.12)), 0.15 * fbm(vec3(p.y * 0.5, t * 0.1, 1.7)), 0.0) * smoothstep(0.3, 1.5, p.z)'
// the paper's light: warm, flickering with the flame (fbm of time), brighter at the middle of each lantern
const GLOW = 'vec3(1.5, 0.62, 0.16) * (0.75 + 0.25 * fbm(vec3(floor(p.x * 8.0), floor(p.y * 8.0), t * 5.0))) * (0.6 + 0.4 * smoothstep(0.09, 0.0, abs(fract(p.z * 4.0) - 0.5) * 0.2))'
const PAPER = 'vec3(0.85, 0.62, 0.34) * (0.9 + 0.1 * sin(p.z * 120.0))'

// a knock of paper and bamboo when lanterns touch (low wooden modes, the struck lantern's pitch), the wind's hush
const SOUND = `import("stdfaust.lib");
piece = hslider("piece",0,0,4000,1);
part = hslider("part",0,0,8,1);
d = hslider("density",0,0,100000,0.01);
v = hslider("vel",0.5,0,1,0.001);
f = 180 * pow(2, (piece % 7) * 2 / 12);
knock = (no.noise : abs) > (1 - min(d, 3) * ${CR / AR}) : *(v * (part == 1));
wood = knock : pm.modalModel(3, (f, f*2.76, f*5.4), (0.25, 0.12, 0.06), (1, 0.4, 0.2)) * 0.05;
wind = no.pink_noise * 0.12 : fi.lowpass(2, 500) : *(0.6 + 0.4 * os.osc(0.07));
process = wood + wind <: _, _;`
const ROOM = `import("stdfaust.lib");
process = _,_ <: (*(0.8),*(0.8)), (re.zita_rev1_stereo(60, 300, 5000, 6.0, 5.0, 48000) : *(0.3),*(0.3)) :> _,_;`

const SAMPLES = Number(process.env.RENAT_PATH_SAMPLES ?? 0)
const PIECE = `title "Lanterns"
clock rate=${CR} duration=${DUR} audio=${AR}
stonesm = field_mesh(field=${JSON.stringify(STONES)}, size=1.0, res=112, simplify=0.0006)
lanternsm = field_mesh(field=${JSON.stringify(LANTERNS)}, size=0.8, res=128, simplify=0.0005)
lanterns = mesh_view(motion=${JSON.stringify(LIFT)}, bodies=pieces, bounce=0.1, friction=0.6, render="studio", roughness=0.8, metalness=0, clearcoat=0, sheen=0.3, surface=${JSON.stringify(PAPER)}, emission=${JSON.stringify(GLOW)})
lanternsm -> lanterns.mesh
night = mesh_view(solid="p.z", world_field=${JSON.stringify(WIND)}, damping=0.05, motion_hz=120, render="studio", environment=sky, sun_elevation=-6, sun_azimuth=-120, haze=2, clouds=0.2, exposure=1.3, roughness=0.9, metalness=0, clearcoat=0, surface=${JSON.stringify(STONE)}, bump=${JSON.stringify(STONE_B)}, floor_surface=${JSON.stringify(SAND)}, floor_bump=${JSON.stringify(SAND_B)}, gi=4, bloom=0.35, vignette=0.6, film_grain=0.15, tilt=-10, orbit=-35, path_samples=${SAMPLES})
stonesm -> night.mesh
lanterns.thing -> night.with1
snd = faust(code=${JSON.stringify(SOUND)})
hard = map_range(in_min=0, in_max=1.0, out_min=0.1, out_max=1, clamp=true)
night.struck -> snd.piece; night.struck_part -> snd.part; night.hits -> snd.density
night.impact -> hard.in; hard -> snd.vel
room = faust(code=${JSON.stringify(ROOM)})
snd.out1 -> room.in1; snd.out2 -> room.in2
spk = audio_out(gain=0.9)
room.out1 -> spk.left; room.out2 -> spk.right
night.orbit @ 0..14 ramp -35..-5
night.aim @ 0..14 ramp 0.0..1.3
night.zoom @ 0..14 ramp 1.1..0.7`

const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: lanterns', ops: low.ops }) as any
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
const out = await s.render()
const failed = Object.entries(out.nodes).filter(([, n]) => n.status !== 'ok' && n.status !== 'cached').map(([id, n]) => `${id}: ${n.error}`)
const shown = out.nodes['night']?.outputs['shown'] as { vertices: unknown[]; parts?: { count: number; body?: { bodies: string } }[] } | undefined
const P = await s.motionPoses('night')
const k = P ? P.steps - 1 : 0
const lz = P ? [...new Set(P.owner.slice(shown!.parts![0]!.count))].map(b => +P.poses[(k * P.bodies + b) * 7 + 2]!.toFixed(2)) : []
console.log(JSON.stringify({ failed, ms: Math.round(out.ms), vertices: shown?.vertices.length, parts: shown?.parts?.map(q => `${q.body?.bodies}:${q.count}`), bodies: P?.bodies, lanterns_end_z: lz, spk: (await s.probe('spk', 'out_left', 8) as any).line }, null, 1))
console.log('ok', s.store.current.head.hash)
s.close()
