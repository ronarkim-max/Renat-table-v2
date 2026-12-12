/**
 * Balance — a hinge (mesh_view 0.1.24 joints: hinges).
 *
 * A plank lies across a stone fulcrum, hinged where it rests (it turns only about the fulcrum's edge). Five stones
 * hang above it and are let go one after another — the higher the later (the force reads each piece's rest
 * height: the time is written into the form): each landing tips the plank, which
 * throws or rolls what is on it, and the next stone finds it changed. Every contact sounds at the struck piece's
 * pitch (the plank low, the stones high), placed where the mass is; the fulcrum and floor are drawn as stone.
 *
 * Different from the earlier works: one mechanism (a lever) and a chain of causes, each event changing the next;
 * a short time structure set by heights instead of by a score.
 *   node scripts/trials/balance.ts <dir>
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'

const CR = 200, AR = 48000, DUR = 6
const s = Session.create(process.argv[2] ?? 'trial-balance', 'balance', 'Balance')

// the plank (1.8 m × 0.24 m × 6 cm, its underside 3 cm above the fulcrum's edge) and three stones above it
const plank = 'max(max(abs(p.x) - 0.9, abs(p.y) - 0.12), abs(p.z + 0.49) - 0.03)'
const stone = (x: number, z: number, r: number) => `(length(vec3((p.x - (${x})) / ${r}, (p.y) / ${(r * 0.85).toFixed(3)}, (p.z - (${z})) / ${(r * 0.8).toFixed(3)})) - 1.0) * ${(r * 0.8).toFixed(3)}`
const FORM = `min(min(min(${plank}, ${stone(-0.7, 0.1, 0.11)}), min(${stone(0.62, 0.4, 0.14)}, ${stone(-0.25, 0.7, 0.09)})), min(${stone(0.45, 1.0, 0.12)}, ${stone(-0.55, 1.3, 0.1)}))`
// the ground at z = −1 and the fulcrum: a ridge along y whose edge is at z = −0.55
const GROUND = 'min(p.z + 1.0, max(abs(p.x) * 1.2 + (p.z + 0.55), abs(p.y) - 0.3))'

const KNOCK = `import("stdfaust.lib");
piece = hslider("piece",0,0,5,1);
d = hslider("density",0,0,10000,0.01);
v = hslider("vel",0.5,0,1,0.001);
f = ba.selectn(6, int(piece), 98, 392, 466.16, 523.25, 622.25, 698.46);
strike = (no.noise : abs) > (1 - d * ${CR / AR});
process = strike * v : pm.modalModel(4, (f, f*2.21, f*3.9, f*5.7), (1.4, 0.7, 0.35, 0.2), (1, 0.45, 0.25, 0.12)) * 0.06 <: _, _;`

const PIECE = `title "Balance"
clock rate=${CR} duration=${DUR} audio=${AR}
form = field_mesh(field=${JSON.stringify(FORM)}, size=2.0, res=96)
show = mesh_view(motion="vec3(0.0, 0.0, -9.8 * step(1.6 * (r.z + 0.3), t))", solid=${JSON.stringify(GROUND)}, bounce=0.35, friction=0.5, damping=0.05, motion_hz=240, bodies=pieces, joints=hinges, hinge_axis=y, reach=0.05, render="studio", environment=sky, sun_elevation=26, sun_azimuth=-55, haze=3, roughness=0.6, metalness=0.05, clearcoat=0.2, hue=0.1, gi=6, tilt=-12, orbit=-15)
form -> show.mesh
knock = faust(code=${JSON.stringify(KNOCK)})
hard = map_range(in_min=0, in_max=4, out_min=0.15, out_max=1, clamp=true)
show.struck -> knock.piece; show.hits -> knock.density
show.impact -> hard.in; hard -> knock.vel
at = place(x=0, y=1.6, z=0, glide_s=0.01, head=1, max_dist_m=30)
cx = math(op=mul, b=4)
toa = to_audio()
show.centre_x -> cx.a; cx -> toa; toa -> at.x; knock.out1 -> at.in
spk = audio_out(gain=0.7)
at.left -> spk.left; at.right -> spk.right
show.orbit @ 0..${DUR} ramp -15..15
`
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: balance', ops: low.ops }) as any
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
const out = await s.render()
const failed = Object.entries(out.nodes).filter(([, n]) => n.status !== 'ok' && n.status !== 'cached').map(([id, n]) => `${id}: ${n.error}`)
const hits = out.nodes['show']?.outputs['hits'] as Float64Array | undefined, st = out.nodes['show']?.outputs['struck'] as Float64Array | undefined
const events = hits && st ? Array.from(hits.keys()).filter(i => hits[i]! > 0).slice(0, 14).map(i => `${(i / CR).toFixed(2)}s:${st[i]}`) : []
const P = await s.motionPoses('show')
// the plank's tilt (degrees about y) at each second
const plankIx = P ? (() => { let best = 0, z = Infinity; for (let b = 0; b < P.bodies; b++) { if (Math.abs(P.origin[b * 3 + 2]! + 0.49) < z) { z = Math.abs(P.origin[b * 3 + 2]! + 0.49); best = b } } return best })() : 0
const tilt = P ? Array.from({ length: DUR }, (_, sec) => { const k = Math.min(P.steps - 1, (sec + 1) * P.hz - 1), o = (k * P.bodies + plankIx) * 7; return +(2 * Math.asin(Math.max(-1, Math.min(1, P.poses[o + 4]!))) * 180 / Math.PI).toFixed(1) }) : []
console.log(JSON.stringify({ failed, ms: Math.round(out.ms), pieces: P?.bodies, plank: plankIx, first_events: events, plank_tilt_deg_per_s: tilt, spk: (await s.probe('spk', 'out_left', 8) as any).line }, null, 1))
console.log('ok', s.store.current.head.hash)
s.close()
