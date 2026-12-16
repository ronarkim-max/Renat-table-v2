/**
 * A new rule from a demonstration (V2-IMPL-77): among many signals of a performance, the learner finds the ones that
 * carry the intent and a law that reproduces the target on the part of the demonstration it did not see — curves,
 * several channels at once, memory (attack faster than release). The law it returns is run by the real law module
 * (the WebAssembly the audio thread uses): what is saved is what was measured.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { learn } from '../src/core/learn.ts'
import { Law } from '../src/core/kernels.ts'

/** run a law as the audio thread does (WebAssembly kernel), over up to four channels per step */
function run(law: string, r0: [number, number, number], s: number[][]): number[] {
  const k = new Law(); k.init({ law, r0x: r0[0], r0y: r0[1], r0z: r0[2] }, 0, 60, 4096)
  const out: number[] = []
  for (let i0 = 0; i0 < s.length; i0 += 512) {
    const n = Math.min(512, s.length - i0), ins = [0, 1, 2, 3].map(j => Float64Array.from({ length: n }, (_, i) => s[i0 + i]![j]!))
    const a = new Float64Array(n), b = new Float64Array(n)
    k.process(ins, [n, n, n, n], [a, b], n)
    out.push(...a)
  }
  return out
}
/** a performance: 40 channels of slow wandering (seeded), 60 per second, 40 s */
function performance(n = 2400) {
  let s = 99; const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32)
  const ch: Record<string, number[]> = {}
  for (let c = 0; c < 40; c++) {
    const v: number[] = []; let x = rnd(), vel = 0
    for (let i = 0; i < n; i++) { vel = 0.9 * vel + (rnd() - 0.5) * 0.02; x = Math.min(1, Math.max(0, x + vel)); v.push(x) }
    ch[`c${c}`] = v
  }
  return ch
}

test('from a performance: the channel that carries it, a curve, and its memory (attack faster than release)', () => {
  const ch = performance(), pinch = ch['c17']!
  // the person's intent (hidden): the sound opens as the fingers close (pinch small), quickly, and dies away slowly
  const want = pinch.map(v => 1 - (Math.min(1, Math.max(0, (v - 0.2) / 0.4)) ** 2 * (3 - 2 * Math.min(1, Math.max(0, (v - 0.2) / 0.4)))))
  let r = want[0]!; const target = want.map(v => (r = r + (v - r) * (v > r ? 0.4 : 0.05)))
  const L = learn({ inputs: ch, target, rate: 60 }, run)
  assert.equal(L.ranked[0]!.channel, 'c17', JSON.stringify(L.ranked.slice(0, 3)))
  assert.deepEqual(L.best.channels, ['c17'])
  assert.match(L.best.family, /curve\+attack\/release/, L.best.family)
  assert.ok(L.best.error < 0.03, `held-out error ${L.best.error}`)
  assert.ok(Math.abs(L.best.checked! - L.best.error) < 1e-3, `the law as run: ${L.best.checked} vs ${L.best.error}`)
  // a simpler rule is offered beside it (the front: error against size)
  assert.ok(L.front.length >= 2 && L.front[0]!.nodes < L.best.nodes)
})

test('from a performance: two channels together, nonlinearly (a rule a line cannot be)', () => {
  const ch = performance(), a = ch['c3']!, b = ch['c29']!
  // loud only where both hands are high and close in height: a bump in two dimensions
  const target = a.map((x, i) => Math.exp(-8 * ((x - 0.7) ** 2 + (b[i]! - 0.6) ** 2)))
  const L = learn({ inputs: ch, target, rate: 60 }, run)
  assert.deepEqual([...L.best.channels].sort(), ['c29', 'c3'].sort(), JSON.stringify(L.best.channels))
  assert.match(L.best.family, /radial/)
  const lin = L.front.concat([L.best]).find(c => c.family === 'linear' && c.channels.length === 2)
  assert.ok(L.best.error < 0.06 && (!lin || L.best.error < lin.error * 0.6), `radial ${L.best.error} vs linear ${lin?.error}`)
  assert.ok(Math.abs(L.best.checked! - L.best.error) < 2e-3, `as run ${L.best.checked} vs ${L.best.error}`)
})

test('a moment from a demonstration: a pose of two channels together, fired once on arrival; tested on what it did not see', async () => {
  const { learnEvents, onsets, matchEvents } = await import('../src/core/learn.ts')
  const { HandTracker, HAND_CHANNELS } = await import('../src/core/hand.ts')
  const { hand } = await import('./hand-fixture.ts')
  // 60 s at 30 Hz: the right hand wanders; now and then it pinches (low or high) or rises (open). The intent: a pinch
  // while the hand is high — marked by the person with ±50 ms of their own timing. Pinches low and rises without a
  // pinch are not it.
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  const rate = 30, n = 60 * rate, tr = new HandTracker(), ch: Record<string, number[]> = Object.fromEntries(HAND_CHANNELS.map(k => [k, [] as number[]]))
  const marks: number[] = []; let y = 0.4, x = 0.7, pinchUntil = -1, wasIt = false
  for (let i = 0; i < n; i++) {
    if (i % 45 === 0) { const r = rnd(); y = r < 0.5 ? 0.25 + 0.15 * rnd() : 0.65 + 0.15 * rnd(); if (rnd() < 0.6) pinchUntil = i + 10 + Math.floor(rnd() * 15) + Math.floor(rnd() * 8) }
    x = 0.7 + 0.05 * Math.sin(i / 23)
    const pinch = i < pinchUntil && i % 45 > 6
    const o = tr.frame([{ landmarks: hand({ x, y: y + 0.01 * Math.sin(i / 3), pinch, curl: 0 }) }], i / rate)
    for (const k of HAND_CHANNELS) ch[k]!.push(o[k]!)
    const it = pinch && y > 0.6
    if (it && !wasIt) marks.push(Math.max(0, i + Math.round((rnd() - 0.5) * 3)))
    wasIt = it
  }
  const used = Object.fromEntries(HAND_CHANNELS.filter(k => Math.max(...ch[k]!) - Math.min(...ch[k]!) > 1e-3).map(k => [k, ch[k]!]))
  const r = learnEvents({ inputs: used, marks, rate }, (law, r0, sv) => run(law, r0, sv))
  const b = r.best
  assert.ok(marks.length >= 12, `marks ${marks.length}`)
  assert.deepEqual([...b.channels].sort(), ['r.pinch', 'r.y'].sort(), `channels ${b.channels} (${JSON.stringify(b.conditions)})`)
  assert.ok(b.heldout.f1 >= 0.9, `held-out ${JSON.stringify(b.heldout)}`)
  assert.deepEqual(b.checked, b.heldout, 'the law as run fires exactly where the search said')
  assert.ok(Math.abs(b.timing_ms) < 80, `timing ${b.timing_ms}`)
  // pinches low are not it: none of its moments is more than 150 ms from a mark
  assert.ok(b.precision >= 0.9, `precision ${b.precision}`)
  if (process.env['SHOW']) console.log(JSON.stringify({ marks: marks.length, ranked: r.ranked.slice(0, 4), best: { ...b, law: b.law } }))
  void onsets; void matchEvents
})

test('a moment that depends on what came before: open, then a fist within a moment — not a fist reached slowly', async () => {
  const { learnEvents } = await import('../src/core/learn.ts')
  const { HandTracker, HAND_CHANNELS } = await import('../src/core/hand.ts')
  const { hand } = await import('./hand-fixture.ts')
  // a grab: the open hand closes to a fist within ~0.3 s (marked); a slow close: the hand rests half closed for 2 s,
  // then closes (not marked) — the same fist at the end, a different history
  let seed = 11; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  const rate = 30, tr = new HandTracker(), ch: Record<string, number[]> = Object.fromEntries(HAND_CHANNELS.map(k => [k, [] as number[]]))
  const marks: number[] = []; let i = 0
  const put = (curl: number) => { const o = tr.frame([{ landmarks: hand({ x: 0.7, y: 0.5, curl }) }], i / rate); for (const k of HAND_CHANNELS) ch[k]!.push(o[k]!); i++ }
  for (let rep = 0; rep < 40; rep++) {
    if (rnd() < 0.5) { for (let k = 0; k < 20; k++) put(0); for (let k = 0; k < 9; k++) put(k / 8); marks.push(i - 1 + Math.round((rnd() - 0.5) * 2)); for (let k = 0; k < 20; k++) put(1) }
    else { for (let k = 0; k < 10; k++) put(0); for (let k = 0; k < 60; k++) put(0.55); for (let k = 0; k < 6; k++) put(0.55 + 0.45 * k / 5); for (let k = 0; k < 20; k++) put(1) }
  }
  const used = Object.fromEntries(HAND_CHANNELS.filter(k => Math.max(...ch[k]!) - Math.min(...ch[k]!) > 1e-3).map(k => [k, ch[k]!]))
  const r = learnEvents({ inputs: used, marks, rate }, (law, r0, sv) => run(law, r0, sv))
  const b = r.best
  if (process.env['SHOW']) console.log(JSON.stringify({ marks: marks.length, best: b }))
  assert.equal(b.family, 'sequence', `a pose alone cannot tell them apart: ${JSON.stringify({ f1: b.f1, conditions: b.conditions })}`)
  assert.ok(b.heldout.f1 >= 0.9, `held-out ${JSON.stringify(b.heldout)}`)
  assert.deepEqual(b.checked, b.heldout, 'the law as run fires exactly where the search said')
})

test('a law of change from a shown motion: a hand spiralling out is found as rotation and growth, and runs as a law', async () => {
  const { discoverDynamics } = await import('../src/core/learn.ts')
  const { HandTracker } = await import('../src/core/hand.ts')
  const { hand } = await import('./hand-fixture.ts')
  // the right hand circles once every 2 s around (0.6, 0.5), the circle widening by 8 % a second; a hand shakes
  let seed = 5; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  const rate = 30, n = 12 * rate, w = Math.PI, g = Math.log(1.08), tr = new HandTracker(), xs: number[] = [], ys: number[] = []
  for (let i = 0; i < n; i++) {
    const t = i / rate, rad = 0.08 * Math.exp(g * t)
    const o = tr.frame([{ landmarks: hand({ x: 0.6 + rad * Math.cos(w * t) + (rnd() - 0.5) * 0.004, y: 0.5 + rad * Math.sin(w * t) + (rnd() - 0.5) * 0.004 }) }], t)
    xs.push(o['r.x']! - 0.6); ys.push(o['r.y']! - 0.5)
  }
  const D = discoverDynamics({ state: [xs, ys], rate, degree: 2 })
  if (process.env['SHOW']) console.log(JSON.stringify({ law: D.law, terms: D.terms, coef: D.coef, error: D.error, heldout: D.heldout }))
  // the rotation is there: dx/dt carries −ω·y, dy/dt +ω·x (ω = π), and the growth: +g on each own term
  const cx = (j: number, t: string) => { const k = D.terms[j]!.indexOf(t); return k < 0 ? 0 : D.coef[j]![k]! }
  assert.ok(Math.abs(cx(0, 'r.y') + w) < 0.35 && Math.abs(cx(1, 'r.x') - w) < 0.35, `rotation ${cx(0, 'r.y')}, ${cx(1, 'r.x')}`)
  assert.ok(cx(0, 'r.x') > 0 && cx(1, 'r.y') > 0, `growth ${cx(0, 'r.x')}, ${cx(1, 'r.y')}`)
  assert.ok(D.terms.every(t => t.length <= 4), `sparse: ${JSON.stringify(D.terms)}`)
  assert.ok(D.heldout < 0.25, `held-out rollout error ${D.heldout}`)
  // and it runs as a law in the law node (the same kernel as everything else): its own state, no inputs
  const out = run(D.law, D.r0, Array.from({ length: n }, () => [0, 0, 0, 0]))
  // the law node's out is r.x after each step: the rollout of the first channel, step for step
  const maxd = Math.max(...out.slice(0, 120).map((v, i) => Math.abs(v - D.rollout[0]![i + 1]!)))
  assert.ok(maxd < 1e-3, `law node vs rollout ${maxd}`)
})

test('a stiffening material shown by its motion: position alone, the cubic spring is found (degree 3) and predicts a bigger swing it never saw', async () => {
  const { discoverDynamics } = await import('../src/core/learn.ts')
  // x'' = −k x − c x' − b x³ (k 9, c 0.3, b 60): a jelly that wobbles at 3 rad/s small and much faster when pushed far
  const k = 9, c = 0.3, b = 60, rate = 60, n = 10 * rate, dt = 1 / rate, sub = 20
  const show = (x0: number) => { let x = x0, v = 0; const xs: number[] = [], vs: number[] = []
    for (let i = 0; i < n; i++) { xs.push(x); vs.push(v); for (let s = 0; s < sub; s++) { const h = dt / sub, a = (p: number, q: number) => -k * p - c * q - b * p ** 3
      const mx = x + 0.5 * h * v, mv = v + 0.5 * h * a(x, v); x += h * mv; v += h * a(mx, mv) } } return { xs, vs } }
  let seed = 3; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  const { xs } = show(0.3)
  const seen = xs.map(x => x + (rnd() - 0.5) * 0.002)
  // the velocity is not shown: it is read from the positions (central difference)
  const vs = seen.map((_, i) => (seen[Math.min(i + 1, n - 1)]! - seen[Math.max(i - 1, 0)]!) / ((Math.min(i + 1, n - 1) - Math.max(i - 1, 0)) * dt))
  const D = discoverDynamics({ state: [seen, vs], rate, degree: 3 })
  const cx = (j: number, t: string) => { const q = D.terms[j]!.indexOf(t); return q < 0 ? 0 : D.coef[j]![q]! }
  if (process.env['SHOW']) console.log(JSON.stringify({ terms: D.terms, coef: D.coef, heldout: D.heldout }))
  assert.ok(Math.abs(cx(0, 'r.y') - 1) < 0.1, `x' = v: ${cx(0, 'r.y')}`)
  assert.ok(Math.abs(cx(1, 'r.x') + k) < 1.5, `spring ${cx(1, 'r.x')}`)
  assert.ok(Math.abs(cx(1, 'r.x * r.x * r.x') + b) < 15, `stiffening ${cx(1, 'r.x * r.x * r.x')}`)
  // the found law, pushed twice as far as anything shown, swings as fast as the material would
  const big = show(0.6).xs, cross = (a: number[]) => a.slice(1).filter((v, i) => Math.sign(v) !== Math.sign(a[i]!)).length
  let x = 0.6, v = 0; const law: number[] = []
  for (let i = 0; i < n; i++) { law.push(x); for (let s = 0; s < 20; s++) { const h = dt / 20, a = (p: number, q: number) => cx(1, 'r.x') * p + cx(1, 'r.y') * q + cx(1, 'r.x * r.x * r.x') * p ** 3
    const mx = x + 0.5 * h * v, mv = v + 0.5 * h * a(x, v); x += h * mv; v += h * a(mx, mv) } }
  assert.ok(Math.abs(cross(law.slice(0, 120)) - cross(big.slice(0, 120))) <= 1, `zero crossings in 2 s: law ${cross(law.slice(0, 120))} vs material ${cross(big.slice(0, 120))}`)
})
