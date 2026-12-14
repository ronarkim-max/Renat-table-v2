/**
 * Still Life with Veil — a work (not a test). A black studio, a slate plinth, a hammered brass bowl. Five glass
 * marbles drop into the bowl one after another, ring against the brass and each other and come to rest. Then a sheet
 * of crimson silk drifts down out of the dark and covers everything: the bowl, the marbles, the plinth's edge — and
 * the ringing is smothered into the hush of cloth. Path traced: the glass refracts the brass and the strip lights,
 * the brass reflects the glass, the silk takes the shape of what it covers.
 *
 * What it needs that no single view could do before (mesh_view 0.1.35–0.1.36, one world of things): four things of
 * different matter in one world — a still plinth and a still bowl (their own exact surfaces), glass marbles moving as
 * rigid bodies, silk as a soft body — each with its own material, surface laws and force, and all of them moving in
 * one physical world (Jolt: the silk drapes over the bowl and the marbles; the marbles land in the bowl).
 *
 * Made with: field-language forms (a rounded slab, a hemispherical shell, five spheres), `sheet` for the silk,
 * forces written per thing (each marble released at its own moment by its rest height; the silk released at 6.5 s
 * into a slow fall with air drag), brass and silk as surface laws (hammer dents from Worley cells, a satin weave),
 * glass matter (transmission, ior 1.5), a photographer's dark-field stage, each thing's own sound (every contact rung
 * through its material's measured modes: mesh_view 0.1.41) and a Faust hush under the silk, a slow orbit, path traced frames (three-gpu-pathtracer + Open Image Denoise).
 *   node scripts/trials/still-life.ts <dir>        RENAT_PATH_SAMPLES (default 0: raster) for a traced film
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'

const CR = 200, AR = 48000, DUR = 12
const s = Session.create(process.argv[2] ?? 'trial-still-life', 'still-life', 'Still Life with Veil')

// the plinth: a slab of slate 0.9 m square, 0.3 m high, edges rounded 2 cm, its top at z = 0, on the studio's floor
// (edges rounded 4 cm: on 2 cm corners the silk's vertices caught and the corners showed through as dark points)
const PLINTH = 'length(vec3(max(abs(p.x) - 0.41, 0.0), max(abs(p.y) - 0.41, 0.0), max(abs(p.z + 0.15) - 0.11, 0.0))) - 0.04'
const SLATE = 'mix(vec3(0.020, 0.021, 0.024), vec3(0.055, 0.057, 0.062), smoothstep(-0.4, 0.6, fbm(vec3(p.x * 4.0, p.y * 4.0, p.z * 16.0))))'
const SLATE_B = '0.0004 * fbm(vec3(p.x * 30.0, p.y * 30.0, p.z * 90.0))'
// the bowl: a heavy hemispherical shell of brass, 0.4 m across, 18 mm thick (a cloth meets a thin shell's two faces at
// once and slipped through its wall), with a rolled lip (2.8 cm round: a rim thinner than the silk's cells stood
// through it), standing on the plinth
const BOWL = 'min(max(abs(length(p - vec3(0.0, 0.0, 0.215)) - 0.2) - 0.009, p.z - 0.15), length(vec3(length(vec3(p.x, p.y, 0.0)) - 0.188, 0.0, p.z - 0.15)) - 0.014)'
// brass, hammered: warm metal, darker in the dents (Worley cells), the dents' relief
const BRASS = 'mix(vec3(0.62, 0.42, 0.16), vec3(0.86, 0.66, 0.32), smoothstep(0.0, 0.25, cells(p * 34.0))) * (0.9 + 0.1 * fbm(p * 12.0))'
const DENTS = '0.0012 * smoothstep(0.0, 0.25, cells(p * 34.0))'
// five marbles, 3.2 cm, above the bowl at different heights (each released when the time passes its own height's turn)
const at = [[0.03, 0.02, 0.55], [-0.06, 0.04, 0.72], [0.05, -0.05, 0.9], [-0.02, -0.07, 1.08], [0.08, 0.06, 1.26]]
const MARBLES = at.map(([x, y, z]) => `length(p - vec3(${x}, ${y}, ${z})) - 0.032`).reduce((a, b) => `min(${a}, ${b})`)
const DROP = 'vec3(0.0, 0.0, -9.8 * step(0.4 + 2.4 * (r.z - 0.55), t)) - 0.05 * v'
const GLASS_TINT = 'mix(vec3(0.82, 0.92, 0.95), vec3(0.95, 0.97, 0.9), 0.5 + 0.5 * sin(p.z * 60.0))'
// the silk: 1.5 m square, 2.2 m up in the dark; let go at 5 s into a slow fall (air drag: it comes down at under 2 m/s, as silk does — faster, it passed
// through the bowl's wall between two steps), with a slight drift
const DRAPE = 'vec3(0.8 * sin(1.3 * t + p.y * 2.0), 0.3, -9.8) * step(5.0, t) - 5.0 * v * step(5.0, t)'
// (deeper: traced with its sheen, 0.13 read as pink on the PC film)
const CRIMSON = 'vec3(0.075, 0.0015, 0.006) * (0.85 + 0.15 * fbm(p * 7.0))'
const FLOOR = 'vec3(0.006, 0.006, 0.007) * (0.8 + 0.2 * fbm(p * 1.5))'

// each thing its own sound (mesh_view 0.1.41): every strike and every slide of every thing rung through the measured
// modes of what it is made of (brass bowl, glass marbles, slate plinth; the silk's touches as fabric) — not one signal
// voiced by hand. A hush of air under the silk's fall (the silk's touches, struck_part 3) stays a Faust voice, laid over the world's sound.
const HUSH = `import("stdfaust.lib");
part = hslider("part",0,0,8,1);
d = hslider("density",0,0,100000,0.01);
v = hslider("vel",0.5,0,1,0.001);
hush = no.noise * (d * 0.002 * (part == 3) : min(1) : si.smooth(0.9992)) : fi.resonbp(700 + 1400 * v, 0.8, 1) * 1.2;
process = _, _, (hush <: _, _) :> _, _;`
const ROOM = `import("stdfaust.lib");
process = _,_ <: (*(0.75),*(0.75)), (re.zita_rev1_stereo(40, 200, 6000, 3.4, 2.8, 48000) : *(0.3),*(0.3)) :> _,_;`
const SAMPLES = Number(process.env.RENAT_PATH_SAMPLES ?? 0)
const PIECE = `title "Still Life with Veil"
clock rate=${CR} duration=${DUR} audio=${AR}
slab = field_mesh(field=${JSON.stringify(PLINTH)}, size=0.5, res=96, simplify=0.0004)
bowlm = field_mesh(field=${JSON.stringify(BOWL)}, size=0.26, res=112, simplify=0.0003)
marblesm = field_mesh(field=${JSON.stringify(MARBLES)}, size=1.4, res=128, simplify=0.0004)
silkm = sheet(width=1.5, length=1.5, cells=60, height=2.2)
bowl = mesh_view(render="studio", roughness=0.24, metalness=1, clearcoat=0, surface=${JSON.stringify(BRASS)}, bump=${JSON.stringify(DENTS)}, bounce=0.25, friction=0.4, sound="brass", resonance=1.6)
bowlm -> bowl.mesh
marbles = mesh_view(motion=${JSON.stringify(DROP)}, bodies=pieces, bounce=0.35, friction=0.3, render="studio", roughness=0.02, metalness=0, clearcoat=0, transmission=1, ior=1.5, thickness=0.06, surface=${JSON.stringify(GLASS_TINT)}, sound="glass")
marblesm -> marbles.mesh
silk = mesh_view(motion=${JSON.stringify(DRAPE)}, bodies=soft, limp=12, stretch=0.3, bounce=0, friction=0.7, render="studio", roughness=0.5, metalness=0, clearcoat=0, sheen=0.08, surface=${JSON.stringify(CRIMSON)}, sound="silk", sound_gain=0.5)
silkm -> silk.mesh
show = mesh_view(solid="p.z + 0.3", damping=0.05, motion_hz=120, render="studio", environment=stage, roughness=0.7, metalness=0, clearcoat=0.1, surface=${JSON.stringify(SLATE)}, bump=${JSON.stringify(SLATE_B)}, floor_surface=${JSON.stringify(FLOOR)}, exposure=1.15, gi=4, reflect=1, tilt=-16, orbit=-30, vignette=0.55, film_grain=0.1, bloom=0.12, path_samples=${SAMPLES}, sound="slate", ground_sound="stone")
slab -> show.mesh
bowl.thing -> show.with1
marbles.thing -> show.with2
silk.thing -> show.with3
hush = faust(code=${JSON.stringify(HUSH)})
hard = map_range(in_min=0, in_max=2.5, out_min=0.05, out_max=1, clamp=true)
show.struck_part -> hush.part; show.hits -> hush.density
show.impact -> hard.in; hard -> hush.vel
world = world_sound(gain=1)
show.sounds -> world.sounds
room = faust(code=${JSON.stringify(ROOM)})
world.left -> hush.in1; world.right -> hush.in2
hush.out1 -> room.in1; hush.out2 -> room.in2
spk = audio_out(gain=0.9)
room.out1 -> spk.left; room.out2 -> spk.right
show.orbit @ 0..12 ramp -30..12
show.aim @ 0..12 ramp 0.35..0.05
show.zoom @ 0..12 ramp 1.2..1.5`

const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: still life', ops: low.ops }) as any
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
const out = await s.render()
const failed = Object.entries(out.nodes).filter(([, n]) => n.status !== 'ok' && n.status !== 'cached').map(([id, n]) => `${id}: ${n.error}`)
const hits = out.nodes['show']?.outputs['hits'] as Float64Array | undefined
const perSec = hits ? Array.from({ length: DUR }, (_, sec) => { let n = 0; for (let i = sec * CR; i < (sec + 1) * CR; i++) n += hits[i]!; return n }) : []
const shown = out.nodes['show']?.outputs['shown'] as { vertices: unknown[]; parts?: { count: number; body?: { bodies: string } }[] } | undefined
const P = await s.motionPoses('show')
console.log(JSON.stringify({ failed, ms: Math.round(out.ms), vertices: shown?.vertices.length, parts: shown?.parts?.map(q => `${q.body?.bodies}:${q.count}`), bodies: P?.bodies, frames: P?.steps, hz: P?.hz, hits_per_s: perSec, spk: (await s.probe('spk', 'out_left', 8) as any).line }, null, 1))
if (P) {
  // where things end: the marbles (in the bowl?), the silk's highest and lowest points
  const k = P.steps - 1, z = (b: number) => P.poses[(k * P.bodies + b) * 7 + 2]!
  const nParts = shown!.parts!.map(q => q.count), m0 = nParts[0]! + nParts[1]!, s0 = m0 + nParts[2]!
  const marbleBodies = [...new Set(P.owner.slice(m0, s0))]
  const silkZ = P.owner.slice(s0).map(z)
  console.log(JSON.stringify({ marbles_z: marbleBodies.map(b => +z(b).toFixed(3)), marbles_r: marbleBodies.map(b => +Math.hypot(P.poses[(k * P.bodies + b) * 7]!, P.poses[(k * P.bodies + b) * 7 + 1]!).toFixed(3)), silk_z: [+Math.min(...silkZ).toFixed(3), +Math.max(...silkZ).toFixed(3)] }))
}
console.log('ok', s.store.current.head.hash)
s.close()
