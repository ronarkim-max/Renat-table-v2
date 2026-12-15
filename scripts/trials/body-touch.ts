/**
 * Body Touch — the body as matter, not as commands (E1 of docs/EMBODIED_CO_CREATION.md). A hand in front of an
 * ordinary camera feeds a living skin *where it is*: its movement is food for a reaction–diffusion living on the
 * skin, given at the place the hand points (the camera image as the person sees themselves, laid over the skin's
 * front), as much as the hand moves. The skin rises where it lives, is coloured and glows by its own matter
 * (surface and emission read r), and its matter is heard as a drone whose brightness follows it; a sideways sweep
 * of the hand (dx) pulls the drone's pitch. One gesture reaches form, light, sound and the generative law at once.
 *
 * The performance is replayed: a hand path through the same body tracker the workspace's camera uses (src/core/
 * body.ts), kept as body takes (source body.<name>), so render and film are the same each time; marked live while
 * the camera is on, the takes play the camera instead (take 0.1.3).
 *   node scripts/trials/body-touch.ts <dir>        STATE=0: surface without the field's state; NOHAND=1: an empty room
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { BodyTracker, BODY_CHANNELS } from '../../src/core/body.ts'
import { Session } from '../../src/host/session.ts'

const DUR = 20, CR = 100, AR = 48000, HZ = 60, W = 64, H = 48
// the performance: a hand appears lower left (as the person sees it), circles slowly, rests (gone), sweeps right
// fast, then traces a small figure eight high up — in camera pixels (not mirrored: the camera's own image)
const hand = (t: number): { x: number; y: number } | null => {
  if (t < 1 || process.env.NOHAND === '1') return null
  if (t < 7) { const a = (t - 1) * 1.2; return { x: 44 + 9 * Math.cos(a), y: 30 + 8 * Math.sin(a) } }
  if (t < 9) return null
  if (t < 11) { const u = (t - 9) / 2; return { x: 54 - 44 * u * u * (3 - 2 * u), y: 26 } }
  if (t < 12.5) return null
  if (t < 19) { const a = (t - 12.5) * 1.6; return { x: 32 + 12 * Math.sin(a), y: 12 + 5 * Math.sin(2 * a) } }
  return null
}
const tracker = new BodyTracker(W, H), y = new Float32Array(W * H)
let seed = 7
const noise = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32 - 0.5) * 0.01
const ch: Record<string, number[]> = Object.fromEntries(BODY_CHANNELS.map(c => [c[0], []]))
for (let k = 0; k < DUR * HZ; k++) {
  const t = k / HZ, at = hand(t)
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    // a soft-edged hand (a camera's blur), a dim room with a light gradient, sensor noise
    const d = at ? Math.hypot(c - at.x, r - at.y) : 99
    y[r * W + c] = 0.12 + 0.05 * (c / W) + 0.55 * Math.max(0, Math.min(1, 6 - d)) + noise()
  }
  const b = tracker.frame(y, t)
  for (const [n] of BODY_CHANNELS) ch[n]!.push(b[n])
}

const s = Session.create(process.argv[2] ?? 'trial-body-touch', 'body-touch', 'Body Touch')
const take = (n: string) => s.saveAsset(Buffer.from(new Float32Array(ch[n]!).buffer)).hash
const STATE = process.env.STATE !== '0'
// Gray–Scott on the skin (a = r.x, b = r.y): the feed rises where the hand is (s2, s3: its place over the skin's
// front, x right, z up) by how much it moves (s1)
const FEED = '(0.022 + 0.05 * s1 * exp(-9.0 * ((p.x - s2) * (p.x - s2) + (p.z - s3) * (p.z - s3))))'
const LAW = `vec3(0.64 * l.x - r.x * r.y * r.y + ${FEED} * (1.0 - r.x), 0.32 * l.y + r.x * r.y * r.y - (${FEED} + 0.055) * r.y, 0.0) * 480.0`
const START = 'vec3(1.0, 0.0, 0.0) + vec3(-0.5, 0.25, 0.0) * step(0.62, fbm(p * 5.0))'
const SURFACE = STATE ? 'mix(vec3(0.86, 0.84, 0.8), vec3(0.18, 0.32, 0.62), smoothstep(0.04, 0.24, r.y)) * (0.75 + 0.35 * r.x)' : 'vec3(0.6, 0.6, 0.62)'
const EMIT = STATE ? ` emission=${JSON.stringify('vec3(0.35, 0.7, 1.0) * 3.0 * smoothstep(0.25, 0.37, r.y)')}` : ''
const DRONE = `import("stdfaust.lib");
m = hslider("matter",0,0,1,0.0001) : si.smooth(0.999);
bend = hslider("bend",0,-1,1,0.0001) : si.smooth(0.995);
f = 73.4 * (1 + 0.12 * bend);
drone = (os.sawtooth(f) + os.sawtooth(f * 1.5017) * m * 2 + os.sawtooth(f * 2.003) * m + os.triangle(f * 4.01) * m * m) : fi.resonlp(150 + 4200 * m, 2, 1) * (0.04 + 0.3 * m);
process = drone <: re.zita_rev1_stereo(20, 200, 6000, 2.5, 2.0, 48000) : *(0.6), *(0.6);`
const PIECE = `title "Body Touch"
clock rate=${CR} duration=${DUR} audio=${AR}
move = take(asset="${take('energy')}", rate_hz=${HZ}, source="body.energy", live=1) @control
cx = take(asset="${take('cx')}", rate_hz=${HZ}, source="body.cx", live=1) @control
cy = take(asset="${take('cy')}", rate_hz=${HZ}, source="body.cy", live=1) @control
dx = take(asset="${take('dx')}", rate_hz=${HZ}, source="body.dx", live=1) @control
food = map_range(in_min=0, in_max=0.03, out_min=0, out_max=1, clamp=true) @control
px = map_range(in_min=0, in_max=1, out_min=-0.42, out_max=0.42, clamp=true) @control
pz = map_range(in_min=0, in_max=1, out_min=-0.36, out_max=0.36, clamp=true) @control
move.out -> food.in
cx.out -> px.in
cy.out -> pz.in
skinm = field_mesh(field="length(p) - 0.45 + 0.04 * fbm(p * 3.0)", size=0.6, res=40)
skin = mesh_view(bodies=field, motion=${JSON.stringify(LAW)}, field_start=${JSON.stringify(START)}, field_height=-0.06, field_sub=8, motion_hz=60, render="studio", environment=stage, roughness=0.5, clearcoat=0.5, surface=${JSON.stringify(SURFACE)}${EMIT}, exposure=1.1, tilt=0, orbit=0)
skinm -> skin.mesh
food -> skin.s1
px -> skin.s2
pz -> skin.s3
drone = faust(code=${JSON.stringify(DRONE)})
mat = map_range(in_min=0, in_max=0.2, out_min=0, out_max=1, clamp=true)
bend = map_range(in_min=-1.5, in_max=1.5, out_min=-1, out_max=1, clamp=true)
skin.field_b -> mat.in; mat -> drone.matter
dx.out -> bend.in; bend -> drone.bend
spk = audio_out(gain=0.8)
drone.out1 -> spk.left; drone.out2 -> spk.right`
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: body touch', ops: low.ops }) as any
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
const out = await s.render()
const failed = Object.entries(out.nodes).filter(([, n]) => n.status !== 'ok' && n.status !== 'cached').map(([id, n]) => `${id}: ${n.error}`)
const fb = out.nodes['skin']?.outputs['field_b'] as Float64Array | undefined
const per = (x: number[] | Float64Array, hz: number) => Array.from({ length: DUR }, (_, k) => +Number(x[Math.min(x.length - 1, Math.floor(k * hz))]!).toFixed(3))
console.log(JSON.stringify({ failed, ms: Math.round(out.ms), body_presence_per_s: per(ch['presence']!, HZ), body_cx_per_s: per(ch['cx']!, HZ), body_dx_per_s: per(ch['dx']!, HZ), matter_per_s: fb ? per(fb, CR) : null, spk: (await s.probe('spk', 'out_left', 8) as any).line }, null, 1))
// where the hand touched: the field's matter b = r.y near the hand's place over the skin's front, against the rest
// of that face (the same frames; compared with NOHAND=1 this is the hand's own mark on the pattern)
const P = await s.motionPoses('skin')
if (P?.field) {
  const nv = P.bodies, F = P.field, sec = (k: number) => Math.min(P.steps - 1, Math.round(k * P.hz))
  // the patches the hand touches in the performance (cx, cy at those times, over the skin's front): the same
  // patches measured in both runs, so an empty room (NOHAND=1) is a like-for-like control
  const TOUCH: [number, number, number][] = [[6.5, -0.28, -0.14], [10.8, 0.27, -0.04], [18.5, 0.02, 0.15]]
  const near = ([t, hx, hz]: [number, number, number]) => {
    const k = sec(t)
    let a = 0, na = 0, b = 0, nb = 0
    for (let i = 0; i < nv; i++) {
      const x = P.origin[3 * i]!, yy = P.origin[3 * i + 1]!, z = P.origin[3 * i + 2]!, v = F.state[(k * nv + i) * 3 + 1]!
      if (Math.abs(yy) < 0.1) continue
      const d = Math.hypot(x - hx, z - hz)
      if (d < 0.15) { a += v; na++ } else if (d > 0.3) { b += v; nb++ }
    }
    return { t, at: [+hx.toFixed(2), +hz.toFixed(2)], near: +(a / Math.max(1, na)).toFixed(4), far: +(b / Math.max(1, nb)).toFixed(4) }
  }
  console.log(JSON.stringify({ touch: TOUCH.map(near) }))
}
console.log('ok', s.store.current.head.hash)
s.close()
