/**
 * A RENAT AI law in Table (V2-IMPL-85). RENAT AI's law inventor answers a description of a behaviour with a
 * control-rate dynamical law as a JSON expression tree (its own interface; how it was trained stays with the AI team):
 *   {"n": 2|3, "f": [expr, …], "out": expr, "scale": 1|3|10|30}   s_i ← s_i + 0.01·scale·f_i(s, u);  y = out(s, u)
 *   expr: ["var", k] | ["u"] | ["c", x] | [op1, e] | [op2, e, e]; op1 sin tanh neg sq abs frac sign; op2 add sub mul max min
 * Here it becomes a `law` node of the shared language, run by the same kernel as every other law: the state in r.y, r.z,
 * the output in r.x (from the state before the step: one control step later than RENAT's own), u = s1. Two states fit one node; three do not (r has three
 * channels and the output needs one): `toTableLaw` says so rather than dropping one.
 */
export type RenatExpr = [string, ...unknown[]]
export type RenatLaw = { n: number; f: RenatExpr[]; out: RenatExpr; scale: number }

const num = (x: number) => { const s = (Math.round(x * 1e6) / 1e6).toString(); return s.includes('.') || s.includes('e') ? s : s + '.0' }

/** an expression with the state named by `state(k)` and the input by `u` */
export function exprText(e: RenatExpr, state: (k: number) => string, u = 's1'): string {
  const [op, a, b] = e as [string, unknown, unknown]
  const E = (x: unknown) => exprText(x as RenatExpr, state, u)
  switch (op) {
    case 'var': { const k = Number(a); if (!Number.isInteger(k) || k < 0) throw new Error(`bad var ${a}`); return state(k) }
    case 'u': return u
    case 'c': { const x = Number(a); if (!Number.isFinite(x)) throw new Error(`bad constant ${a}`); return x < 0 ? `(${num(x)})` : num(x) }
    case 'sin': return `sin(${E(a)})`
    // tanh(x) = 1 − 2/(e^{2x} + 1), its argument clamped so e^{2x} stays finite (the same values to float precision)
    case 'tanh': return `(1.0 - 2.0 / (exp(2.0 * clamp(${E(a)}, -20.0, 20.0)) + 1.0))`
    case 'neg': return `(-(${E(a)}))`
    case 'sq': { const x = E(a); return `(${x} * ${x})` }
    case 'abs': return `abs(${E(a)})`
    case 'frac': return `fract(${E(a)})`
    case 'sign': return `sign(${E(a)})`
    case 'add': return `(${E(a)} + ${E(b)})`
    case 'sub': return `(${E(a)} - ${E(b)})`
    case 'mul': return `(${E(a)} * ${E(b)})`
    case 'max': return `max(${E(a)}, ${E(b)})`
    case 'min': return `min(${E(a)}, ${E(b)})`
    default: throw new Error(`unknown operation ${op}`)
  }
}

/** RENAT's law as a Table `law` (one node: n ≤ 2), or why not */
export function toTableLaw(l: RenatLaw): { ok: true; law: string; states: number } | { ok: false; message: string } {
  if (!l || !Array.isArray(l.f) || l.f.length !== l.n) return { ok: false, message: 'malformed: f must have n expressions' }
  if (l.n < 1 || l.n > 2) return { ok: false, message: `${l.n} states: one law node holds two states and the output (r has three channels); a three-state law needs a second node (not done)` }
  const step = 0.01 * (Number(l.scale) || 1)
  try {
    const cur = (k: number) => { if (k >= l.n) throw new Error(`var ${k} beyond ${l.n} states`); return k === 0 ? 'r.y' : 'r.z' }
    const next = l.f.map((f, i) => `${cur(i)} + ${num(step)} * ${exprText(f, cur)}`)
    // the output from the state as it stands before this step (the language nests 64 deep: the output written over the
    // updated states nested past it) — so Table's output is RENAT's one control step later (10 ms at 100 Hz)
    const outText = exprText(l.out, cur)
    return { ok: true, states: l.n, law: `vec3(${outText}, ${next[0]}, ${l.n > 1 ? next[1] : '0.0'})` }
  } catch (e) { return { ok: false, message: (e as Error).message } }
}

/** the same law stepped in TypeScript (for checks: Table's law node must give these values) */
export function stepRenat(l: RenatLaw, u: number[]): number[] {
  const s = new Array<number>(l.n).fill(0), out: number[] = [], step = 0.01 * (Number(l.scale) || 1)
  const ev = (e: RenatExpr, st: number[], ui: number): number => {
    const [op, a, b] = e as [string, unknown, unknown], E = (x: unknown) => ev(x as RenatExpr, st, ui)
    switch (op) {
      case 'var': return st[Number(a)]!; case 'u': return ui; case 'c': return Number(a)
      case 'sin': return Math.sin(E(a)); case 'tanh': return Math.tanh(E(a)); case 'neg': return -E(a); case 'sq': { const x = E(a); return x * x }
      case 'abs': return Math.abs(E(a)); case 'frac': { const x = E(a); return x - Math.floor(x) }; case 'sign': return Math.sign(E(a))
      case 'add': return E(a) + E(b); case 'sub': return E(a) - E(b); case 'mul': return E(a) * E(b); case 'max': return Math.max(E(a), E(b)); case 'min': return Math.min(E(a), E(b))
      default: throw new Error(op)
    }
  }
  for (const ui of u) { const nx = l.f.map(f => 0 + ev(f, s, ui)); for (let i = 0; i < l.n; i++) s[i] = s[i]! + step * nx[i]!; out.push(ev(l.out, s, ui)) }
  return out
}
