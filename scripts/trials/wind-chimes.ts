/**
 * Wind chimes — pieces hung on joints (mesh_view 0.1.21 `joints: balls`, `struck`).
 *
 * Six brass tubes and a clapper hang from a ceiling (the solid `1 − p.z`; each piece is held where it comes
 * within reach of it, and turns freely there). Wind, two noises, blows unevenly across the ring — the gradient
 * of a rippled potential, so it swings the tubes apart without spinning them (a force with curl turns a thin
 * tube about its own axis, ever faster) — and the clapper meets them. Each contact rings the tube
 * that was struck at its own pitch: `struck` names the piece, so one physics run chooses the note, sets how
 * hard it is struck, and places it in space. A calm opening, a gusting middle, a still close as the light lowers.
 *
 * Different from the earlier works: hung and jointed (not falling or piled), metal and air (not stone or
 * wood), a time structure of weather, and causality that runs from the air to each tube's own voice.
 *   node scripts/trials/wind-chimes.ts <dir>
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'

const CR = 200, AR = 48000, DUR = 12
const s = Session.create(process.argv[2] ?? 'trial-wind-chimes', 'chimes', 'Wind chimes')

// six tubes on a circle (longest first), then the clapper: a rod and a disc as one piece
const parts: string[] = []
for (let k = 0; k < 6; k++) {
  const a = (k * Math.PI) / 3, cx = 0.2 * Math.cos(a), cy = 0.2 * Math.sin(a), h = 0.42 - 0.04 * k
  parts.push(`max(length(vec3(p.x - (${cx.toFixed(4)}), p.y - (${cy.toFixed(4)}), 0)) - 0.032, abs(p.z - ${(0.96 - h).toFixed(3)}) - ${h.toFixed(3)})`)
}
parts.push('min(max(length(vec3(p.x, p.y, 0)) - 0.025, abs(p.z - 0.79) - 0.17), max(length(vec3(p.x, p.y, 0)) - 0.14, abs(p.z - 0.62) - 0.02))')
const join = (xs: string[]): string => xs.length === 1 ? xs[0]! : `min(${join(xs.slice(0, xs.length >> 1))}, ${join(xs.slice(xs.length >> 1))})`

// a tube's ring: the partials of a free bar (1, 2.76, 5.40, 8.93), long decays; the note by the piece struck
const CHIME = `import("stdfaust.lib");
piece = hslider("piece",0,0,6,1);
d = hslider("density",0,0,10000,0.01);
v = hslider("vel",0.5,0,1,0.001);
f = ba.selectn(7, int(piece), 523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66);
strike = (no.noise : abs) > (1 - d * ${CR / AR});
process = strike * v : pm.modalModel(4, (f, f*2.76, f*5.40, f*8.93), (4.5, 2.6, 1.2, 0.6), (1, 0.5, 0.25, 0.12)) * 0.03 <: _, _;`
const AIR = `import("stdfaust.lib");
g = hslider("g",0,0,1,0.001) : si.smoo;
process = no.noise : fi.bandpass(2, 180, 900) : *(g * g * 0.25) <: _, _;`

const PIECE = `title "Wind chimes"
clock rate=${CR} duration=${DUR} audio=${AR}
chimes = field_mesh(field=${JSON.stringify(join(parts))}, size=1.05, res=128)
gx = noise(rate=2.5, amp=0.4)
gy = noise(rate=2.1, amp=0.3)
show = mesh_view(motion="(0.8 + 6.0 * exp(-30.0 * (r.x * r.x + r.y * r.y))) * (vec3(s1, s2, 0.0) - v) + vec3(0.0, 0.0, -9.8)", solid="1.0 - p.z", bounce=0.6, friction=0.0, damping=0.15, motion_hz=240, bodies=pieces, joints=balls, reach=0.05, render="studio", environment=sky, sun_elevation=24, sun_azimuth=40, haze=3, metalness=0.92, roughness=0.22, clearcoat=0.1, hue=0.11, reflect=0.6)
chimes -> show.mesh; gx -> show.s1; gy -> show.s2
ring = faust(code=${JSON.stringify(CHIME)})
hard = map_range(in_min=0, in_max=3, out_min=0.15, out_max=1, clamp=true)
show.struck -> ring.piece; show.hits -> ring.density
show.impact -> hard.in; hard -> ring.vel
air = faust(code=${JSON.stringify(AIR)})
felt = map_range(in_min=-6, in_max=6, out_min=0, out_max=1, clamp=true)
gx -> felt.in; felt -> air.g
at = place(x=0, y=1.6, z=0, glide_s=0.01, head=1, max_dist_m=30)
cx = math(op=mul, b=6)
toa = to_audio()
show.centre_x -> cx.a; cx -> toa; toa -> at.x; ring.out1 -> at.in
mix = mix(g1=1, g2=1, g3=0.7, g4=0.7, g5=0, g6=0)
at.left -> mix.in1; at.right -> mix.in2; air.out1 -> mix.in3; air.out2 -> mix.in4
spk = audio_out(gain=0.7)
mix -> spk.left, spk.right
gx.amp @ 0..3 ramp 1.5..2.2
gx.amp @ 3..8 ramp 2.2..5.5
gx.amp @ 8..${DUR} ramp 5.5..0.2
gy.amp @ 0..3 ramp 0.8..1.2
gy.amp @ 3..8 ramp 1.2..3
gy.amp @ 8..${DUR} ramp 3..0.1
show.sun_elevation @ 0..${DUR} ramp 24..6
`
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: wind chimes', ops: low.ops }) as any
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
const out = await s.render()
const failed = Object.entries(out.nodes).filter(([, n]) => n.status !== 'ok' && n.status !== 'cached').map(([id, n]) => `${id}: ${n.error}`)
const hits = out.nodes['show']?.outputs['hits'] as Float64Array | undefined, st = out.nodes['show']?.outputs['struck'] as Float64Array | undefined
const per = (a: Float64Array | undefined, k: number) => a ? Array.from({ length: k }, (_, i) => { let x = 0; for (let j = Math.floor(i * a.length / k); j < Math.floor((i + 1) * a.length / k); j++) x += a[j]!; return Math.round(x) }) : []
const notes = st && hits ? [...new Set(Array.from(hits.keys()).filter(i => hits[i]! > 0).map(i => st[i]!))].sort() : []
const P = await s.motionPoses('show')
console.log(JSON.stringify({ failed, ms: Math.round(out.ms), pieces: P?.bodies, hits_per_second: per(hits, DUR), pieces_struck: notes, spk: (await s.probe('spk', 'out_left', 12) as any).line }, null, 1))
console.log('ok', s.store.current.head.hash)
s.close()
