/**
 * Scree — a work of sound alone (V2-IMPL-58), 64 s, whose rhythm nobody wrote: forty pieces of glass, brass and
 * porcelain in an amphitheatre of shallow stone terraces, the world rocking side to side (gravity leaning ±7 m/s², its
 * swing breathing between 40 % and all of it), so the pieces avalanche across the steps, pile, and fall back. Every strike is heard as its
 * material (measured modes, placed where it is). The same sound feeds two inventions:
 *  - crystal: a spectral field with lateral inhibition across frequency — each bin sustains what it hears and
 *    suppresses its neighbours (r.x' = 0.993 r.x + |X| − 0.45 (below + above)) — so the clatter's noisy spectra
 *    sharpen into the few frequencies they share: ringing chords that the avalanches themselves tune;
 *  - strings: a resonator of quantised sympathetic strings struck by the clatter's own onsets (Rings' onset detector
 *    on its input), its structure and brightness leaning with the world.
 *   node scripts/trials/scree.ts <dir> <sound folder>      STEMS=0: the mix only; BINAURAL=1: heard through ears
 *   (mesh_view 0.1.44, for headphones)
 */
import { Session } from '../../src/host/session.ts'
import { H, MASTER, Q, SPACE, commitPiece, exportSound, mixLines } from './sound-kit.ts'

const DUR = 64
const s = Session.create(process.argv[2] ?? 'trial-scree', 'scree', 'Scree')
// terraces: 6 steps each side of a valley, 5 cm high, 18 cm deep (Chebyshev boxes: fine for the mesher), 1.2 m wide
const STEP = (k: number, side: number) => {
  const cx = side * (0.09 + 0.18 * k), top = 0.05 * (k + 1)
  return `max(abs(p.x - ${cx.toFixed(3)}) - 0.09, max(abs(p.y) - 0.6, abs(p.z - ${(top / 2).toFixed(3)}) - ${(top / 2).toFixed(3)}))`
}
const WALLS = 'max(abs(p.x) - 1.3, max(0.55 - abs(p.y), abs(p.z - 0.25) - 0.25))'   // side walls keep them in
const TERRACE = [WALLS, ...[0, 1, 2, 3, 4, 5].flatMap(k => [STEP(k, 1), STEP(k, -1)])].reduce((a, b) => `min(${a}, ${b})`)
// pieces: ten of each material, a ring of spheres (beads) and small cubes (chips), on the upper terraces
const piece = (i: number, kind: 'sphere' | 'chip', r: number) => {
  const side = i % 2 ? 1 : -1, k = 3 + (i % 3), y = -0.4 + 0.08 * (i % 11)
  const x = side * (0.09 + 0.18 * k) + 0.03 * ((i * 7) % 5 - 2), z = 0.05 * (k + 1) + r + 0.01
  return kind === 'sphere' ? `length(p - vec3(${x.toFixed(3)}, ${y.toFixed(3)}, ${z.toFixed(3)})) - ${r}`
    : `max(abs(p.x - ${x.toFixed(3)}), max(abs(p.y - ${y.toFixed(3)}), abs(p.z - ${z.toFixed(3)}))) - ${r}`
}
const group = (from: number, kind: 'sphere' | 'chip', r: number) => Array.from({ length: 10 }, (_, j) => piece(from + j, kind, r)).reduce((a, b) => `min(${a}, ${b})`)
const GLASS = group(0, 'sphere', 0.022), BRASS = group(10, 'sphere', 0.018), PORC = group(20, 'chip', 0.016), GLASS2 = group(30, 'chip', 0.014)
// the world rocks: sideways gravity swinging with an 11 s period, its reach breathing over 37 s
const LEAN = '7.0 * sin(6.2832 * t / 11.0) * (0.7 + 0.3 * sin(6.2832 * t / 37.0 - 1.2))'
const G = `vec3(${LEAN}, 0.0, -9.8) - 0.05 * v`
const LAW_CRYSTAL = 'vec3(clamp(0.993 * r.x + p.x - 0.45 * (v.x + v.y), 0.0, 4.0), clamp(0.985 * r.y + p.x - 0.45 * (v.x + v.y), 0.0, 4.0), 0.0)'
const LEANF = LEAN
const FORM = {
  world: 'ss(0, 1, t) * (1 - ss(61, 64, t))',
  crystal: 'ss(4, 20, t) * (1 - ss(58, 64, t))',
  strings: 'ss(10, 26, t) * (1 - 0.4 * ss(40, 46, t)) * (1 - ss(57, 63.5, t))',
}
const PIECE = `title "Scree"
clock rate=100 duration=${DUR} audio=48000
terr = field_mesh(field=${Q(TERRACE)}, size=1.4, res=128, simplify=0.0003)
gm = field_mesh(field=${Q(GLASS)}, size=1.3, res=128)
bm = field_mesh(field=${Q(BRASS)}, size=1.3, res=128)
pm = field_mesh(field=${Q(PORC)}, size=1.3, res=128)
cm = field_mesh(field=${Q(GLASS2)}, size=1.3, res=128)
glass = mesh_view(motion=${Q(G)}, bodies=pieces, bounce=0.45, friction=0.3, sound="glass", render="studio")
gm -> glass.mesh
brass = mesh_view(motion=${Q(G)}, bodies=pieces, bounce=0.4, friction=0.3, sound="brass", resonance=1.3, render="studio")
bm -> brass.mesh
porc = mesh_view(motion=${Q(G)}, bodies=pieces, bounce=0.35, friction=0.45, sound="porcelain", render="studio")
pm -> porc.mesh
chips = mesh_view(motion=${Q(G)}, bodies=pieces, bounce=0.4, friction=0.45, sound="glass", render="studio")
cm -> chips.mesh
show = mesh_view(solid="p.z + 0.01", motion_hz=240, sound="stone", ground_sound="stone", sound_space=${process.env.BINAURAL ? "binaural" : "stereo"}, render="studio")
terr -> show.mesh
glass.thing -> show.with1
brass.thing -> show.with2
porc.thing -> show.with3
chips.thing -> show.with4
world = world_sound(gain=1)
show.sounds -> world.sounds
worldsp = faust(code=${Q(SPACE(0.25, 1.4, 0.3, 40, 18000, 1.0, 2.0, FORM.world, false))})
world.left -> worldsp.in1; world.right -> worldsp.in2
wsum = math(op=add)
world.left -> wsum.a; world.right -> wsum.b
crystal = spectral_field(law=${Q(LAW_CRYSTAL)}, size=4096)
wsum -> crystal.in1
crystalsp = faust(code=${Q(SPACE(0.45, 2.6, 0.1, 120, 15000, 1.0, 0.085, FORM.crystal, false))})
crystal.out -> crystalsp.in1; crystal.aux -> crystalsp.in2
strings = resonator(model=sympathetic_quantized, polyphony=4, tonic=40, chord=3, damping=0.7, position=0.4)
wsum -> strings.in
lean = faust(code=${Q(`${H}\nlean = (${LEANF}) / 7.0;\nprocess = 0.35 + 0.3 * lean, 0.45 + 0.35 * abs(lean);`)})
lean.out1 -> strings.structure; lean.out2 -> strings.brightness
stringsp = faust(code=${Q(SPACE(0.5, 2.2, 0.1, 90, 12000, 0.6, 1.5, FORM.strings))})
strings.out -> stringsp.in1; strings.aux -> stringsp.in2
master = faust(code=${Q(MASTER(1.6, -16))})
${mixLines(['worldsp', 'crystalsp', 'stringsp'])}
spk = audio_out(gain=1)
master.out1 -> spk.left; master.out2 -> spk.right`

await commitPiece(s, PIECE, 'act: scree')
const ev = await s.worldEvents('show', { kind: 'strike', limit: 1e9 })
const perSec = Array.from({ length: DUR / 4 }, (_, k) => ev?.events.filter(e => e.t >= 4 * k && e.t < 4 * k + 4 && e.speed > 0.1).length ?? 0)
console.log(JSON.stringify({ strikes: ev?.total, strikes_per_4s: perSec }))
const rep = await exportSound(s, process.argv[3] ?? 'scree-sound', 'Scree', ['worldsp', 'crystalsp', 'stringsp'])
console.log(JSON.stringify(rep))
s.close()
