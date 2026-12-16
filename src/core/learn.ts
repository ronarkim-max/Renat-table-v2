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
