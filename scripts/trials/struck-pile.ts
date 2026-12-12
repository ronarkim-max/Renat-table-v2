/**
 * Creative trial 22 (a test case, not a product feature): fusion. The pile of trial 17 (a crowd of 2880 points
 * falling onto a floor, pushed sideways) now strikes a Faust physical model (a marimba bar) instead of a noise
 * burst: each new contact is a stroke, the impact speed is how hard, the pile's height is the bar's pitch, and the
 * sound is placed where the pile is. Written only in Act; listened to through probes; edited in one line.
 * Asks:
 *   1. What could not be written before: a pitched, physically modelled instrument played by simulated physics
 *      (before Faust the library had no resonator bank — trial 17 could only strike noise).
 *   2. Cost: the text against trial 17's typed commands; nodes; render time.
 *   3. Does the sound follow the motion: strokes against contacts, pitch against height, side against centre.
 *   4. What was awkward (recorded as findings, not hidden).
 *   node scripts/trials/struck-pile.ts <dir>
 */
import { lowerAct, lowerActReady, renderAct } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'

const CR = 200, AR = 48000, DUR = 4
const s = Session.create(process.argv[2] ?? 'trial-struck-pile', 'struck', 'Struck pile')
// a rain of strokes: contacts per control frame become a density of impulses (each sample a stroke with the
// probability that gives that many per frame), each impulse as hard as the impact, into a bank of four modes
// tuned by the pile's height. A modal bank is linear, so overlapping strokes add up: hundreds at once.
const BODY = (ratios: string, t60: string, gains: string, out: string) => `import("stdfaust.lib");
f = hslider("freq",220,40,2000,0.01);
d = hslider("density",0,0,10000,0.01);
v = hslider("vel",0.5,0,1,0.001);
strike = (no.noise : abs) > (1 - d * ${CR / AR});
process = strike * v : pm.modalModel(4, (${ratios.split(',').map(r => `f*${r.trim()}`).join(', ')}), (${t60}), (${gains})) * ${out} <: _, _;`
const WOOD = BODY('1, 3.99, 10.65, 2.05', '0.25,0.12,0.06,0.1', '1,0.4,0.15,0.2', '0.02')
const GLASS = BODY('1, 2.32, 4.25, 6.63', '2.5,1.8,1.2,0.9', '1,0.6,0.4,0.25', '0.006')
const PIECE = `title "Struck pile"
clock rate=${CR} duration=${DUR} audio=${AR}
form = sweep_tube(segments=120, sides=24, radius=1, turns=2, height=1.5, tube=0.25, depth=0)
push = oscillator(freq=0.5, amp=1)
pile = points_motion(motion="vec3(s1 * 2.0, 0.0, -9.8)", solid="p.z + 0.4", bounce=0, friction=0.08, damping=0.5, motion_hz=240, spacing=0.25)
form -> pile.mesh; push -> pile.s1
# the same pile seen: mesh_view runs the same steps on the GPU (motion rev 2, fixed-point sums: what is seen is what sounds)
show = mesh_view(motion="vec3(s1 * 2.0, 0.0, -9.8)", solid="p.z + 0.4", bounce=0, friction=0.08, damping=0.5, motion_hz=240, spacing=0.25)
form -> show.mesh; push -> show.s1
# the body: as many strokes as contacts, as hard as the impact, pitched by how high the pile still is
bar = faust(code=${JSON.stringify(WOOD)})
pitch = map_range(in_min=-0.4, in_max=1.5, out_min=110, out_max=660)
hard = map_range(in_min=0, in_max=4, out_min=0.2, out_max=1, clamp=true)
pile.centre_z -> pitch.in; pitch -> bar.freq
pile.hits -> bar.density
pile.impact -> hard.in; hard -> bar.vel
at = place(x=0, y=1.5, z=0, glide_s=0.005, head=1, max_dist_m=30)
cx = to_audio()
pile.centre_x -> cx; cx -> at.x; bar.out1 -> at.in
spk = audio_out(gain=0.5)
at.left -> spk.left; at.right -> spk.right
`
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: struck pile', ops: low.ops }) as any
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }

async function measure() {
  const t0 = performance.now()
  const out = await s.render()
  const ms = performance.now() - t0
  const failed = Object.entries(out.nodes).filter(([, n]) => n.status !== 'ok').map(([id, n]) => `${id}: ${n.error}`)
  if (failed.length) { console.log(JSON.stringify(failed)); process.exit(1) }
  // the view's own sound outputs are the same steps as the part's (CPU reference of the GPU view)
  const vh = out.nodes['show']!.outputs['hits'] as Float64Array | undefined
  const hits = out.nodes['pile']!.outputs['hits'] as Float64Array, cz = out.nodes['pile']!.outputs['centre_z'] as Float64Array
  const cx = out.nodes['pile']!.outputs['centre_x'] as Float64Array
  const y = out.nodes['bar']!.outputs['out1'] as Float64Array
  const L = out.nodes['at']!.outputs['left'] as Float64Array, R = out.nodes['at']!.outputs['right'] as Float64Array
  // per half second: contacts, centre height, the bar's level, its dominant period (autocorrelation), side
  const W = 0.5, rows = []
  for (let t = 0; t < DUR; t += W) {
    const a = Math.round(t * CR), b = Math.round((t + W) * CR), A = Math.round(t * AR), B = Math.round((t + W) * AR)
    let n = 0, z = 0, x = 0; for (let i = a; i < b; i++) { n += hits[i]!; z += cz[i]!; x += cx[i]! }
    let e = 0, l = 0, rr = 0; for (let i = A; i < B; i++) { e += y[i]! ** 2; l += L[i]! ** 2; rr += R[i]! ** 2 }
    let best = 0, lag = 0
    for (let k = Math.floor(AR / 1000); k < Math.floor(AR / 80); k++) { let c = 0; for (let i = A; i < B - k; i += 4) c += y[i]! * y[i + k]!; if (c > best) { best = c; lag = k } }
    rows.push({ t, contacts: n, centre_z: +(z / (b - a)).toFixed(2), expected_hz: Math.round(110 + (z / (b - a) + 0.4) / 1.9 * 550), bar_db: e > 0 ? Math.round(10 * Math.log10(e / (B - A))) : null, bar_hz: lag ? Math.round(AR / lag) : null, right_over_left: l > 0 ? +Math.sqrt(rr / l).toFixed(2) : null, centre_x: +(x / (b - a)).toFixed(2) })
  }
  return { render_s: +(ms / 1000).toFixed(2), contacts: hits.reduce((p, q) => p + q, 0), view_same_contacts: vh ? vh.every((x, i) => x === hits[i]) : null, rows }
}
const first = await measure()
const probes = []
for (const [n, p] of [['bar', 'out1'], ['spk', 'out_left']] as const) { const q = await s.probe(n, p, 8); probes.push(q.ok ? q.line : `${n}: ${q.message}`) }
// a one-line edit: a glass body instead of wood (other mode ratios, longer ringing) — the sound's material, nothing else
const h2 = s.store.current.head
const edit = lowerAct(s.store.current.content, s.store.registry, `bar.code = ${JSON.stringify(GLASS)}`)
if (!edit.ok) { console.log(JSON.stringify(edit.errors)); process.exit(1) }
s.commit({ commandId: 'glass', expectedRevision: h2.revision, expectedHash: h2.hash, origin: 'human', label: 'act: glass bar', ops: edit.ops })
const glass = await s.probe('bar', 'out1', 8)
const c = s.store.current.content
console.log(JSON.stringify({
  nodes: Object.keys(c.nodes).length, edges: Object.keys(c.edges).length, written_chars: PIECE.length,
  read_back_chars: renderAct(c, s.store.registry).length, points: 120 * 24, wood: first, probes, glass_probe: glass.ok ? glass.line : glass.message,
}, null, 1))
s.close()
