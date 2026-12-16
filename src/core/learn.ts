/**
 * A new rule from a demonstration (V2-IMPL-77): the person performs — body and hand takes as the signals they made — and
 * says what should follow from it (a target signal: a value they set, a take they recorded, examples). The learner
 * finds which of their signals carry the intent and a law over them, in the shared law language (the `law` node:
 * s1..s4, its own state r), that reproduces the target: a program, not a black box — it can be read, edited, saved,
 * moved to another work, and runs live and in renders alike.
 *
 * Search (in the spirit of Wekinator's example-based mapping and small symbolic regression): rank channels by what
 * one channel alone explains; then fit families of growing expressiveness on the chosen 1–3 channels — linear, a
 * smoothstep curve, radial bases (several channels, nonlinear, local), each with or without state: a lag (the
 * target follows slowly) or attack/release (it rises and falls at different speeds: hysteresis). Each is scored on
 * the demonstration's last quarter it did not see, with a size penalty; every candidate is kept on the front of error
 * against size, so a person can choose a simpler rule. The chosen law is checked by running it (the real law
 * module, `run`): what is saved is what was measured.
 */

export type Demo = { inputs: Record<string, ArrayLike<number>>; target: ArrayLike<number>; rate: number }
export type Candidate = { family: string; channels: string[]; law: string; r0: [number, number, number]; nodes: number; params: number; error: number; train: number; score: number; checked?: number }

const f6 = (x: number) => { const s = (Math.round(x * 1e6) / 1e6).toString(); return s.includes('.') || s.includes('e') ? s : s + '.0' }
const S = (k: number) => `s${k + 1}`

/** least squares: y ≈ X w (X rows of features), with a small ridge for stability */
function lsq(X: number[][], y: number[], ridge = 1e-6): number[] {
  const m = X[0]!.length, A = Array.from({ length: m }, () => new Float64Array(m)), b = new Float64Array(m)
  for (let i = 0; i < X.length; i++) { const x = X[i]!; for (let p = 0; p < m; p++) { b[p]! += x[p]! * y[i]!; const Ap = A[p]!; for (let q = 0; q < m; q++) Ap[q]! += x[p]! * x[q]! } }
  for (let p = 0; p < m; p++) { const Ap = A[p]!; Ap[p] = Ap[p]! + ridge * (1 + Ap[p]!) }
  // Gaussian elimination with partial pivoting
  const w = Array.from(b), M = A.map(r => Array.from(r))
  for (let c = 0; c < m; c++) {
    let piv = c; for (let r = c + 1; r < m; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r
    ;[M[c], M[piv]] = [M[piv]!, M[c]!]; [w[c], w[piv]] = [w[piv]!, w[c]!]
    const d = M[c]![c]! || 1e-12
    for (let r = 0; r < m; r++) if (r !== c) { const Mr = M[r]!, Mc = M[c]!, f = Mr[c]! / d; for (let q = c; q < m; q++) Mr[q] = Mr[q]! - f * Mc[q]!; w[r] = w[r]! - f * w[c]! }
  }
  return w.map((v, i) => v / (M[i]![i]! || 1e-12))
}
const rmse = (a: ArrayLike<number>, b: ArrayLike<number>, i0 = 0, i1 = a.length) => { let s = 0; for (let i = i0; i < i1; i++) s += (a[i]! - b[i]!) ** 2; return Math.sqrt(s / Math.max(1, i1 - i0)) }
const smooth = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t) }

/** a static map's values, then with state: lag (a) or attack/release (up, down) — as the law node runs them */
function withState(f: number[], kind: 'none' | 'lag' | 'ar', a: number, b = a): number[] {
  if (kind === 'none') return f
  const y = new Array<number>(f.length); let r = f[0]!
  for (let i = 0; i < f.length; i++) { const k = kind === 'lag' ? a : f[i]! > r ? a : b; r = r + (f[i]! - r) * k; y[i] = r }
  return y
}
const lawState = (expr: string, kind: 'none' | 'lag' | 'ar', a: number, b = a) =>
  kind === 'none' ? `vec3(${expr}, 0.0, 0.0)` : kind === 'lag' ? `vec3(r.x + (${expr} - r.x) * ${f6(a)}, 0.0, 0.0)` : `vec3(r.x + (${expr} - r.x) * mix(${f6(b)}, ${f6(a)}, step(r.x, ${expr})), 0.0, 0.0)`

/**
 * Learn rules from a demonstration. `run(law, r0, inputs)` — the real law module over the chosen channels — checks each
 * kept candidate (its `checked` error must match). Returns the candidates, best first, and the front (error vs size).
 */
export function learn(d: Demo, run?: (law: string, r0: [number, number, number], s: number[][]) => number[]): { best: Candidate; front: Candidate[]; ranked: { channel: string; explains: number }[] } {
  const y = Array.from(d.target), n = y.length, cut = Math.floor(n * 0.75)
  const names = Object.keys(d.inputs).filter(k => d.inputs[k]!.length >= n)
  const col = (k: string) => Array.from({ length: n }, (_, i) => Number(d.inputs[k]![i]))
  const varY = (() => { const m = y.reduce((a, b) => a + b, 0) / n; return y.reduce((a, b) => a + (b - m) ** 2, 0) / n || 1e-12 })()
  // 1. which channels carry it: what each explains alone (the better of a line and a curve), on the training part
  const ranked = names.map(k => {
    const x = col(k), lo = Math.min(...x), hi = Math.max(...x)
    if (hi - lo < 1e-9) return { channel: k, explains: 0 }
    let best = Infinity
    for (const [e0, e1] of [[lo, hi], [hi, lo], [lo + (hi - lo) * 0.25, lo + (hi - lo) * 0.75], [hi - (hi - lo) * 0.25, lo + (hi - lo) * 0.25]] as [number, number][]) {
      const g = x.map(v => smooth(e0, e1, v)), w = lsq(g.slice(0, cut).map(v => [1, v]), y.slice(0, cut))
      best = Math.min(best, rmse(g.map(v => w[0]! + w[1]! * v), y, 0, cut) ** 2)
    }
    const w = lsq(x.slice(0, cut).map(v => [1, v]), y.slice(0, cut))
    best = Math.min(best, rmse(x.map(v => w[0]! + w[1]! * v), y, 0, cut) ** 2)
    return { channel: k, explains: Math.max(0, 1 - best / varY) }
  }).sort((a, b) => b.explains - a.explains)
  const top = ranked.filter(r => r.explains > 0.02).slice(0, 3).map(r => r.channel)
  if (!top.length) top.push(ranked[0]?.channel ?? names[0]!)
  const cands: Candidate[] = []
  const add = (family: string, channels: string[], pred: number[], expr: string, kind: 'none' | 'lag' | 'ar', a: number, b: number, nodes: number, params: number) => {
    const sp = withState(pred, kind, a, b), error = rmse(sp, y, cut, n), train = rmse(sp, y, 0, cut)
    cands.push({ family: family + (kind === 'none' ? '' : kind === 'lag' ? '+lag' : '+attack/release'), channels, law: lawState(expr, kind, a, b), r0: [kind === 'none' ? 0 : pred[0]!, 0, 0], nodes: nodes + (kind === 'none' ? 0 : kind === 'lag' ? 5 : 9), params: params + (kind === 'none' ? 0 : kind === 'lag' ? 1 : 2), error, train, score: 0 })
  }
  const stateful = (family: string, channels: string[], pred: number[], expr: string, nodes: number, params: number) => {
    add(family, channels, pred, expr, 'none', 0, 0, nodes, params)
    // lag and attack/release: their speeds on a small grid (per step), fitted on the training part
    const grid = [0.02, 0.05, 0.1, 0.2, 0.4, 0.7]
    let bl = { e: Infinity, a: 1 }; for (const a of grid) { const e = rmse(withState(pred, 'lag', a), y, 0, cut); if (e < bl.e) bl = { e, a } }
    add(family, channels, pred, expr, 'lag', bl.a, bl.a, nodes, params)
    let ba = { e: Infinity, a: 1, b: 1 }; for (const a of grid) for (const b of grid) { const e = rmse(withState(pred, 'ar', a, b), y, 0, cut); if (e < ba.e) ba = { e, a, b } }
    if (ba.a !== ba.b) add(family, channels, pred, expr, 'ar', ba.a, ba.b, nodes, params)
  }
  // 2. families on the chosen channels (s1.. in the law: the channels' order in `channels`)
  for (let m = 1; m <= top.length; m++) {
    const ch = top.slice(0, m), X = ch.map(col)
    // linear
    const wl = lsq(Array.from({ length: cut }, (_, i) => [1, ...X.map(x => x[i]!)]), y.slice(0, cut))
    const pl = Array.from({ length: n }, (_, i) => wl[0]! + X.reduce((a, x, j) => a + wl[j + 1]! * x[i]!, 0))
    stateful('linear', ch, pl, [f6(wl[0]!), ...X.map((_, j) => `${f6(wl[j + 1]!)} * ${S(j)}`)].join(' + '), 2 + 3 * m, 1 + m)
    if (m === 1) {
      // a curve: smoothstep between two thresholds (a grid over the channel's range), scaled and offset
      const x = X[0]!, lo = Math.min(...x), hi = Math.max(...x), q = (u: number) => lo + (hi - lo) * u
      let bs = { e: Infinity, e0: 0, e1: 1, w: [0, 1] }
      for (const u0 of [0, 0.1, 0.25, 0.4, 0.6, 0.75, 0.9, 1]) for (const u1 of [0, 0.1, 0.25, 0.4, 0.6, 0.75, 0.9, 1]) {
        if (u0 === u1) continue
        const g = x.map(v => smooth(q(u0), q(u1), v)), w = lsq(g.slice(0, cut).map(v => [1, v]), y.slice(0, cut))
        const e = rmse(g.map(v => w[0]! + w[1]! * v), y, 0, cut)
        if (e < bs.e) bs = { e, e0: q(u0), e1: q(u1), w }
      }
      const ps = x.map(v => bs.w[0]! + bs.w[1]! * smooth(bs.e0, bs.e1, v))
      stateful('curve', ch, ps, `${f6(bs.w[0]!)} + ${f6(bs.w[1]!)} * smoothstep(${f6(bs.e0)}, ${f6(bs.e1)}, s1)`, 9, 4)
    }
    if (m >= 2) {
      // radial bases over the chosen channels (each scaled to its range): 6 centres from the training part
      const lo = X.map(x => Math.min(...x)), sc = X.map((x, j) => (Math.max(...x) - lo[j]!) || 1)
      const Z = Array.from({ length: n }, (_, i) => [0, 1, 2].map(j => (j < m ? (X[j]![i]! - lo[j]!) / sc[j]! : 0)))
      const K = 6, C: number[][] = Array.from({ length: K }, (_, k) => Z[Math.floor(((k + 0.5) / K) * cut)]!.slice())
      for (let it = 0; it < 12; it++) {
        const sum = C.map(() => [0, 0, 0, 0])
        for (let i = 0; i < cut; i++) { let bk = 0, bd = Infinity; for (let k = 0; k < K; k++) { const dd = (Z[i]![0]! - C[k]![0]!) ** 2 + (Z[i]![1]! - C[k]![1]!) ** 2 + (Z[i]![2]! - C[k]![2]!) ** 2; if (dd < bd) { bd = dd; bk = k } } const sb = sum[bk]!; for (let j = 0; j < 3; j++) sb[j] = sb[j]! + Z[i]![j]!; sb[3] = sb[3]! + 1 }
        for (let k = 0; k < K; k++) if (sum[k]![3]! > 0) for (let j = 0; j < 3; j++) C[k]![j] = sum[k]![j]! / sum[k]![3]!
      }
      let br = { e: Infinity, g: 1, w: [] as number[] }
      for (const g of [2, 5, 10, 20, 40]) {
        const F = Z.map(z => [1, ...C.map(c => Math.exp(-g * ((z[0]! - c[0]!) ** 2 + (z[1]! - c[1]!) ** 2 + (z[2]! - c[2]!) ** 2)))])
        const w = lsq(F.slice(0, cut), y.slice(0, cut), 1e-4), e = rmse(F.map(f => f.reduce((a, v, i) => a + v * w[i]!, 0)), y, 0, cut)
        if (e < br.e) br = { e, g, w }
      }
      const F = Z.map(z => [1, ...C.map(c => Math.exp(-br.g * ((z[0]! - c[0]!) ** 2 + (z[1]! - c[1]!) ** 2 + (z[2]! - c[2]!) ** 2)))])
      const pr = F.map(f => f.reduce((a, v, i) => a + v * br.w[i]!, 0))
      // in the law: z = (s - lo) / scale per channel, as a vec3 (p is (s1, s2, s3))
      const zv = `vec3(${[0, 1, 2].map(j => (j < m ? `(${S(j)} - ${f6(lo[j]!)}) * ${f6(1 / sc[j]!)}` : '0.0')).join(', ')})`
      const terms = C.map((c, k) => `${f6(br.w[k + 1]!)} * exp(-${f6(br.g)} * dot(${zv} - vec3(${c.map(f6).join(', ')}), ${zv} - vec3(${c.map(f6).join(', ')})))`)
      stateful('radial', ch, pr, [f6(br.w[0]!), ...terms].join(' + '), 4 + K * (10 + 6 * m), 2 + K * (1 + m))
    }
  }
  // 3. score (BIC-like, on the part not seen): n·log(error²) + (fitted numbers)·log(n) — a rule with fewer numbers
  // wins a near-tie, a much better one wins whatever its size; the front of error vs size for the person to choose
  const nt = n - cut
  for (const c of cands) c.score = nt * Math.log(c.error ** 2 + 1e-12) + c.params * Math.log(nt)
  cands.sort((a, b) => a.score - b.score)
  const front = cands.filter(c => !cands.some(o => o !== c && o.error <= c.error && o.nodes <= c.nodes && (o.error < c.error || o.nodes < c.nodes))).sort((a, b) => a.nodes - b.nodes)
  // 4. what is kept is what was measured: run the law itself over the demonstration
  if (run) for (const c of [cands[0]!, ...front]) {
    const s = Array.from({ length: n }, (_, i) => [0, 1, 2, 3].map(j => (j < c.channels.length ? Number(d.inputs[c.channels[j]!]![i]) : 0)))
    const out = run(c.law, c.r0, s)
    c.checked = rmse(out, y, cut, n)
  }
  return { best: cands[0]!, front, ranked: ranked.slice(0, 8) }
}

// ---------------------------------------------------------------- moments (V2-IMPL-81)
export type EventCandidate = { family: 'pose' | 'sequence'; channels: string[]; law: string; r0: [number, number, number]; conditions: { channel: string; above: boolean; on: number; off: number }[]; after?: { channel: string; above: boolean; on: number; off: number; within_s: number }; release_s?: number; precision: number; recall: number; f1: number; timing_ms: number; heldout: { precision: number; recall: number; f1: number }; checked?: { precision: number; recall: number; f1: number } }

/** detected moments (rising edges of a 0/1 signal) against the marked ones: matched within `tol` samples, once each */
export function matchEvents(found: number[], marked: number[], tol: number): { precision: number; recall: number; f1: number; timing: number } {
  const used = new Set<number>(); let hit = 0, dt = 0
  for (const m of marked) {
    let best = -1, bd = Infinity
    for (let k = 0; k < found.length; k++) { if (used.has(k)) continue; const d = Math.abs(found[k]! - m); if (d <= tol && d < bd) { bd = d; best = k } }
    if (best >= 0) { used.add(best); hit++; dt += found[best]! - m }
  }
  const precision = found.length ? hit / found.length : marked.length ? 0 : 1, recall = marked.length ? hit / marked.length : 1
  return { precision, recall, f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0, timing: hit ? dt / hit : 0 }
}
/** rising edges of a signal above 0.5 */
export const onsets = (x: ArrayLike<number>) => { const o: number[] = []; for (let i = 1; i < x.length; i++) if (x[i]! > 0.5 && x[i - 1]! <= 0.5) o.push(i); if (x.length && x[0]! > 0.5) o.unshift(0); return o }

/**
 * A moment from a demonstration: the person performs and marks when something should happen (a tap, a key, a hit in
 * a take — `marks`, sample indices). The learner finds a pose — one to three channels each past a threshold, together
 * — whose arrival is the moment, with hysteresis (on at one threshold, off at a relaxed one, so a shaking hand does
 * not fire twice) and fires once on each arrival. As a law: r.z holds the pose, r.x is 1 on the sample it is reached.
 * Scored by matching its moments to the marks (within ±150 ms) on the demonstration's last quarter it did not see.
 */
export function learnEvents(d: { inputs: Record<string, ArrayLike<number>>; marks: number[]; rate: number }, run?: (law: string, r0: [number, number, number], s: number[][]) => number[]): { best: EventCandidate; ranked: { channel: string; separates: number }[] } {
  const names = Object.keys(d.inputs), n = Math.min(...names.map(k => d.inputs[k]!.length)), cut = Math.floor(n * 0.75)
  const tol = Math.round(0.15 * d.rate), near = Math.round(0.1 * d.rate)
  const col = (k: string) => Array.from({ length: n }, (_, i) => Number(d.inputs[k]![i]))
  const marks = [...d.marks].filter(i => i >= 0 && i < n).sort((a, b) => a - b), trainMarks = marks.filter(i => i < cut), testMarks = marks.filter(i => i >= cut)
  // what each channel is like just after the marks against elsewhere (training part): how well a threshold separates
  const isNear = new Uint8Array(n); for (const m of trainMarks) for (let i = m; i <= Math.min(n - 1, m + near); i++) isNear[i] = 1
  const ranked = names.map(k => {
    const x = col(k), pos: number[] = [], neg: number[] = []
    for (let i = 0; i < cut; i++) (isNear[i] ? pos : neg).push(x[i]!)
    if (!pos.length || !neg.length) return { channel: k, separates: 0 }
    // AUC by ranks (how often a value near a mark exceeds one elsewhere), folded: 0.5 = none, 1 = perfect either way
    const all = [...pos.map(v => [v, 1]), ...neg.map(v => [v, 0])].sort((a, b) => a[0]! - b[0]!)
    let rk = 0, sp = 0; for (let i = 0; i < all.length; i++) { rk = i + 1; if (all[i]![1]) sp += rk }
    const auc = (sp - (pos.length * (pos.length + 1)) / 2) / (pos.length * neg.length)
    return { channel: k, separates: Math.max(auc, 1 - auc) }
  }).sort((a, b) => b.separates - a.separates)
  const top = ranked.filter(r => r.separates > 0.6).slice(0, 4).map(r => r.channel)
  if (!top.length) top.push(ranked[0]!.channel)
  // candidate conditions per channel: a direction and a threshold from the values near the marks
  type Cond = { channel: string; above: boolean; on: number; off: number }
  const conds: Cond[] = []
  for (const k of top) {
    const x = col(k), lo = Math.min(...x), hi = Math.max(...x), span = hi - lo || 1
    const pv: number[] = []; for (let i = 0; i < cut; i++) if (isNear[i]) pv.push(x[i]!)
    pv.sort((a, b) => a - b)
    const qs = [0.1, 0.25, 0.5, 0.75, 0.9].map(q => pv[Math.floor(q * (pv.length - 1))]!)
    for (const above of [true, false]) for (const on of qs) conds.push({ channel: k, above, on, off: above ? on - 0.1 * span : on + 0.1 * span })
  }
  // detection with hysteresis, as the law runs it: held = on-condition, or held before and still within off
  const X: Record<string, number[]> = Object.fromEntries(top.map(k => [k, col(k)]))
  // (and in time: once reached, the pose is let go only after it has been gone for `rel` seconds — a pinch that parts
  // for a frame, a hand that shakes across the threshold, is still the same pose)
  let rel = 0
  const detect = (cs: Cond[], i0: number, i1: number, release = rel) => {
    const out: number[] = []; let z = 0; const dec = release > 0 ? 1 / Math.max(1, release * d.rate) : 2
    for (let i = i0; i < i1; i++) {
      let on = 1, stay = 1
      for (const c of cs) { const v = X[c.channel]![i]!; on *= (c.above ? v >= c.on : v <= c.on) ? 1 : 0; stay *= (c.above ? v >= c.off : v <= c.off) ? 1 : 0 }
      if (on && z <= 1e-9) out.push(i)
      z = Math.max(on, stay ? z : Math.max(z - dec, 0))
    }
    return out
  }
  let best: { cs: Cond[]; f1: number; size: number } = { cs: [conds[0]!], f1: -1, size: 1 }
  const tryIt = (cs: Cond[]) => { const m = matchEvents(detect(cs, 0, cut), trainMarks, tol); if (m.f1 > best.f1 + 1e-9 || (Math.abs(m.f1 - best.f1) < 1e-9 && cs.length < best.size)) best = { cs, f1: m.f1, size: cs.length } }
  for (const a of conds) tryIt([a])
  // two and three together (different channels): greedy from the best singles
  const singles = conds.map(c => ({ c, f: matchEvents(detect([c], 0, cut), trainMarks, tol).f1 })).sort((a, b) => b.f - a.f).slice(0, 16).map(x => x.c)
  for (let i = 0; i < singles.length; i++) for (const b of conds) if (b.channel !== singles[i]!.channel) tryIt([singles[i]!, b])
  if (best.cs.length === 2) for (const c of conds) if (!best.cs.some(x => x.channel === c.channel)) tryIt([...best.cs, c])
  // the release time: the shortest that loses nothing on the training part (a longer one would merge true repeats)
  { let bf = -1; for (const r of [0, 0.1, 0.2, 0.35]) { const f = matchEvents(detect(best.cs, 0, cut, r), trainMarks, tol).f1; if (f > bf + 1e-9) { bf = f; rel = r } } best.f1 = bf }
  // a sequence (temporal dependency): pose A, then pose B within T — when no pose alone tells the moment (the same
  // end pose reached another way is not it). A's last moment is remembered as a timer that runs down over T.
  let seq: { a: Cond; cs: Cond[]; T: number; f1: number } | null = null
  const detectSeq = (a: Cond, cs: Cond[], T: number, i0: number, i1: number) => {
    const out: number[] = []; let z = 0, timer = 0; const dec = 1 / Math.max(1, T * d.rate), zdec = rel > 0 ? 1 / Math.max(1, rel * d.rate) : 2
    for (let i = i0; i < i1; i++) {
      const va = X[a.channel]![i]!, aon = (a.above ? va >= a.on : va <= a.on) ? 1 : 0
      let on = 1, stay = 1
      for (const c of cs) { const v = X[c.channel]![i]!; on *= (c.above ? v >= c.on : v <= c.on) ? 1 : 0; stay *= (c.above ? v >= c.off : v <= c.off) ? 1 : 0 }
      if (on && z <= 1e-9 && timer > 0) out.push(i)
      z = Math.max(on, stay ? z : Math.max(z - zdec, 0)); timer = Math.max(aon, timer - dec)
    }
    return out
  }
  if (best.f1 < 0.85) {
    for (const a of conds) for (const T of [0.3, 0.6, 1.0, 1.5]) {
      if (best.cs.some(c => c.channel === a.channel && c.above === a.above && c.on === a.on)) continue
      const m = matchEvents(detectSeq(a, best.cs, T, 0, cut), trainMarks, tol)
      if (m.f1 > (seq?.f1 ?? best.f1) + 0.05) seq = { a, cs: best.cs, T, f1: m.f1 }
    }
  }
  const cs = best.cs, channels = [...new Set([...cs.map(c => c.channel), ...(seq ? [seq.a.channel] : [])])]
  const S3 = (c: Cond, thr: number) => { const s = S(channels.indexOf(c.channel)); return c.above ? `step(${f6(thr)}, ${s})` : `step(${s}, ${f6(thr)})` }
  const on = cs.map(c => S3(c, c.on)).join(' * '), stay = cs.map(c => S3(c, c.off)).join(' * ')
  // r.z: the pose's hold (1 when reached; while gone, it runs down over the release time); r.x: 1 when reached anew
  const zdec = rel > 0 ? 1 / Math.max(1, rel * d.rate) : 2
  const hold = `max(${on}, mix(max(r.z - ${f6(zdec)}, 0.0), r.z, ${stay}))`
  const fire = `${on} * (1.0 - step(0.000000001, r.z))`
  const law = seq ? `vec3(${fire} * step(0.000001, r.y), max(${S3(seq.a, seq.a.on)}, max(r.y - ${f6(1 / Math.max(1, seq.T * d.rate))}, 0.0)), ${hold})` : `vec3(${fire}, 0.0, ${hold})`
  const det = (i0: number, i1: number) => (seq ? detectSeq(seq.a, cs, seq.T, i0, i1) : detect(cs, i0, i1))
  const tr = matchEvents(det(0, cut), trainMarks, tol), te = matchEvents(det(cut, n), testMarks, tol)
  const cand: EventCandidate = { family: seq ? 'sequence' : 'pose', channels, law, r0: [0, 0, 0], conditions: cs, ...(seq ? { after: { ...seq.a, within_s: seq.T } } : {}), precision: tr.precision, recall: tr.recall, f1: tr.f1, timing_ms: (tr.timing / d.rate) * 1000, heldout: { precision: te.precision, recall: te.recall, f1: te.f1 }, release_s: rel }
  if (run) {
    const s = Array.from({ length: n }, (_, i) => [0, 1, 2, 3].map(j => (j < channels.length ? X[channels[j]!]![i]! : 0)))
    const o = run(law, [0, 0, 0], s), found = onsets(o).filter(i => i >= cut)
    const m = matchEvents(found, testMarks, tol); cand.checked = { precision: m.precision, recall: m.recall, f1: m.f1 }
  }
  return { best: cand, ranked: ranked.slice(0, 8) }
}

// ---------------------------------------------------------------- dynamics (V2-IMPL-84)
export type Dynamics = { law: string; flow: string; r0: [number, number, number]; terms: string[][]; coef: number[][]; error: number; heldout: number; rollout: number[][]; library: string[] }

/**
 * A law of change from a demonstration (SINDy, Brunton, Proctor & Kutz 2016; its integral/weak form for noisy hands,
 * as in PySINDy's weak SINDy): the person shows a motion — a hand circling, spiralling out, swinging — and the learner
 * finds the few terms that make it, dr/dt = Θ(r, s)·ξ with Θ a library (1, r, r², r·s, s) and ξ sparse (sequentially
 * thresholded least squares). Integral form: r(t + w) − r(t) = ∫ Θ dt over windows, so no derivative of a shaking hand
 * is taken. The threshold is chosen by rolling the law forward on the quarter it did not see. The result is a law over
 * its own state (r' = r + Δt·f(r, s)): the same language as everything else — a growth law for a field, a motion, a
 * signal — readable (its terms) and editable (its numbers).
 *   state: 1–3 channels (r.x, r.y, r.z), inputs: up to 4 (s1..s4), rate in steps per second.
 */
export function discoverDynamics(d: { state: number[][]; inputs?: number[][]; rate: number; degree?: 1 | 2 | 3 }): Dynamics {
  const X = d.state, U = d.inputs ?? [], m = X.length, n = X[0]!.length, dt = 1 / d.rate, cut = Math.floor(n * 0.75)
  const R = ['r.x', 'r.y', 'r.z'], Sn = ['s1', 's2', 's3', 's4']
  // the library, as columns over time and as law text
  const lib: { name: string; col: (i: number) => number }[] = [{ name: '1.0', col: () => 1 }]
  for (let j = 0; j < m; j++) lib.push({ name: R[j]!, col: i => X[j]![i]! })
  for (let q = 0; q < U.length; q++) lib.push({ name: Sn[q]!, col: i => U[q]![i]! })
  if ((d.degree ?? 2) >= 2) {
    for (let j = 0; j < m; j++) for (let k = j; k < m; k++) lib.push({ name: `${R[j]} * ${R[k]}`, col: i => X[j]![i]! * X[k]![i]! })
    for (let j = 0; j < m; j++) for (let q = 0; q < U.length; q++) lib.push({ name: `${R[j]} * ${Sn[q]}`, col: i => X[j]![i]! * U[q]![i]! })
  }
  // degree 3: the cubic terms — a stiffening or softening spring (Duffing), a self-limiting oscillation (van der Pol)
  if (d.degree === 3) for (let j = 0; j < m; j++) for (let k = j; k < m; k++) for (let l = k; l < m; l++)
    lib.push({ name: `${R[j]} * ${R[k]} * ${R[l]}`, col: i => X[j]![i]! * X[k]![i]! * X[l]![i]! })
  const L = lib.length
  // integral form over windows of w steps (trapezoid), on the training part
  const w = Math.max(2, Math.round(0.1 * d.rate)), rows: number[][] = [], rhs: number[][] = Array.from({ length: m }, () => [])
  for (let i0 = 0; i0 + w < cut; i0 += Math.max(1, Math.floor(w / 2))) {
    const row = new Array<number>(L).fill(0)
    for (let i = i0; i < i0 + w; i++) for (let c = 0; c < L; c++) row[c]! += 0.5 * (lib[c]!.col(i) + lib[c]!.col(i + 1)) * dt
    rows.push(row)
    for (let j = 0; j < m; j++) rhs[j]!.push(X[j]![i0 + w]! - X[j]![i0]!)
  }
  // scale columns so one threshold fits all terms (each column's typical size over the windows)
  const sc = Array.from({ length: L }, (_, c) => Math.sqrt(rows.reduce((a, r) => a + r[c]! ** 2, 0) / rows.length) || 1)
  const Z = rows.map(r => r.map((v, c) => v / sc[c]!))
  const stlsq = (j: number, lam: number) => {
    let active = Array.from({ length: L }, (_, c) => c), xi = new Array<number>(L).fill(0)
    for (let it = 0; it < 10; it++) {
      if (!active.length) break
      const sol = lsq(Z.map(r => active.map(c => r[c]!)), rhs[j]!, 1e-9)
      xi = new Array<number>(L).fill(0); active.forEach((c, k) => { xi[c] = sol[k]! })
      const keep = active.filter(c => Math.abs(xi[c]!) >= lam)
      if (keep.length === active.length) break
      active = keep
    }
    return xi.map((v, c) => v / sc[c]!) // back to the library's own units
  }
  const roll = (coef: number[][], i0: number, i1: number) => {
    const r = Array.from({ length: m }, (_, j) => X[j]![i0]!), out: number[][] = Array.from({ length: m }, () => [])
    for (let i = i0; i < i1; i++) {
      for (let j = 0; j < m; j++) out[j]!.push(r[j]!)
      const s = (q: number) => U[q]![i]!, rv = r.slice()
      const val = (c: number) => { const nm = lib[c]!.name; if (nm === '1.0') return 1; return evalTerm(nm, rv, s) }
      // the midpoint step (RK2), as the law runs it: an explicit Euler step turns a rotation into a spiral outward by
      // itself (radius ×(1 + ω²Δt²/2) a step: +16 %/s at ω = π, 30 Hz) and would hide or fake a growth
      const fOf = (rr: number[]) => { const vv = (c: number) => { const nm = lib[c]!.name; return nm === '1.0' ? 1 : evalTerm(nm, rr, s) }; return Array.from({ length: m }, (_, j) => { let f = 0; for (let c = 0; c < L; c++) if (coef[j]![c]) f += coef[j]![c]! * vv(c); return f }) }
      const k1 = fOf(rv), mid = rv.map((v, j) => (j < m ? v + 0.5 * dt * k1[j]! : v)), k2 = fOf(mid)
      for (let j = 0; j < m; j++) r[j] = rv[j]! + dt * k2[j]!
      void val
      if (r.some(v => !Number.isFinite(v) || Math.abs(v) > 1e6)) { for (let k = i + 1; k < i1; k++) for (let j = 0; j < m; j++) out[j]!.push(NaN); break }
    }
    return out
  }
  const scale = Math.sqrt(X.reduce((a, x) => a + x.slice(cut).reduce((b, v) => b + v * v, 0), 0) / (m * (n - cut))) || 1
  const err = (o: number[][], i0: number) => Math.sqrt(o.reduce((a, x, j) => a + x.reduce((b, v, k) => b + (Number.isFinite(v) ? (v - X[j]![i0 + k]!) ** 2 : 1e6), 0), 0) / (m * o[0]!.length)) / scale
  let best: { coef: number[][]; e: number; terms: number } | null = null
  for (const lam of [0.0005, 0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2]) {
    const coef = Array.from({ length: m }, (_, j) => stlsq(j, lam)), terms = coef.reduce((a, c) => a + c.filter(v => v !== 0).length, 0)
    // judged by rolling forward over the held-out quarter (short horizons: a hand is not a clock), with a size cost
    // short horizons (one second, every half second) and the whole held-out quarter at once: a slow drift (a growth
    // of a few % a second) only shows over the long one
    let e = 0, k = 0
    for (let i0 = cut; i0 + d.rate < n; i0 += Math.floor(d.rate / 2)) { e += err(roll(coef, i0, i0 + Math.floor(d.rate)), i0); k++ }
    e = k ? 0.5 * e / k + 0.5 * err(roll(coef, cut, n), cut) : err(roll(coef, cut, n), cut)
    const score = e * (1 + 0.02 * terms)
    if (!best || score < best.e * (1 + 0.02 * best.terms)) best = { coef, e, terms }
  }
  const coef = best!.coef
  const f6x = (x: number) => { const s = (Math.round(x * 1e5) / 1e5).toString(); return s.includes('.') || s.includes('e') ? s : s + '.0' }
  const rhsText = (j: number) => { const parts = lib.map((t, c) => (coef[j]![c] ? `${f6x(coef[j]![c]!)} * ${t.name}` : '')).filter(Boolean); return parts.length ? parts.join(' + ') : '0.0' }
  // the law: one midpoint step — f at r + Δt/2·f(r) (each r.* in f replaced by its half-step value)
  const half = R.slice(0, m).map((_, j) => `(${R[j]} + ${f6x(dt / 2)} * (${rhsText(j)}))`)
  const atMid = (t: string) => t.replace(/r\.([xyz])/g, (_, c: string) => { const j = 'xyz'.indexOf(c); return j < m ? half[j]! : `r.${c}` })
  const comp = [0, 1, 2].map(j => (j < m ? `${R[j]} + ${f6x(dt)} * (${atMid(rhsText(j))})` : '0.0'))
  const train = roll(coef, 0, cut)
  return {
    law: `vec3(${comp.join(', ')})`, flow: `vec3(${[0, 1, 2].map(j => (j < m ? rhsText(j) : '0.0')).join(', ')})`, r0: [X[0]![0]!, m > 1 ? X[1]![0]! : 0, m > 2 ? X[2]![0]! : 0],
    terms: coef.map(c => lib.filter((_, k) => c[k]).map(t => t.name)), coef: coef.map(c => c.filter(v => v !== 0)),
    error: err(train, 0), heldout: best!.e, rollout: roll(coef, 0, n), library: lib.map(t => t.name),
  }
}
function evalTerm(name: string, r: number[], s: (q: number) => number): number {
  return name.split(' * ').reduce((a, f) => a * (f.startsWith('r.') ? r['xyz'.indexOf(f[2]!)]! : f.startsWith('s') ? s(Number(f.slice(1)) - 1) : Number(f)), 1)
}
