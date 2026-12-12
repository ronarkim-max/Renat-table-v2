/**
 * Slate tower — the first work of rigid pieces (mesh_view 0.1.20 `bodies: pieces`, V2-IMPL-32).
 *
 * Eighteen slate blocks stacked crosswise in six layers (one field: the blocks are its pieces). A tremor in the
 * ground — a slow sway whose strength rises over the piece — shakes the tower; it rocks, blocks slip, and it
 * falls. Every contact of stone on stone or on the floor rings a stone voice (Faust modal), pitched by how high
 * the stones still stand and struck as hard as they met; the tremor itself is heard as a low rumble that swells
 * with the sway. One physics run gives the sight, the strikes and the sound's place: nothing is computed twice.
 *
 * Different from the earlier works: solid bodies that turn and stack (not points), a time structure of slowly
 * built tension and one collapse (not a continuous pile), stone under a low evening sun.
 *   node scripts/trials/slate-tower.ts <dir> [film]
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'

const CR = 200, AR = 48000, DUR = 8
const s = Session.create(process.argv[2] ?? 'trial-slate-tower', 'slate', 'Slate tower')

// the tower as one field: layer k (0..5) of three blocks, long along x on even layers and along y on odd ones,
// 6 cm apart (two cells of the field's grid) so each block is its own piece
const LONG = 0.6, SHORT = 0.17, HALF_T = 0.12, GAP = 0.06
const boxes: string[] = []
for (let k = 0; k < 6; k++) {
  const z = -1 + HALF_T + k * (2 * HALF_T + GAP)
  for (const o of [-1, 0, 1]) {
    const off = o * (2 * SHORT + GAP)
    const [cx, cy, hx, hy] = k % 2 === 0 ? [0, off, LONG, SHORT] : [off, 0, SHORT, LONG]
    boxes.push(`max(max(abs(p.x - (${cx.toFixed(3)})) - ${hx}, abs(p.y - (${cy.toFixed(3)})) - ${hy}), abs(p.z - (${z.toFixed(3)})) - ${HALF_T})`)
  }
}
// joined as a balanced tree of min (a chain of 18 is nested too deeply for the field language)
const join = (xs: string[]): string => xs.length === 1 ? xs[0]! : `min(${join(xs.slice(0, xs.length >> 1))}, ${join(xs.slice(xs.length >> 1))})`
const FIELD = join(boxes)

const STONE = `import("stdfaust.lib");
f = hslider("freq",300,40,3000,0.01);
d = hslider("density",0,0,10000,0.01);
v = hslider("vel",0.5,0,1,0.001);
strike = (no.noise : abs) > (1 - d * ${CR / AR});
process = strike * v : pm.modalModel(5, (f*1, f*2.32, f*4.25, f*6.63, f*9.38), (0.9,0.5,0.3,0.18,0.1), (1,0.6,0.35,0.2,0.1)) * 0.012 <: _, _;`
const RUMBLE = `import("stdfaust.lib");
g = hslider("g",0,0,1,0.001) : si.smoo;
process = no.noise : fi.lowpass(3, 55) : *(g * 0.9) <: _, _;`

const PIECE = `title "Slate tower"
clock rate=${CR} duration=${DUR} audio=${AR}
tower = field_mesh(field=${JSON.stringify(FIELD)}, size=1.1, res=72)
sway = oscillator(freq=0.9, amp=0)
show = mesh_view(motion="vec3(s1 * (p.z + 1.0), 0.35 * s1 * (p.z + 1.0), -9.8)", solid="p.z + 1.0", bounce=0.15, friction=0.55, damping=0.05, motion_hz=240, bodies=pieces, render="studio", environment=sky, sun_elevation=9, sun_azimuth=-70, haze=6, roughness=0.82, metalness=0.0, clearcoat=0.05, hue=0.6)
tower -> show.mesh; sway -> show.s1
stone = faust(code=${JSON.stringify(STONE)})
pitch = map_range(in_min=-0.9, in_max=-0.1, out_min=140, out_max=520, clamp=true)
hard = map_range(in_min=0, in_max=3, out_min=0.15, out_max=1, clamp=true)
show.centre_z -> pitch.in; pitch -> stone.freq
show.hits -> stone.density
show.impact -> hard.in; hard -> stone.vel
rumble = faust(code=${JSON.stringify(RUMBLE)})
felt = map_range(in_min=-6, in_max=6, out_min=0, out_max=1, clamp=true)
sway -> felt.in; felt -> rumble.g
at = place(x=0, y=2, z=0, glide_s=0.01, head=1, max_dist_m=30)
cx = to_audio()
show.centre_x -> cx; cx -> at.x; stone.out1 -> at.in
mix = mix(g1=1, g2=1, g3=0.6, g4=0.6, g5=0, g6=0)
at.left -> mix.in1; at.right -> mix.in2; rumble.out1 -> mix.in3
spk = audio_out(gain=0.6)
mix -> spk.left, spk.right
sway.amp @ 0..${DUR} ramp 0..10
show.sun_elevation @ 0..${DUR} ramp 9..3
`
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: slate tower', ops: low.ops }) as any
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
if (process.argv[3] !== 'film') {
  const out = await s.render()
  const failed = Object.entries(out.nodes).filter(([, n]) => n.status !== 'ok' && n.status !== 'cached').map(([id, n]) => `${id}: ${n.error}`)
  const hits = out.nodes['show']?.outputs['hits'] as Float64Array | undefined, cz = out.nodes['show']?.outputs['centre_z'] as Float64Array | undefined
  const per = (a: Float64Array | undefined, k: number) => a ? Array.from({ length: k }, (_, i) => { let x = 0; for (let j = Math.floor(i * a.length / k); j < Math.floor((i + 1) * a.length / k); j++) x += a[j]!; return Math.round(x) }) : []
  console.log(JSON.stringify({ failed, ms: Math.round(out.ms), hits_per_second: per(hits, DUR), centre_z: cz ? [0, 2, 4, 6, 7.99].map(t => +cz[Math.floor(t * CR)]!.toFixed(3)) : null, spk: (await s.probe('spk', 'out_left', 8) as any).line }, null, 1))
}
console.log('ok', s.store.current.head.hash)
s.close()
