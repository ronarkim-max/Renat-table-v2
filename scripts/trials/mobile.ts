/**
 * Mobile — a hanging sculpture of arms and plates joined at their ends (mesh_view joints: balls), turning in a
 * slow draught.
 *
 * One field makes five pieces: a top arm hung from the ceiling by its stem, a plate at its left end, a second arm
 * at its right end, and two plates on that one. Each joint is where two pieces come within reach of each other
 * at rest, so the form decides how it hangs: arms that are not balanced tip until they are. A draught — drag
 * toward a slowly turning wind — sets it rotating and swinging. When plates meet they ring (`struck` picks the
 * plate's own pitch), and the place of the whole (its centre) moves a soft chord across the space.
 *
 * Different from the earlier works: a balanced, jointed sculpture (not a heap, tower, tray or chimes); slow
 * rotation as the main event, with sound as rare punctuation; colour and sky; causality that runs through the
 * balance of the form itself. The draught drags the lower plates harder than the arms (as broad plates catch more
 * air than thin rods), so its pull turns the sculpture.
 *   node scripts/trials/mobile.ts <dir>
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'

const CR = 200, AR = 48000, DUR = 20
const s = Session.create(process.argv[2] ?? 'trial-mobile', 'mobile', 'Mobile')

// a rod along x from a to b at height z (radius 1.6 cm; a stem stops 3.5 cm below the rod it hangs from — two
// cells of the field's grid, so they stay two pieces — and the joint reaches across); a stem straight up from (x, z0) to z1; a plate (a flat disc
// facing y) of radius r at (x, z)
const rod = (a: number, b: number, z: number) => `max(length(vec3(0, p.y, p.z - (${z}))) - 0.016, abs(p.x - (${(a + b) / 2})) - ${(b - a) / 2})`
const stem = (x: number, z0: number, z1: number) => `max(length(vec3(p.x - (${x}), p.y, 0)) - 0.016, abs(p.z - (${(z0 + z1) / 2})) - ${(z1 - z0) / 2})`
const plate = (x: number, z: number, r: number) => `max(length(vec3(p.x - (${x}), 0, p.z - (${z}))) - ${r}, abs(p.y) - 0.01)`
const parts = [
  `min(${rod(-0.62, 0.62, 0.78)}, ${stem(0.08, 0.78, 0.975)})`, // top arm: hung off-centre, so it tips to balance
  `min(${plate(-0.62, 0.5, 0.17)}, ${stem(-0.62, 0.5, 0.729)})`, // left plate on a stem up to the arm's end
  `min(${rod(0.3, 0.95, 0.42)}, ${stem(0.62, 0.42, 0.729)})`, // second arm, hung from the top arm's right end
  `min(${plate(0.3, 0.2, 0.12)}, ${stem(0.3, 0.2, 0.369)})`,
  `min(${plate(0.95, 0.16, 0.14)}, ${stem(0.95, 0.16, 0.369)})`,
]
const join = (xs: string[]): string => xs.length === 1 ? xs[0]! : `min(${join(xs.slice(0, xs.length >> 1))}, ${join(xs.slice(xs.length >> 1))})`

// a struck plate: a bright gong-like ring; one pitch per piece (0 the top arm, 1..4 plates and the second arm)
const RING = `import("stdfaust.lib");
piece = hslider("piece",0,0,4,1);
d = hslider("density",0,0,10000,0.01);
v = hslider("vel",0.5,0,1,0.001);
f = ba.selectn(5, int(piece), 311.1, 466.2, 415.3, 622.3, 554.4);
strike = (no.noise : abs) > (1 - d * ${CR / AR});
process = strike * v : pm.modalModel(4, (f, f*1.51, f*2.33, f*3.17), (3.0, 2.0, 1.2, 0.7), (1, 0.6, 0.35, 0.2)) * 0.03 <: _, _;`
// a soft chord that follows where the sculpture is
const PAD = `import("stdfaust.lib");
x = hslider("x",0,-1,1,0.001) : si.smoo;
v(f) = os.triangle(f) * 0.5 + os.triangle(f * 1.003) * 0.5;
process = (v(155.6) + v(207.7) * (0.5 + 0.5 * x) + v(233.1) * (0.5 - 0.5 * x)) * 0.025 <: _, _;`

const PIECE = `title "Mobile"
clock rate=${CR} duration=${DUR} audio=${AR}
form = field_mesh(field=${JSON.stringify(join(parts))}, size=1.05, res=128)
wx = noise(rate=0.15, amp=0.3)
wy = noise(rate=0.11, amp=0.3)
show = mesh_view(motion="(0.6 + 5.0 * (1.0 - r.z)) * (vec3(s1, s2, 0.0) - v) + vec3(0.0, 0.0, -9.8)", solid="1.0 - p.z", bounce=0.4, friction=0.2, damping=0.08, motion_hz=240, bodies=pieces, joints=balls, reach=0.05, render="studio", environment=sky, sun_elevation=38, sun_azimuth=20, haze=2, clouds=0.3, metalness=0.85, roughness=0.3, clearcoat=0.3, hue=0.07, gi=6, tilt=-22)
form -> show.mesh; wx -> show.s1; wy -> show.s2
ring = faust(code=${JSON.stringify(RING)})
hard = map_range(in_min=0, in_max=1.0, out_min=0.2, out_max=1, clamp=true)
show.struck -> ring.piece; show.hits -> ring.density
show.impact -> hard.in; hard -> ring.vel
pad = faust(code=${JSON.stringify(PAD)})
px = map_range(in_min=-0.3, in_max=0.3, out_min=-1, out_max=1, clamp=true)
show.centre_x -> px.in; px -> pad.x
at = place(x=0, y=1.6, z=0, glide_s=0.02, head=1, max_dist_m=30)
cx = math(op=mul, b=5)
toa = to_audio()
show.centre_x -> cx.a; cx -> toa; toa -> at.x; ring.out1 -> at.in
mix = mix(g1=1, g2=1, g3=0.6, g4=0.6, g5=0, g6=0)
at.left -> mix.in1; at.right -> mix.in2; pad.out1 -> mix.in3; pad.out2 -> mix.in4
spk = audio_out(gain=0.7)
mix -> spk.left, spk.right
wx.amp @ 0..6 ramp 0.3..1.5
wx.amp @ 14..${DUR} ramp 1.5..0.2
wy.amp @ 0..6 ramp 0.3..1.2
show.sun_elevation @ 0..${DUR} ramp 38..20
show.orbit @ 0..${DUR} ramp -40..50
`
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: mobile', ops: low.ops }) as any
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
const out = await s.render()
const failed = Object.entries(out.nodes).filter(([, n]) => n.status !== 'ok' && n.status !== 'cached').map(([id, n]) => `${id}: ${n.error}`)
const hits = out.nodes['show']?.outputs['hits'] as Float64Array | undefined, st = out.nodes['show']?.outputs['struck'] as Float64Array | undefined
const per = (a: Float64Array | undefined, k: number) => a ? Array.from({ length: k }, (_, i) => { let x = 0; for (let j = Math.floor(i * a.length / k); j < Math.floor((i + 1) * a.length / k); j++) x += a[j]!; return Math.round(x) }) : []
const P = await s.motionPoses('show')
// how far each piece turned about the vertical over the piece (from its last pose), and how low the lowest one hangs
const turns = P ? Array.from({ length: P.bodies }, (_, b) => { const o = ((P.steps - 1) * P.bodies + b) * 7; return +(2 * Math.atan2(P.poses[o + 5]!, P.poses[o + 6]!) * 180 / Math.PI).toFixed(0) }) : []
const lowest = P ? Math.min(...Array.from({ length: P.bodies }, (_, b) => P.poses[((P.steps - 1) * P.bodies + b) * 7 + 2]!)) : null
console.log(JSON.stringify({ failed, ms: Math.round(out.ms), pieces: P?.bodies, hits_per_second: per(hits, DUR), struck: st && hits ? [...new Set(Array.from(hits.keys()).filter(i => hits[i]! > 0).map(i => st[i]!))] : [], yaw_deg_at_end: turns, lowest_z_at_end: lowest, spk: (await s.probe('spk', 'out_left', 10) as any).line }, null, 1))
console.log('ok', s.store.current.head.hash)
s.close()
