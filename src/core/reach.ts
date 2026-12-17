/**
 * Reaching a drawn goal (V2-IMPL-121): the person draws how an output should go over time — its value, its level,
 * its pitch or its brightness — and Table looks for values of the work (and, if asked, curves of them over time)
 * that make the output go that way, through whatever the graph does in between. The result is a candidate: heard,
 * seen and measured before anyone applies it; protected values are never touched.
 *
 * What is absorbed, and from where:
 * - the search: CMA-ES (Hansen & Ostermeier 2001; the update equations as in Hansen, "The CMA Evolution Strategy:
 *   A Tutorial", arXiv:1604.00772, and his BSD-licensed `purecma`), written here for small dimensions (≤ 24) with a
 *   Jacobi eigen-decomposition. It needs no gradient, so it works on any node, including non-differentiable ones
 *   (contacts, Faust code, Python modules); where a path is differentiable, the AI side's JAX route can do better.
 * - the idea of matching a sound by search over a synthesizer's parameters: "sound matching" (e.g. Yee-King et al.
 *   2018; Synplant's Genopatch). Here it is general: any output of any graph, any medium that yields a signal, and
 *   a goal that is a curve in time, not one reference sound.
 *
 * Pure: no I/O, no rendering. The session gives an evaluator; this file proposes points and keeps the best.
 */
import { powerDb } from './features.ts'


/** A deterministic random source (mulberry32), so a reach with the same seed proposes the same points. */
export function rng(seed: number) {
  let a = seed >>> 0
  const u = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  return { u, normal: () => { let x = 0; while (x === 0) x = u(); return Math.sqrt(-2 * Math.log(x)) * Math.cos(2 * Math.PI * u()) } }
}

/** Eigen-decomposition of a symmetric matrix (cyclic Jacobi): C = B diag(d) Bᵀ. Small n only. */
export function eigSym(C: number[][]): { d: number[]; B: number[][] } {
  const n = C.length, A = C.map(r => [...r]), B: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)))
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += A[p]![q]! ** 2
    if (off < 1e-22) break
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      const apq = A[p]![q]!
      if (Math.abs(apq) < 1e-300) continue
      const th = (A[q]![q]! - A[p]![p]!) / (2 * apq), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c
      for (let k = 0; k < n; k++) { const akp = A[k]![p]!, akq = A[k]![q]!; A[k]![p] = c * akp - s * akq; A[k]![q] = s * akp + c * akq }
      for (let k = 0; k < n; k++) { const apk = A[p]![k]!, aqk = A[q]![k]!; A[p]![k] = c * apk - s * aqk; A[q]![k] = s * apk + c * aqk }
      for (let k = 0; k < n; k++) { const bkp = B[k]![p]!, bkq = B[k]![q]!; B[k]![p] = c * bkp - s * bkq; B[k]![q] = s * bkp + c * bkq }
    }
  }
  return { d: A.map((r, i) => Math.max(1e-20, r[i]!)), B }
}

export interface ReachStep { evals: number; best: number; sigma: number }

/**
 * Minimise f over the unit box [0, 1]^n from x0 with CMA-ES. Points outside the box are evaluated at their
 * projection with a penalty for the distance (so the search learns to stay inside). Stops at `budget` evaluations,
 * when f ≤ `target`, or when the step size collapses. `onStep` hears every generation (for progress and stopping).
 */
export async function cmaes(f: (x: number[]) => Promise<number>, x0: number[], opts: { sigma?: number; budget?: number; seed?: number; target?: number; onStep?: (s: ReachStep) => boolean | void; fBatch?: (xs: number[][]) => Promise<number[]>; lambda?: number } = {}): Promise<{ x: number[]; f: number; evals: number; history: ReachStep[] }> {
  const n = x0.length, R = rng(opts.seed ?? 1), budget = opts.budget ?? 120
  const lambda = Math.max(4, Math.round(opts.lambda ?? 4 + Math.floor(3 * Math.log(n)))), mu = Math.floor(lambda / 2)
  const wRaw = Array.from({ length: mu }, (_, i) => Math.log(mu + 0.5) - Math.log(i + 1)), wSum = wRaw.reduce((a, b) => a + b, 0)
  const w = wRaw.map(x => x / wSum), mueff = 1 / w.reduce((a, b) => a + b * b, 0)
  const cc = (4 + mueff / n) / (n + 4 + 2 * mueff / n), cs = (mueff + 2) / (n + mueff + 5)
  const c1 = 2 / ((n + 1.3) ** 2 + mueff), cmu = Math.min(1 - c1, 2 * (mueff - 2 + 1 / mueff) / ((n + 2) ** 2 + mueff))
  const damps = 1 + 2 * Math.max(0, Math.sqrt((mueff - 1) / (n + 1)) - 1) + cs, chiN = Math.sqrt(n) * (1 - 1 / (4 * n) + 1 / (21 * n * n))
  let m = x0.map(v => Math.min(1, Math.max(0, v))), sigma = opts.sigma ?? 0.3
  let C: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)))
  let pc = new Array(n).fill(0), ps = new Array(n).fill(0)
  let { d, B } = eigSym(C)
  const clip = (x: number[]) => x.map(v => Math.min(1, Math.max(0, v)))
  let best = { x: m, f: (await f(m)) }, evals = 1
  const history: ReachStep[] = [{ evals, best: best.f, sigma }]
  let gen = 0
  while (evals + lambda <= budget && best.f > (opts.target ?? -Infinity)) {
    gen++
    const pop: { z: number[]; x: number[]; y: number[]; fx: number }[] = []
    // the generation is drawn first, then measured (one by one, or all at once on parallel workers: the same
    // numbers either way, so the result does not depend on how it was measured)
    const drawn: { z: number[]; x: number[] }[] = []
    for (let k = 0; k < lambda; k++) {
      const z = Array.from({ length: n }, () => R.normal())
      const dz = d.map((di, i) => Math.sqrt(di) * z[i]!)
      const yv = B.map(row => row.reduce((a, b, j) => a + b * dz[j]!, 0))
      drawn.push({ z, x: m.map((mi, i) => mi + sigma * yv[i]!) })
    }
    const inBox = drawn.map(({ x }) => clip(x))
    const raw = opts.fBatch ? await opts.fBatch(inBox) : await (async () => { const out: number[] = []; for (const y of inBox) out.push(await f(y)); return out })()
    for (let k = 0; k < lambda; k++) {
      const { z, x } = drawn[k]!, y = inBox[k]!, pen = x.reduce((a, v, i) => a + (v - y[i]!) ** 2, 0), fx = raw[k]! + 10 * pen
      evals++
      pop.push({ z, x, y, fx })
      if (fx < best.f) best = { x: y, f: fx }
    }
    pop.sort((a, b) => a.fx - b.fx)
    const old = m
    m = Array.from({ length: n }, (_, i) => pop.slice(0, mu).reduce((a, p, k) => a + w[k]! * p.x[i]!, 0))
    const yw = m.map((v, i) => (v - old[i]!) / sigma)
    // C^(-1/2) yw = B diag(1/sqrt d) Bᵀ yw
    const bt = B[0]!.map((_, j) => B.reduce((a, row, i) => a + row[j]! * yw[i]!, 0)).map((v, j) => v / Math.sqrt(d[j]!))
    const invSqrt = B.map(row => row.reduce((a, b, j) => a + b * bt[j]!, 0))
    ps = ps.map((v, i) => (1 - cs) * v + Math.sqrt(cs * (2 - cs) * mueff) * invSqrt[i]!)
    const psn = Math.sqrt(ps.reduce((a, b) => a + b * b, 0))
    const hsig = psn / Math.sqrt(1 - (1 - cs) ** (2 * gen)) / chiN < 1.4 + 2 / (n + 1) ? 1 : 0
    pc = pc.map((v, i) => (1 - cc) * v + hsig * Math.sqrt(cc * (2 - cc) * mueff) * yw[i]!)
    const ys = pop.slice(0, mu).map(p => p.x.map((v, i) => (v - old[i]!) / sigma))
    C = C.map((row, i) => row.map((cij, j) => (1 - c1 - cmu) * cij + c1 * (pc[i]! * pc[j]! + (1 - hsig) * cc * (2 - cc) * cij) + cmu * ys.reduce((a, y, k) => a + w[k]! * y[i]! * y[j]!, 0)))
    sigma *= Math.exp((cs / damps) * (psn / chiN - 1))
    sigma = Math.min(sigma, 1)
    ;({ d, B } = eigSym(C))
    const step = { evals, best: best.f, sigma }
    history.push(step)
    if (opts.onStep?.(step) === false) break
    if (sigma * Math.sqrt(Math.max(...d)) < 1e-4) break
  }
  return { x: best.x, f: best.f, evals, history }
}

export type GoalFeature = 'value' | 'level' | 'pitch' | 'brightness'

/** What an output does at time t, for a feature: the mean value, the level (dBFS RMS), the pitch (semitones above
 *  A0, from zero-crossing-free autocorrelation) or the brightness (spectral centroid, semitones above A0). */
export function featureAt(v: Float64Array, rate: number, t: number, feature: GoalFeature, pitchOf: (v: Float64Array, rate: number, a: number, n: number) => number | null, centroidOf: (v: Float64Array, rate: number, a: number, n: number) => number | null): number | null {
  const win = feature === 'value' ? Math.max(1, Math.round(rate * 0.01)) : Math.max(64, Math.round(rate * 0.05))
  const a = Math.max(0, Math.min(v.length - win, Math.round(t * rate) - (win >> 1)))
  if (a < 0 || v.length < win) return null
  if (feature === 'value') { let s = 0; for (let i = 0; i < win; i++) s += v[a + i]!; return s / win }
  if (feature === 'level') { let s = 0; for (let i = 0; i < win; i++) s += v[a + i]! ** 2; return 10 * Math.log10(s / win + 1e-12) }
  const hz = feature === 'pitch' ? pitchOf(v, rate, a, win) : centroidOf(v, rate, a, win)
  return hz && hz > 0 ? 12 * Math.log2(hz / 27.5) : null
}

/** How far a measured curve is from the goal, in the feature's own unit (RMS over the goal's points): a level of
 *  3 dB off everywhere scores 3, a pitch a semitone off scores 1. Points the output does not define count as `miss`. */
export function goalDistance(goal: [number, number][], measured: (number | null)[], miss: number): number {
  let s = 0
  for (let i = 0; i < goal.length; i++) { const m = measured[i]; s += m === null || m === undefined || !Number.isFinite(m) ? miss * miss : (m - goal[i]![1]) ** 2 }
  return Math.sqrt(s / Math.max(1, goal.length))
}

/** The unit for a feature's distance, and the penalty for a point the output does not define. */
export const FEATURE_UNIT: Record<GoalFeature, { unit: string; miss: number }> = {
  value: { unit: '', miss: 1 }, level: { unit: 'dB', miss: 30 }, pitch: { unit: 'semitones', miss: 24 }, brightness: { unit: 'semitones', miss: 24 },
}

/** A value's place in [0, 1] and back: logarithmic for a positive range wider than 100×, linear otherwise. */
export function scaleOf(min: number, max: number, at?: number) {
  const log = min > 0 && max / min > 100
  // a value small within a wide range from 0 (a damping of 0.5 in [0, 100]): searched on an offset log scale,
  // v = min + c(e^{uL} − 1), so steps near where it is are as fine as steps far from it are coarse; it sits near u ≈ 0.24
  if (!log && at !== undefined && min >= 0 && at > min && (max - min) / (at - min) > 50) {
    const c = Math.max(at - min, (max - min) / 1e4) / 4, L = Math.log((max - min) / c + 1)
    return { to01: (v: number) => Math.log(Math.max(0, v - min) / c + 1) / L, from01: (u: number) => Math.min(max, min + c * (Math.exp(u * L) - 1)) }
  }
  return log
    ? { to01: (v: number) => (Math.log(v) - Math.log(min)) / (Math.log(max) - Math.log(min)), from01: (u: number) => Math.exp(Math.log(min) + u * (Math.log(max) - Math.log(min))) }
    : { to01: (v: number) => (v - min) / (max - min || 1), from01: (u: number) => min + u * (max - min) }
}

/**
 * The decimal constants written in a law, a motion, a shape or DSP code (`vec3(s1 * 2.0, 0.0, -9.8)` → 2.0 and 9.8;
 * zeros and integers are left: they are structure, an index or a type), so a search can tune the constants of an
 * invented law as it tunes values (V2-IMPL-126). Text in quotes is skipped. A sign before a literal stays in the text.
 */
export function literalsOf(text: string): { start: number; end: number; value: number }[] {
  const out: { start: number; end: number; value: number }[] = []
  const re = /"(?:[^"\\]|\\.)*"|(?<![\w.])(\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?(?![\w.])/g
  for (let m; (m = re.exec(text));) {
    if (m[0].startsWith('"')) continue
    const value = Number(m[0])
    if (Number.isFinite(value) && value !== 0) out.push({ start: m.index, end: m.index + m[0].length, value })
  }
  return out
}
/** `text` with its k-th literal (as [`literalsOf`] counts them) replaced by `values[k]` (a decimal point kept). */
export function withLiterals(text: string, values: Map<number, number>): string {
  const lits = literalsOf(text)
  let out = '', at = 0
  lits.forEach((l, k) => {
    if (!values.has(k)) return
    let v = Number(values.get(k)!.toPrecision(7)).toString()
    if (!/[.eE]/.test(v)) v += '.0'
    out += text.slice(at, l.start) + v; at = l.end
  })
  return out + text.slice(at)
}
/** The string parameters that hold a law, a motion, a shape or a field: their constants are searched when not told
 * which values. DSP code (Faust `code`) is left out of that (each try recompiles it: 3× slower, V2-IMPL-142) but
 * its constants are searched when named (`params: [{node, param: 'code', literal: k}]`). */
export const EXPRESSION_PARAMS = new Set(['motion', 'solid', 'law', 'shape', 'field', 'field_start', 'world_field', 'ring_field', 'start', 'colour', 'emission', 'light', 'bump', 'surface'])

/**
 * Natural-neighbour (Sibson) coordinates of `q` among `sites` in the unit square, by the discrete method: on a
 * res × res raster, each cell nearer to q than to its own nearest site gives one unit to that site (the area q's
 * Voronoi cell would steal from it). Weights sum to 1; on a site, that site has all of it; outside the sites' reach
 * the nearest site has all. As The Metasurface (Bencina, NIME 2005) places parameter snapshots on a plane and
 * interpolates them this way (V2-IMPL-130).
 */
export function naturalNeighbour(sites: [number, number][], q: [number, number], res = 64): number[] {
  const w = new Array(sites.length).fill(0)
  if (!sites.length) return w
  for (let i = 0; i < sites.length; i++) if (Math.hypot(sites[i]![0] - q[0], sites[i]![1] - q[1]) < 1e-9) { w[i] = 1; return w }
  let total = 0
  for (let y = 0; y < res; y++) for (let x = 0; x < res; x++) {
    const px = (x + 0.5) / res, py = (y + 0.5) / res
    let best = 0, bd = Infinity
    for (let i = 0; i < sites.length; i++) { const d = (sites[i]![0] - px) ** 2 + (sites[i]![1] - py) ** 2; if (d < bd) { bd = d; best = i } }
    if ((q[0] - px) ** 2 + (q[1] - py) ** 2 < bd) { w[best]++; total++ }
  }
  if (!total) { let best = 0, bd = Infinity; sites.forEach((s, i) => { const d = Math.hypot(s[0] - q[0], s[1] - q[1]); if (d < bd) { bd = d; best = i } }); w[best] = 1; return w }
  return w.map(v => v / total)
}

/** Spectral centroid (Hz) of samples [a, a + n), Hann-windowed, over the bins above -90 dB. */
export function centroidHz(v: Float64Array, rate: number, a: number, n: number): number | null {
  let N = 1; while (N < n && N < 8192) N <<= 1
  const db = powerDb(v, a, N)
  let num = 0, den = 0
  for (let k = 1; k < db.length; k++) { if (db[k]! < -90) continue; const p = 10 ** (db[k]! / 10); num += p * (k * rate / N); den += p }
  return den > 0 ? num / den : null
}
