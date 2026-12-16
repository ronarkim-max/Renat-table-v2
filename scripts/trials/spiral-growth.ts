/**
 * Spiral Growth — a law of growth invented from a shown motion (V2-IMPL-84). The person circles a hand, widening as it
 * goes, and says: make this how the material grows. The learner does not map the hand to a value; it finds the law of
 * the motion itself — the few terms of how it changes (integral-form SINDy): a rotation at ω and a growth at g, about
 * where the hand circled. That law, unchanged, becomes the growth of a living surface (mesh_view bodies = field): every
 * vertex carries the motion's state, started at its own angle around the form, so the surface rises in ridges that turn
 * as the hand turned and swell as the circle widened. The causality stays a text the person can read and edit: change
 * ω and the material turns faster, set g < 0 and it decays.
 * The hand is replayed through the camera's tracker (synthetic landmarks, seeded): the same path as a camera.
 *   node scripts/trials/spiral-growth.ts <dir>
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { HandTracker, type Landmark } from '../../src/core/hand.ts'
import { discoverDynamics } from '../../src/core/learn.ts'
import { Session } from '../../src/host/session.ts'

function hand(x: number, y: number): Landmark[] {
  const base: [number, number][] = [[0, 0], [-0.3, 0.25], [-0.45, 0.45], [-0.55, 0.65], [-0.6, 0.85], [-0.25, 0.9], [0, 0], [0, 0], [0, 0], [0, 1], [0, 0], [0, 0], [0, 0], [0.22, 0.95], [0, 0], [0, 0], [0, 0], [0.42, 0.85], [0, 0], [0, 0], [0, 0]]
  const pts = base.map(p => [...p] as [number, number])
  for (const m of [5, 9, 13, 17]) { let [px, py] = pts[m]!, a = Math.PI / 2; for (let j = 1; j <= 3; j++) { px += 0.33 * Math.cos(a); py += 0.33 * Math.sin(a); pts[m + j] = [px, py] } }
  return pts.map(([u, v]) => ({ x: 1 - (x + 0.15 * u), y: 1 - (y + 0.15 * v), z: 0 }))
}
// the demonstration: 12 s at 30 Hz, a circle every 2 s, widening 8 % a second, a shaking hand
let seed = 5; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32)
const rate = 30, n = 12 * rate, w = Math.PI, g = Math.log(1.08), tr = new HandTracker(), xs: number[] = [], ys: number[] = []
for (let i = 0; i < n; i++) {
  const t = i / rate, rad = 0.08 * Math.exp(g * t)
  const o = tr.frame([{ landmarks: hand(0.6 + rad * Math.cos(w * t) + (rnd() - 0.5) * 0.004, 0.5 + rad * Math.sin(w * t) + (rnd() - 0.5) * 0.004) }], t)
  xs.push(o['r.x']! - 0.6); ys.push(o['r.y']! - 0.5)
}
const t0 = performance.now()
const D = discoverDynamics({ state: [xs, ys], rate, degree: 2 })
const ms = performance.now() - t0

// the material: a sphere whose surface carries the motion's state, each vertex started at its own angle around z
// (the hand's phase laid around the form) with a small common offset; it rises by the first channel
const DUR = 10, CR = 60
// cos 3θ and sin 3θ of the angle around z from the unit direction (c, s): 4c³ − 3c, 3s − 4s³
const C = 'p.x / max(length(vec3(p.x, p.y, 0.0)), 0.0001)', S = 'p.y / max(length(vec3(p.x, p.y, 0.0)), 0.0001)'
const START = `vec3(0.03 + 0.02 * (4.0 * pow(${C}, 3.0) - 3.0 * ${C}), 0.02 * (3.0 * ${S} - 4.0 * pow(${S}, 3.0)), 0.0)`
const GROWTH = D.flow
const s = Session.create(process.argv[2] ?? 'trial-spiral-growth', 'spiral-growth', 'Spiral Growth')
const PIECE = `title "Spiral Growth"
clock rate=${CR} duration=${DUR} audio=48000
ballm = field_mesh(field="length(p) - 0.4", size=0.5, res=48)
ball = mesh_view(bodies=field, motion=${JSON.stringify(GROWTH)}, field_start=${JSON.stringify(START)}, field_height=0.6, field_sub=4, motion_hz=60, render="studio", environment=stage, roughness=0.4, clearcoat=0.5, surface=${JSON.stringify('mix(vec3(0.2, 0.35, 0.3), vec3(0.95, 0.8, 0.5), smoothstep(-0.05, 0.08, r.x))')}, tilt=25)
ballm -> ball.mesh`
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const h = s.store.current.head
if (!s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: spiral growth', ops: low.ops }).ok) process.exit(1)
const r = await s.render()
const failed = Object.entries(r.nodes).filter(([, x]) => x.status !== 'ok' && x.status !== 'cached').map(([id, x]) => `${id}: ${x.error}`)
const fa = r.nodes['ball']?.outputs['field_a'] as Float64Array | undefined, fb = r.nodes['ball']?.outputs['field_b'] as Float64Array | undefined
// what the law says the mean state does (the law is affine in r: the mean follows it; the start's mean is (0.03, 0))
const meanLaw = (() => { const cx = (j: number, t: string) => { const k = D.terms[j]!.indexOf(t); return k < 0 ? 0 : D.coef[j]![k]! }
  let x = 0.03, y = 0; const out: number[] = []; const dt = 1 / (CR * 4)
  for (let i = 0; i < DUR * CR; i++) { out.push(x); for (let k = 0; k < 4; k++) { const fx = (a: number, b: number) => cx(0, '1.0') + cx(0, 'r.x') * a + cx(0, 'r.y') * b, fy = (a: number, b: number) => cx(1, '1.0') + cx(1, 'r.x') * a + cx(1, 'r.y') * b
    const mx = x + 0.5 * dt * fx(x, y), my = y + 0.5 * dt * fy(x, y); x += dt * fx(mx, my); y += dt * fy(mx, my) } }
  return out })()
const pick = (a: ArrayLike<number> | undefined, k: number) => a ? Array.from({ length: k }, (_, i) => +a[Math.floor((i * (a.length - 1)) / (k - 1))]!.toFixed(4)) : null
const corr = (() => { if (!fa) return null; const m = Math.min(fa.length, meanLaw.length); let sxy = 0, sxx = 0, syy = 0; const ma = fa.slice(0, m).reduce((a, b) => a + b, 0) / m, mb = meanLaw.slice(0, m).reduce((a, b) => a + b, 0) / m
  for (let i = 0; i < m; i++) { sxy += (fa[i]! - ma) * (meanLaw[i]! - mb); sxx += (fa[i]! - ma) ** 2; syy += (meanLaw[i]! - mb) ** 2 } return sxy / Math.sqrt(sxx * syy) })()
console.log(JSON.stringify({
  discover_ms: Math.round(ms), terms: D.terms, coef: D.coef.map(c => c.map(v => +v.toFixed(4))), shown: { omega: +w.toFixed(4), growth: +g.toFixed(4) },
  heldout_rollout_error: +D.heldout.toFixed(4), growth_law: GROWTH, failed,
  field_a: pick(fa, 11), law_mean: pick(meanLaw, 11), field_vs_law_correlation: corr && +corr.toFixed(4), field_b: pick(fb, 6),
}, null, 1))
console.log('ok', s.store.current.head.hash)
s.close()
