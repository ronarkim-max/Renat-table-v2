/**
 * Two Hands — the space between two hands as a warp of the world (V2-IMPL-87). Twenty pebbles rest on a slate; the
 * person holds both hands up and moves them: where the hands are together is the warp's centre, their twist (one hand
 * rolled against the other) is a vortex around it, how far apart they are pushes out (wide) or draws in (close).
 * The pebbles are thrown around and into each other; every strike rings as stone (the world's own sound). One law, a
 * text: `motion` reads the hands as s1..s4 (the signals of the world they are in) — edit it and the causality changes (step 2 flips the vortex and adds drag;
 * the strikes change with it).
 * The hands are replayed through the camera's tracker (synthetic landmarks, seeded), as from a camera.
 *   node scripts/trials/two-hands.ts <dir>
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { HandTracker, type Landmark } from '../../src/core/hand.ts'
import { Session } from '../../src/host/session.ts'

const DUR = 16, CR = 120
function hand(x: number, y: number, roll: number): Landmark[] {
  const base: [number, number][] = [[0, 0], [-0.3, 0.25], [-0.45, 0.45], [-0.55, 0.65], [-0.6, 0.85], [-0.25, 0.9], [0, 0], [0, 0], [0, 0], [0, 1], [0, 0], [0, 0], [0, 0], [0.22, 0.95], [0, 0], [0, 0], [0, 0], [0.42, 0.85], [0, 0], [0, 0], [0, 0]]
  const pts = base.map(p => [...p] as [number, number])
  for (const m of [5, 9, 13, 17]) { let [px, py] = pts[m]!, a = Math.PI / 2; for (let j = 1; j <= 3; j++) { px += 0.33 * Math.cos(a); py += 0.33 * Math.sin(a); pts[m + j] = [px, py] } }
  const c = Math.cos(2 * Math.PI * roll), s = Math.sin(2 * Math.PI * roll)
  return pts.map(([u, v]) => ({ x: 1 - (x + 0.15 * (u * c - v * s)), y: 1 - (y + 0.15 * (u * s + v * c)), z: 0 }))
}
// the performance: hands apart and together, twisting one way then the other; still for the first 3 s
const tr = new HandTracker(), ch: Record<string, number[]> = { span: [], twist: [], mx: [], my: [] }
for (let k = 0; k < DUR * CR; k++) {
  const t = k / CR, on = t > 3 ? 1 : 0
  const sep = 0.18 + on * 0.12 * (1 + Math.sin(t * 0.9)), twist = on * 0.12 * Math.sin(t * 0.55), cx = 0.5 + on * 0.08 * Math.sin(t * 0.3)
  const o = tr.frame([{ landmarks: hand(cx - sep, 0.5, -twist) }, { landmarks: hand(cx + sep, 0.5, twist) }], t)
  for (const n of ['span', 'twist', 'mx', 'my']) ch[n]!.push(o[n]!)
}
// the warp: a vortex around where the hands are, its strength their twist; out or in by how far apart they are
const WARP = 'vec3(-(p.y - (s3 - 0.5) * 0.6), p.x - (s3 - 0.5) * 0.6, 0.0) * 60.0 * s2 + normalize(vec3(p.x - (s3 - 0.5) * 0.6, p.y + 0.0001, 0.0)) * 6.0 * (s1 - 0.36) * step(0.0, p.z - 0.005) + vec3(0.0, 0.0, -9.8) - 0.6 * v'
const EDITED = 'vec3(p.y - (s3 - 0.5) * 0.6, -(p.x - (s3 - 0.5) * 0.6), 0.0) * 60.0 * s2 + normalize(vec3(p.x - (s3 - 0.5) * 0.6, p.y + 0.0001, 0.0)) * 6.0 * (s1 - 0.36) * step(0.0, p.z - 0.005) + vec3(0.0, 0.0, -9.8) - 2.5 * v'
const pebbles = Array.from({ length: 20 }, (_, i) => `length(p - vec3(${(0.3 * Math.cos(i * 2.4) * Math.sqrt(i / 20)).toFixed(3)}, ${(0.3 * Math.sin(i * 2.4) * Math.sqrt(i / 20)).toFixed(3)}, 0.03)) - 0.025`)
// a balanced tree of mins (the field language nests 64 deep: a chain of twenty went past it)
const tree = (xs: string[]): string => xs.length === 1 ? xs[0]! : `min(${tree(xs.slice(0, xs.length >> 1))}, ${tree(xs.slice(xs.length >> 1))})`
const pebbleField = tree(pebbles)
const s = Session.create(process.argv[2] ?? 'trial-two-hands', 'two-hands', 'Two Hands')
const keep = (v: number[]) => s.saveAsset(Buffer.from(new Float32Array(v).buffer)).hash
const PIECE = `title "Two Hands"
clock rate=${CR} duration=${DUR} audio=48000
span = take(asset="${keep(ch.span!)}", rate_hz=${CR}, source="hand.span") @control
twist = take(asset="${keep(ch.twist!)}", rate_hz=${CR}, source="hand.twist") @control
mx = take(asset="${keep(ch.mx!)}", rate_hz=${CR}, source="hand.mx") @control
my = take(asset="${keep(ch.my!)}", rate_hz=${CR}, source="hand.my") @control
slabm = field_mesh(field="max(max(abs(p.x) - 0.5, abs(p.y) - 0.5), abs(p.z + 0.02) - 0.02)", size=0.6, res=40)
pebm = field_mesh(field=${JSON.stringify(pebbleField)}, size=0.4, res=96)
pebs = mesh_view(motion=${JSON.stringify(WARP)}, bodies=pieces, bounce=0.35, friction=0.4, sound="stone")
pebm -> pebs.mesh
span -> show.s1; twist -> show.s2; mx -> show.s3; my -> show.s4
show = mesh_view(sound="slate", motion_hz=${CR})
slabm -> show.mesh
pebs.thing -> show.with1
world = world_sound(gain=1)
show.sounds -> world.sounds
spk = audio_out(gain=0.8)
world.left -> spk.left; world.right -> spk.right`
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
let h = s.store.current.head
if (!s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: two hands', ops: low.ops }).ok) process.exit(1)
const measure = async () => {
  const r = await s.render()
  const failed = Object.entries(r.nodes).filter(([, x]) => x.status !== 'ok' && x.status !== 'cached').map(([id, x]) => `${id}: ${x.error}`)
  const hits = r.nodes['show']?.outputs['hits'] as Float64Array | undefined
  const per = (a: number, b: number) => hits ? hits.slice(Math.floor(a * CR), Math.floor(b * CR)).reduce((x, y) => x + y, 0) : NaN
  const spk = (await s.probe('spk', 'out_left', 8) as any).line
  return { failed, strikes_still_0_3s: per(0.5, 3), strikes_hands_3_16s: per(3, DUR), spk }
}
const before = await measure()
// the control: the same world with the hands held still all along (their first second, repeated) — what the hands did
const still = (v: number[]) => keep(new Array(v.length).fill(v[CR]!))
h = s.store.current.head
s.commit({ commandId: 'still', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'hands held still', ops: (['span', 'twist', 'mx', 'my'] as const).map(n => ({ op: 'setParam', node: n, param: 'asset', value: still(ch[n]!) })) as any })
const control = await measure()
h = s.store.current.head
s.commit({ commandId: 'moving', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'hands moving again', ops: (['span', 'twist', 'mx', 'my'] as const).map(n => ({ op: 'setParam', node: n, param: 'asset', value: keep(ch[n]!) })) as any })
// the person edits the causality: the vortex turns the other way, the air thickens
h = s.store.current.head
s.commit({ commandId: 'edit', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'the warp turned and thickened', ops: [{ op: 'setParam', node: 'pebs', param: 'motion', value: EDITED }] as any })
const after = await measure()
console.log(JSON.stringify({ hands: { span: [Math.min(...ch.span!), Math.max(...ch.span!)].map(v => +v.toFixed(3)), twist: [Math.min(...ch.twist!), Math.max(...ch.twist!)].map(v => +v.toFixed(3)) }, warp: before, hands_still: control, edited: after }, null, 1))
console.log('ok', s.store.current.head.hash)
s.close()
