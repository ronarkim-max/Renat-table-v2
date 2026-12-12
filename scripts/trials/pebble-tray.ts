/**
 * Pebble tray — a moving solid under rigid pieces (mesh_view 0.1.21; the solid a plane that moves).
 *
 * Twelve pebbles lie in a shallow dish. Two slow swells tip it (the dish is one shape that turns), a knock
 * now and then jolts it, the same swells a low drone is tuned by, so what is
 * heard leans the tray. The pebbles slide, roll and knock into each other, and each knock clicks at its own
 * pebble's pitch (`struck`), as hard as they met. The loop runs from sound to solid to bodies and back to sound.
 * The dish is drawn where it is (its pose per step comes from the same run as the pebbles).
 *
 * Different from the earlier works: the ground moves; the causality is circular (sound → ground → bodies →
 * sound); small, many, close objects under warm room light; a time structure of tides, slow and returning.
 *   node scripts/trials/pebble-tray.ts <dir>
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'

const CR = 200, AR = 48000, DUR = 16
const s = Session.create(process.argv[2] ?? 'trial-pebble-tray', 'pebbles', 'Pebble tray')

// twelve pebbles, slightly flattened and stretched, a fixed scatter on a 4 × 3 grid (no randomness: a work)
const jitter = [0.015, -0.02, 0.01, 0.025, -0.01, 0.02, -0.025, 0.005, 0.015, -0.015, 0.02, -0.005]
const parts: string[] = []
for (let i = 0; i < 12; i++) {
  const gx = (i % 4) - 1.5, gy = Math.floor(i / 4) - 1
  const cx = gx * 0.34 + jitter[i]!, cy = gy * 0.34 + jitter[(i + 5) % 12]!
  const a = 0.1 + 0.025 * ((i * 7) % 4) / 3, b = a * (0.75 + 0.05 * (i % 3)), c = a * 0.55
  parts.push(`(length(vec3((p.x - (${cx.toFixed(3)})) / ${a.toFixed(3)}, (p.y - (${cy.toFixed(3)})) / ${b.toFixed(3)}, (p.z - (${(-0.4 + 0.4 * (cx * cx + cy * cy) + c + 0.006).toFixed(3)})) / ${c.toFixed(3)})) - 1.0) * ${c.toFixed(3)}`)
}
// the tray: a shallow dish (rising 0.4 r²), turned by s1 about y and by s2 about x — one shape that tips
const qx = '(cos(s1) * p.x - sin(s1) * (p.z - 0.012 * s3))', qz1 = '(sin(s1) * p.x + cos(s1) * (p.z - 0.012 * s3))'
const qy = `(cos(s2) * p.y - sin(s2) * ${qz1})`, qz = `(sin(s2) * p.y + cos(s2) * ${qz1})`
// (a round dish 1.5 m across and 12 cm thick at its middle: the bowl cut to that circle, above a flat base)
// edges rounded (2 cm): a sharp edge sampled on the grid comes out as a saw
const rmax = (a: string, b: string, r = 0.02) => `(min(max(${a}, ${b}), 0.0) + length(vec3(max(${a} + ${r}, 0.0), max(${b} + ${r}, 0.0), 0.0)) - ${r})`
const DISH = rmax(rmax(`${qz} + 0.4 - 0.4 * (${qx} * ${qx} + ${qy} * ${qy})`, `length(vec3(${qx}, ${qy}, 0)) - 0.75`), `-0.52 - ${qz}`)
const join = (xs: string[]): string => xs.length === 1 ? xs[0]! : `min(${join(xs.slice(0, xs.length >> 1))}, ${join(xs.slice(xs.length >> 1))})`

// a knock of stone on stone: short, bright, its pitch by the pebble struck (a pentatonic over two octaves)
const CLICK = `import("stdfaust.lib");
piece = hslider("piece",0,0,11,1);
d = hslider("density",0,0,10000,0.01);
v = hslider("vel",0.5,0,1,0.001);
f = ba.selectn(12, int(piece), 392, 440, 523.25, 587.33, 659.25, 784, 880, 1046.5, 1174.66, 1318.5, 1568, 1760);
strike = (no.noise : abs) > (1 - d * ${CR / AR});
process = strike * v : pm.modalModel(3, (f, f*2.92, f*5.8), (0.35, 0.18, 0.08), (1, 0.4, 0.2)) * 0.05 <: _, _;`
// the drone the tray follows: two low voices, each tuned by one of the swells that tips it
const DRONE = `import("stdfaust.lib");
a = hslider("a",0,-1,1,0.001) : si.smoo;
b = hslider("b",0,-1,1,0.001) : si.smoo;
v(f) = os.sawtooth(f) : fi.lowpass(2, f * 3);
process = (v(55 * (1 + 0.06 * a)) + v(82.4 * (1 + 0.06 * b))) * 0.05 <: _, _;`

const PIECE = `title "Pebble tray"
clock rate=${CR} duration=${DUR} audio=${AR}
pebbles = field_mesh(field=${JSON.stringify(join(parts))}, size=0.8, res=96)
tide = oscillator(freq=0.27, amp=0.3, shape=triangle)
swell = oscillator(freq=0.19, amp=0.25, phase=0.25, shape=triangle)
show = mesh_view(motion="vec3(0.0, 0.0, -9.8)", solid=${JSON.stringify(DISH)}, bounce=0.3, friction=0.12, damping=0.05, motion_hz=240, bodies=pieces, render="studio", environment=room, roughness=0.55, metalness=0.0, clearcoat=0.25, hue=0.08, gi=8)
pebbles -> show.mesh; tide -> show.s1; swell -> show.s2
# a knock under the dish now and then: it jumps 1.2 cm and the pebbles hop
knock = oscillator(freq=0.9, amp=1, shape=square)
jolt = envelope(attack_s=0.03, decay_s=0.08, sustain=0, release_s=0.02)
knock -> jolt.gate; jolt -> show.s3
click = faust(code=${JSON.stringify(CLICK)})
hard = map_range(in_min=0, in_max=1.2, out_min=0.1, out_max=1, clamp=true)
show.struck -> click.piece; show.hits -> click.density
show.impact -> hard.in; hard -> click.vel
drone = faust(code=${JSON.stringify(DRONE)})
ta = map_range(in_min=-0.3, in_max=0.3, out_min=-1, out_max=1)
sa = map_range(in_min=-0.25, in_max=0.25, out_min=-1, out_max=1)
tide -> ta.in; ta -> drone.a; swell -> sa.in; sa -> drone.b
at = place(x=0, y=1.4, z=0, glide_s=0.01, head=1, max_dist_m=30)
cx = math(op=mul, b=5)
toa = to_audio()
show.centre_x -> cx.a; cx -> toa; toa -> at.x; click.out1 -> at.in
mix = mix(g1=1, g2=1, g3=0.6, g4=0.6, g5=0, g6=0)
at.left -> mix.in1; at.right -> mix.in2; drone.out1 -> mix.in3; drone.out2 -> mix.in4
spk = audio_out(gain=0.7)
mix -> spk.left, spk.right
tide.amp @ 0..4 ramp 0.05..0.3
swell.amp @ 10..${DUR} ramp 0.25..0.04
`
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: pebble tray', ops: low.ops }) as any
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
const out = await s.render()
const failed = Object.entries(out.nodes).filter(([, n]) => n.status !== 'ok' && n.status !== 'cached').map(([id, n]) => `${id}: ${n.error}`)
const hits = out.nodes['show']?.outputs['hits'] as Float64Array | undefined, st = out.nodes['show']?.outputs['struck'] as Float64Array | undefined
const per = (a: Float64Array | undefined, k: number) => a ? Array.from({ length: k }, (_, i) => { let x = 0; for (let j = Math.floor(i * a.length / k); j < Math.floor((i + 1) * a.length / k); j++) x += a[j]!; return Math.round(x) }) : []
const P = await s.motionPoses('show')
const spread = P ? (() => { const k = P.steps - 1; let m = 0; for (let b = 0; b < P.bodies; b++) m = Math.max(m, Math.hypot(P.poses[(k * P.bodies + b) * 7]!, P.poses[(k * P.bodies + b) * 7 + 1]!)); return +m.toFixed(2) })() : null
console.log(JSON.stringify({ failed, ms: Math.round(out.ms), pieces: P?.bodies, planes: P?.planes ? P.planes.length / 4 : 0, hits_per_second: per(hits, DUR), pebbles_struck: st && hits ? [...new Set(Array.from(hits.keys()).filter(i => hits[i]! > 0).map(i => st[i]!))].length : 0, farthest_at_end_m: spread, spk: (await s.probe('spk', 'out_left', 16) as any).line }, null, 1))
console.log('ok', s.store.current.head.hash)
s.close()
