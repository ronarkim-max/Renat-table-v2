/**
 * Living Skin — an experimental work: a skin that eats sound. Stones fall, one by one, on a slate; each strike is heard
 * as its material (0.1.41). The strikes are also food: they raise the feed of a reaction–diffusion living on a second
 * form (0.1.43 bodies = field: Gray–Scott written in the field language), so after each impact the spots on the skin
 * divide and spread; the skin rises where it lives. Its living matter (the mean of the second channel) is heard as a
 * drone that thickens as the skin fills. Physics → sound → field → form → sound, through the graph's own edges.
 *   node scripts/trials/living-skin.ts <dir>
 * STATE=1 (V2-IMPL-70): the skin's colour and light are its own life — the surface law reads r (the same state that
 * lifts the skin and is heard as the drone): flesh where the matter b = r.y is, pale where it is not, and a glow where it
 * is dense. Without it, the first version (a fixed fbm pattern) as it was.
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'

const DUR = 20, CR = 100, AR = 48000
const s = Session.create(process.argv[2] ?? 'trial-living-skin', 'living-skin', 'Living Skin')
// seven stones in a row above the slate, each let go at its own moment (its place along x, whole per stone: a stone
// is 6 cm, a slot 8 cm), 2.4 s apart
const stones = Array.from({ length: 7 }, (_, i) => `length(p - vec3(${(-0.24 + i * 0.08).toFixed(2)}, ${(Math.sin(i * 1.7) * 0.15).toFixed(3)}, 0.45)) - 0.03`).reduce((a, b) => `min(${a}, ${b})`)
const DROP = 'vec3(0.0, 0.0, -9.8 * step(1.0 + 2.4 * floor((r.x + 0.28) / 0.08), t)) - 0.3 * v'
// Gray–Scott: a = r.x, b = r.y; feed rises with the strikes (s1), the skin's own clock is ×480 (8 substeps a step)
const LAW = 'vec3(0.64 * l.x - r.x * r.y * r.y + (0.026 + 0.03 * min(s1, 1.0)) * (1.0 - r.x), 0.32 * l.y + r.x * r.y * r.y - (0.026 + 0.03 * min(s1, 1.0) + 0.055) * r.y, 0.0) * 480.0'
const START = 'vec3(1.0, 0.0, 0.0) + vec3(-0.5, 0.25, 0.0) * step(0.45, fbm(p * 5.0))'
const STATE = process.env.STATE === '1'
const SURFACE = STATE ? 'mix(vec3(0.93, 0.86, 0.74), vec3(0.62, 0.16, 0.12), smoothstep(0.04, 0.22, r.y)) * (0.8 + 0.4 * r.x)' : 'mix(vec3(0.75, 0.32, 0.24), vec3(0.95, 0.85, 0.7), smoothstep(-0.1, 0.1, fbm(p * 8.0)))'
const EMIT = STATE ? ` emission=${JSON.stringify('vec3(1.0, 0.42, 0.16) * 2.5 * smoothstep(0.24, 0.36, r.y)')}` : ''
const DRONE = `import("stdfaust.lib");
m = hslider("matter",0,0,1,0.0001) : si.smooth(0.999);
f = 55;
drone = (os.sawtooth(f) + os.sawtooth(f * 1.5017) * m * 2 + os.sawtooth(f * 2.003) * m) : fi.resonlp(200 + 3000 * m, 1.5, 1) * (0.03 + 0.25 * m);
// the world's strikes come in and pass through; the skin's drone is laid under them
process = _, _, (drone <: _, _) :> _, _;`
const MIX = `import("stdfaust.lib");
process = _,_ <: (*(0.8),*(0.8)), (re.zita_rev1_stereo(30, 200, 6000, 3.0, 2.5, 48000) : *(0.3),*(0.3)) :> _,_;`
const PIECE = `title "Living Skin"
clock rate=${CR} duration=${DUR} audio=${AR}
slabm = field_mesh(field="max(max(abs(p.x) - 0.4, abs(p.y) - 0.4), abs(p.z) - 0.02)", size=0.5, res=40)
slab = mesh_view(sound="slate", motion_hz=120)
slabm -> slab.mesh
stonesm = field_mesh(field=${JSON.stringify(stones)}, size=0.5, res=110)
stones = mesh_view(motion=${JSON.stringify(DROP)}, bodies=pieces, bounce=0.3, friction=0.5, sound="stone")
stonesm -> stones.mesh
stones.thing -> slab.with1
world = world_sound(gain=1)
slab.sounds -> world.sounds
feed = map_range(in_min=0, in_max=2, out_min=0, out_max=1, clamp=true)
slab.impact -> feed.in
skinm = field_mesh(field="length(p) - 0.45 + 0.05 * fbm(p * 3.0)", size=0.6, res=40)
skin = mesh_view(bodies=field, motion=${JSON.stringify(LAW)}, field_start=${JSON.stringify(START)}, field_height=-0.06, field_sub=8, motion_hz=60, render="studio", environment=stage, roughness=0.45, clearcoat=0.6, surface=${JSON.stringify(SURFACE)}${EMIT}, exposure=1.1, tilt=10, orbit=0)
skinm -> skin.mesh
feed -> skin.s1
drone = faust(code=${JSON.stringify(DRONE)})
mat = map_range(in_min=0, in_max=0.25, out_min=0, out_max=1, clamp=true)
skin.field_b -> mat.in; mat -> drone.matter
mix = faust(code=${JSON.stringify(MIX)})
world.left -> drone.in1; world.right -> drone.in2
drone.out1 -> mix.in1; drone.out2 -> mix.in2
spk = audio_out(gain=0.7)
mix.out1 -> spk.left; mix.out2 -> spk.right
skin.orbit @ 0..${DUR} ramp 0..120`
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: living skin', ops: low.ops }) as any
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
const out = await s.render()
const failed = Object.entries(out.nodes).filter(([, n]) => n.status !== 'ok' && n.status !== 'cached').map(([id, n]) => `${id}: ${n.error}`)
const fb = out.nodes['skin']?.outputs['field_b'] as Float64Array | undefined
const ev = await s.worldEvents('slab', { kind: 'strike', min_speed: 0.5 })
console.log(JSON.stringify({ failed, ms: Math.round(out.ms), strikes: ev?.events.map(e => +e.t.toFixed(2)), matter_per_2s: fb ? Array.from({ length: DUR / 2 }, (_, k) => +fb[k * 2 * CR]!.toFixed(4)) : null, spk: (await s.probe('spk', 'out_left', 8) as any).line }, null, 1))
console.log('ok', s.store.current.head.hash)
s.close()
