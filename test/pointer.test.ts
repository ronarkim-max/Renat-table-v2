import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HandTracker } from '../src/core/hand.ts'
import { OneEuro, Pointing, rayHit, faceOfTri } from '../src/core/pointer.ts'
import { hand } from './hand-fixture.ts'

/** a pointing hand: a fist with the index straight (the open hand's index joints) */
const point = (o: { x?: number; y?: number }) => { const f = hand({ ...o, curl: 1 }), op = hand({ ...o, curl: 0 }); for (const i of [5, 6, 7, 8]) f[i] = op[i]!; return f }

test('pointing: a pointing hand aims, an open hand, a fist and a V do not; ax, ay is the index tip', () => {
  const ch = (h: ReturnType<typeof hand>) => new HandTracker().frame([{ landmarks: h }], 0)
  const p = ch(point({ x: 0.3, y: 0.4 })), open = ch(hand({ x: 0.3 })), fist = ch(hand({ x: 0.3, curl: 1 }))
  const v = point({ x: 0.3 }); const op = hand({ x: 0.3 }); for (const i of [9, 10, 11, 12]) v[i] = op[i]!
  assert.ok(p['l.aim']! > 0.9, `point ${p['l.aim']}`)
  for (const [n, s] of [['open', open], ['fist', fist], ['V', ch(v)]] as const) assert.ok(s['l.aim']! < 0.2, `${n} ${s['l.aim']}`)
  // the index tip: 0.15·(0.9 + 0.99) above the wrist (index knuckle at (−0.25, 0.9), three straight joints of 0.33)
  assert.ok(Math.abs(p['l.ax']! - (0.3 - 0.25 * 0.15)) < 0.01 && Math.abs(p['l.ay']! - (0.4 + 1.89 * 0.15)) < 0.01, `${p['l.ax']}, ${p['l.ay']}`)
})

test('pointing on and off: held 80 ms to begin, hysteresis, the pointing hand keeps the pointer while two cross', () => {
  const tr = new HandTracker(), pt = new Pointing()
  const at = (hs: ReturnType<typeof hand>[], t: number) => pt.frame(tr.frame(hs.map(landmarks => ({ landmarks })), t), t)
  assert.equal(at([point({ x: 0.3 })], 0).on, false, 'not at once')
  assert.equal(at([point({ x: 0.3 })], 0.05).on, false)
  const on = at([point({ x: 0.3 })], 0.1)
  assert.ok(on.on && on.side === 'l')
  // the other hand comes in open and crosses over; the pointing one keeps the pointer (its side, its tip)
  let last = on
  for (let k = 1; k <= 20; k++) { const t = 0.1 + k / 30; last = at([point({ x: 0.3 + 0.01 * k }), hand({ x: 0.8 - 0.03 * k })], t); assert.ok(last.on && last.side === 'l', `frame ${k}: ${JSON.stringify(last)}`) }
  // the hand opens: off
  assert.equal(at([hand({ x: 0.5 }), hand({ x: 0.2 })], 1).on, false)
})

test('the 1€ filter: still input stays still, a step is followed, jitter shrinks', () => {
  const f = new OneEuro(1.2, 1.5)
  let y = 0
  for (let k = 0; k < 30; k++) y = f.filter(0.5, k / 30)
  assert.equal(y, 0.5)
  for (let k = 30; k < 45; k++) y = f.filter(0.8, k / 30)
  assert.ok(Math.abs(y - 0.8) < 0.01, `step followed: ${y}`)
  // ±0.01 jitter around 0.8 at 30 Hz: the output moves far less than the input
  let lo = 1, hi = 0
  for (let k = 45; k < 105; k++) { y = f.filter(0.8 + (k % 2 ? 0.01 : -0.01), k / 30); if (k > 60) { lo = Math.min(lo, y); hi = Math.max(hi, y) } }
  assert.ok(hi - lo < 0.008, `jitter ${hi - lo}`)
})

test('a ray meets the nearest triangle, from either side; faces from triangles', () => {
  // two unit squares (two triangles each) at z = 0 and z = 1
  const pos = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]
  const idx = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]
  const down = rayHit([0.7, 0.2, 5], [0, 0, -1], pos, idx)!
  assert.ok(down.tri >= 2 && Math.abs(down.point[2] - 1) < 1e-9, 'from above: the upper square')
  const up = rayHit([0.7, 0.2, -5], [0, 0, 1], pos, idx)!
  assert.ok(up.tri < 2 && Math.abs(up.point[2]) < 1e-9, 'from below: the lower one (back faces count)')
  assert.equal(rayHit([2, 2, 5], [0, 0, -1], pos, idx), null)
  // faces: a quad as one face (6 index entries), then two triangles as two faces
  assert.deepEqual([0, 1, 2, 3].map(t => faceOfTri([0, 6, 9, 12], t)), [0, 0, 1, 2])
})

test('a moving fingertip drawn where it is: carried forward by its velocity over the latency', () => {
  // a fingertip sweeping at 0.6 screens a second (sinusoidally, 1 Hz), seen 60 ms late with ±0.002 jitter, 30 Hz
  let seed = 3; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  const lat = 0.06, at = (t: number) => 0.5 + 0.1 * Math.sin(2 * Math.PI * t)
  const run = (lead: number) => {
    const p = new Pointing(); let e = 0, k = 0
    for (let i = 0; i < 300; i++) {
      const t = i / 30, ch = { 'r.present': 1, 'r.aim': 1, 'r.ax': at(t) + (rnd() - 0.5) * 0.004, 'r.ay': 0.5 }
      const o = p.frame(ch, t, lead)
      if (o.on && i > 30) { e += (o.x - at(t + lat)) ** 2; k++ }
    }
    return Math.sqrt(e / k)
  }
  const late = run(0), ahead = run(lat)
  assert.ok(ahead < 0.65 * late && ahead < 0.025, `error at display time: ${late.toFixed(4)} → ${ahead.toFixed(4)}`)
  // at rest: no worse than the hand's own jitter (±0.002 uniform: rms 0.00115)
  const p = new Pointing(), xs: number[] = []
  for (let i = 0; i < 300; i++) { const o = p.frame({ 'r.present': 1, 'r.aim': 1, 'r.ax': 0.5 + (rnd() - 0.5) * 0.004, 'r.ay': 0.5 }, i / 30, lat); if (i > 30) xs.push(o.x) }
  const m = xs.reduce((a, b) => a + b, 0) / xs.length, jit = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length)
  assert.ok(jit < 0.0016, `jitter at rest ${jit}`)
})
