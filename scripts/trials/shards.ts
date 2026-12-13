/**
 * Shards — a work (not a test): a glass sphere, already broken, hangs in a dark stone room in a single low shaft
 * of light. Its shards are let go from the bottom up, a few at a time, and rain into a shallow basin of dark slate,
 * where they ring, slide and settle into a heap that throws the light about. Path traced: the glass refracts and
 * reflects the room, the shaft and every other shard exactly.
 *
 * Made with: a broken shell written in the field language (a hollow sphere cut by three families of thin planes:
 * each closed cell is a shard; mesh_view `bodies = pieces`), glass matter (transmission, ior 1.5, thickness),
 * rigid bodies (Rapier), a release written into the form (a shard's rest height decides when it falls), slate and
 * the room's floor as surface laws, the strike rung as glass (Faust modal partials of a thin shell, pitch from the
 * shard struck), a long stone room (zita-rev1), a slow orbit, path traced frames (three-gpu-pathtracer) denoised
 * (Open Image Denoise).
 *   node scripts/trials/shards.ts <dir>         RENAT_PATH_SAMPLES (default 0: raster) for a traced film
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'

const CR = 200, AR = 48000, DUR = 14
const s = Session.create(process.argv[2] ?? 'trial-shards', 'shards', 'Shards')

// the broken sphere: a shell of radius 0.32 m, 14 mm thick, cut by three families of planes (10 cm apart, 2 cm
// gaps (1 cm jammed: a shard's sweep met the one below at once each step and stopped it): wider than two cells of the mesh, so they part; and small enough that a shard's bulge, 4 mm, stays inside
// the gap — a shard collides as its convex hull, and larger curved shards' hulls overlapped their neighbours') turned against each other, so the cells are irregular shards; it hangs at the origin, the basin below
// each family's planes bent by the work's fractal noise, so the shards are irregular (straight cuts made a lattice)
const CUT = (a: string) => `(abs(fract((${a} + 0.035 * fbm(p * 7.0)) * 10.0) - 0.5) * 0.1 - 0.01)`
const SHELL = `max(abs(length(p) - 0.32) - 0.007, -min(min(${CUT('(0.80 * p.x + 0.36 * p.y + 0.48 * p.z)')}, ${CUT('(-0.30 * p.x + 0.88 * p.y + 0.37 * p.z)')}), ${CUT('(0.17 * p.x - 0.42 * p.y + 0.89 * p.z + 0.13)')}))`
// the basin: a slate dish, shallow, 1.6 m across, on the floor
const rmax = (a: string, b: string, r = 0.03) => `(min(max(${a}, ${b}), 0.0) + length(vec3(max(${a} + ${r}, 0.0), max(${b} + ${r}, 0.0), 0.0)) - ${r})`
const BASIN_ONLY = rmax(rmax(rmax('p.z + 1.0 - 0.12 * (p.x * p.x + p.y * p.y)', 'p.z + 0.83'), 'length(vec3(p.x, p.y, 0.0)) - 0.85'), '-1.1 - p.z')
// standing on the room's floor: min(shape, plane) — the floor a half-space and the studio's floor
const BASIN = `min(${BASIN_ONLY}, p.z + 1.05)`
const SLATE = 'mix(vec3(0.018, 0.019, 0.022), vec3(0.06, 0.062, 0.068), smoothstep(-0.4, 0.6, fbm(vec3(p.x * 3.0, p.y * 3.0, p.z * 14.0))))'
const SLATE_B = '0.0008 * fbm(vec3(p.x * 9.0, p.y * 9.0, p.z * 40.0))'
const ROOM_FLOOR = 'mix(vec3(0.010, 0.010, 0.011), vec3(0.03, 0.028, 0.026), smoothstep(-0.5, 0.7, fbm(p * 0.9))) * exp(-0.3 * length(vec3(p.x, p.y, 0.0)))'
// the sphere comes apart from below: a shard falls when the time passes its rest height's turn (lower first; from
// the top, falling shards struck the still hanging ones and threw the heap across the room)
const FALL = 'vec3(0.0, 0.0, -9.8 * step(0.8 + 7.0 * (r.z + 0.33), t)) - 0.3 * v'

// glass struck: the modes of a thin curved shell (ratios 1, 2.32, 4.25, 6.63), high and bright, a long ring;
// the shard struck sets the pitch (an octave from 1.1 kHz), as hard as it met
const GLASS = `import("stdfaust.lib");
piece = hslider("piece",0,0,400,1);
d = hslider("density",0,0,10000,0.01);
v = hslider("vel",0.5,0,1,0.001);
f = 1100 * pow(2, (piece % 12) / 12);   // (the highest partial stays under 16 kHz: above the Nyquist the mode filter is unstable)
strike = (no.noise : abs) > (1 - d * ${CR / AR});
process = strike * v : pm.modalModel(4, (f, f*2.32, f*4.25, f*6.63), (2.8, 1.6, 0.9, 0.5), (1, 0.6, 0.35, 0.2)) * 0.006 <: _, _;`
const ROOM = `import("stdfaust.lib");
process = _,_ <: (*(0.7),*(0.7)), (re.zita_rev1_stereo(60, 150, 6000, 5.5, 4.0, 48000) : *(0.35),*(0.35)) :> _,_;`

const SAMPLES = Number(process.env.RENAT_PATH_SAMPLES ?? 0)
const PIECE = `title "Shards"
clock rate=${CR} duration=${DUR} audio=${AR}
glass = field_mesh(field=${JSON.stringify(SHELL)}, size=0.35, res=128, simplify=0.0005)
show = mesh_view(motion=${JSON.stringify(FALL)}, solid=${JSON.stringify(BASIN)}, bodies=pieces, bounce=0.08, friction=0.6, damping=0.08, motion_hz=240, render="studio", environment=stage, roughness=0.02, metalness=0, clearcoat=0, transmission=1, ior=1.5, thickness=0.006, colour="vec3(0.92, 0.95, 0.97)", solid_surface=${JSON.stringify(SLATE)}, solid_bump=${JSON.stringify(SLATE_B)}, floor_surface=${JSON.stringify(ROOM_FLOOR)}, exposure=1.1, gi=4, reflect=1, tilt=-14, orbit=-20, vignette=0.5, film_grain=0.12, bloom=0.1, path_samples=${SAMPLES})
glass -> show.mesh
ring = faust(code=${JSON.stringify(GLASS)})
hard = map_range(in_min=0, in_max=2.5, out_min=0.06, out_max=1, clamp=true)
show.struck -> ring.piece; show.hits -> ring.density
show.impact -> hard.in; hard -> ring.vel
at = place(x=0, y=1.6, z=0, glide_s=0.01, head=1, max_dist_m=30)
cx = math(op=mul, b=4)
toa = to_audio()
show.centre_x -> cx.a; cx -> toa; toa -> at.x; ring.out1 -> at.in
room = faust(code=${JSON.stringify(ROOM)})
at.left -> room.in1; at.right -> room.in2
spk = audio_out(gain=0.9)
room.out1 -> spk.left; room.out2 -> spk.right
show.orbit @ 0..14 ramp -20..35
show.aim @ 0..14 ramp 0.3..-0.75
show.zoom @ 0..14 ramp 0.9..1.35`

const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: shards', ops: low.ops }) as any
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
const out = await s.render()
const failed = Object.entries(out.nodes).filter(([, n]) => n.status !== 'ok' && n.status !== 'cached').map(([id, n]) => `${id}: ${n.error}`)
const hits = out.nodes['show']?.outputs['hits'] as Float64Array | undefined
const perSec = hits ? Array.from({ length: DUR }, (_, sec) => { let n = 0; for (let i = sec * CR; i < (sec + 1) * CR; i++) if (hits[i]! > 0) n++; return n }) : []
const P = await s.motionPoses('show')
const end = P ? (() => { const k = P.steps - 1; let lo = 9, hi = -9, rr = 0; for (let b = 0; b < P.bodies; b++) { const o = (k * P.bodies + b) * 7; lo = Math.min(lo, P.poses[o + 2]!); hi = Math.max(hi, P.poses[o + 2]!); rr = Math.max(rr, Math.hypot(P.poses[o]!, P.poses[o + 1]!)) } return { z: `${lo.toFixed(2)}..${hi.toFixed(2)}`, r_max: +rr.toFixed(2) } })() : null
console.log(JSON.stringify({ failed, ms: Math.round(out.ms), shards: P?.bodies, knocks_per_s: perSec, end, spk: (await s.probe('spk', 'out_left', 8) as any).line }, null, 1))
console.log('ok', s.store.current.head.hash)
s.close()
