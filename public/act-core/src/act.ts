/**
 * Act — a short, line-based text for editing a work, lowered to the ordinary typed commands (Op[]) and
 * committed as one revision through the same store rules (protection, pending, undo). It is not a second
 * document: the World Graph stays the one source, and `renderAct` writes any part of it back as Act text, so
 * a person and RENAT AI read and edit the same structure in the same few lines.
 *
 * Ideas taken from existing work instead of invented here: Sculta's `name = expr` statements, keyword
 * selectors instead of guessed indices, strict transactional evaluation (any error: nothing applies) and a
 * delta-first result (what changed, collapsed); the "typed return shape" finding of code-mode tool studies
 * (the reply keeps its types); scoped subgraphs instead of the whole work (HDSL-style local retrieval).
 *
 *   osc = oscillator(freq=220, amp=0.5)      add a node (module by its short name; `@audio` / `@control`;
 *                                            the node's own seed=3, label="Bass" may follow the values)
 *   osc.freq = 330                           set a value (number, "text", true/false, or an enum word)
 *   osc.out -> spk.left, spk.right           connect (ports may be left out when only one fits)
 *   osc.out -> fold.in delay=1               a delayed (feedback) connection
 *   del osc.out -> spk.left   del osc        remove a connection, a node (with its connections)
 *   lp.freq @ 4..8 = 900   lp.freq @ 8..12 ramp 900..200 exp   lp.gain @ 0..2 *= 0.5   lp.freq @ none
 *                                            time ranges (a person's: an agent's line waits as a candidate)
 *   protect osc.freq osc.amp   unprotect osc.freq
 *   title "Night tide"   clock rate=200 duration=8 audio=48000
 *
 * New nodes are made first, then the other lines run in the order written. A node is named by its id, by "its label" in quotes, or by [module] when exactly one node runs that
 * module; more than one match is an error that lists them (never a guess). `#` starts a comment; `;` also
 * ends a statement.
 */
import { autoLayout } from './layout.ts'
import { FAUST, FAUST_ERRORS, faustKey } from './kernels.ts'
import { applyOps } from './document.ts'
import { diffOps } from './diff.ts'
import { effectiveManifest, paramSpec, portCompatibility, POLYMORPHIC, resolveParams } from './contract.ts'
import type { Registry, ModuleEntry } from './registry.ts'
import type { EdgeDoc, Manifest, NodeDoc, Op, ParamValue, RegionOverride, WorkContent } from './types.ts'

export interface ActError { line: number; message: string }
export type ActResult = { ok: true; ops: Op[]; names: Record<string, string> } | { ok: false; errors: ActError[]; faust?: string[] }

/**
 * A Faust node's controls by name: `x -> bar.density` is `x -> bar.k<n>`, n its place in address order (the
 * kernel's order) among the four wired ones. Needs the program compiled (lowerActReady compiles and retries).
 * Returns the port id, null when the program is not compiled yet, or an error.
 */
export function faustControlPort(code: string, name: string): string | null | { error: string } {
  const key = faustKey(code), f = FAUST.get(key)
  if (!f) return FAUST_ERRORS.has(key) ? { error: `its Faust program does not compile: ${FAUST_ERRORS.get(key)!.split('\n')[0]}` } : null
  const names = f.meta.controls.map(c => c.address.split('/').pop()!)
  const i = names.indexOf(name)
  if (i < 0) return { error: `its Faust program has no control ${name} (it has ${names.join(', ') || 'none'})` }
  if (names.indexOf(name, i + 1) >= 0) return { error: `its Faust program has two controls named ${name}; write k1..k4 (address order: ${f.meta.controls.map(c => c.address).join(', ')})` }
  if (i >= 4) return { error: `${name} is control ${i + 1} in address order; only the first four (${names.slice(0, 4).join(', ')}) can be wired` }
  return `k${i + 1}`
}
/** a Faust program's control names on its k ports, when it is compiled (for editors: `k1` shows as `density`) */
export function faustPortNames(code: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of ['k1', 'k2', 'k3', 'k4']) { const n = faustControlName(code, k); if (n) out[k] = n }
  return out
}
/** a Faust node's k<n> port by its control's name, when the program is compiled */
function faustControlName(code: string, port: string): string | null {
  const m = /^k([1-4])$/.exec(port), f = m && FAUST.get(faustKey(code))
  if (!f) return null
  const names = f.meta.controls.map(c => c.address.split('/').pop()!), n = names[Number(m![1]) - 1]
  return n && isWord(n) && names.indexOf(n) === names.lastIndexOf(n) && !['in1', 'in2', 'out1', 'out2', 'code', 'k1', 'k2', 'k3', 'k4'].includes(n) ? n : null
}
/** lowerAct, compiling first the Faust programs whose controls it names (then once more) */
export async function lowerActReady(lower: () => ActResult): Promise<ActResult> {
  const r = lower()
  if (r.ok || !r.faust?.length) return r
  const { ensureFaust } = await import('./kernels.ts')
  await Promise.all(r.faust.map(code => ensureFaust(code)))
  return lower()
}

// ---------------------------------------------------------------- tokens

type Tok = { k: 'id' | 'num' | 'str' | 'sym'; v: string }
function lex(s: string): Tok[] | string {
  if (s.startsWith('\u0000')) return s.slice(1)
  const out: Tok[] = []
  let i = 0
  while (i < s.length) {
    const c = s[i]!
    if (c === ' ' || c === '\t') { i++; continue }
    if (c === '"') {
      let j = i + 1, v = ''
      // JSON-style escapes: \n \t \" \\ (a program text keeps its lines inside one statement)
      while (j < s.length && s[j] !== '"') { if (s[j] === '\\' && j + 1 < s.length) { const e = s[j + 1]!; v += e === 'n' ? '\n' : e === 't' ? '\t' : e; j += 2 } else v += s[j++] }
      if (j >= s.length) return 'a text in quotes is not closed'
      out.push({ k: 'str', v }); i = j + 1; continue
    }
    if (s.startsWith('..', i)) { out.push({ k: 'sym', v: '..' }); i += 2; continue }
    // a number; "4..8" is 4, .., 8 (a point followed by a point is not a decimal point)
    const num = /^-?(\d+(?:\.(?!\.)\d*)?|\.\d+)([eE][-+]?\d+)?/.exec(s.slice(i))
    // a minus starts a number after a symbol (not after ] or ), and after the word ramp (Act has no subtraction:
    // `ramp -60..-120` is two numbers; it was refused, 2026-12-12, when a sun's azimuth swung below zero)
    const prev = out[out.length - 1]
    if (num && (c !== '-' || !prev || prev.k === 'sym' && prev.v !== ']' && prev.v !== ')' || prev.k === 'id' && prev.v === 'ramp')) { out.push({ k: 'num', v: num[0] }); i += num[0].length; continue }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i))
    if (id) { out.push({ k: 'id', v: id[0] }); i += id[0].length; continue }
    if (s.startsWith('->', i)) { out.push({ k: 'sym', v: '->' }); i += 2; continue }
    if (s.startsWith('+=', i) || s.startsWith('*=', i)) { out.push({ k: 'sym', v: s.slice(i, i + 2) }); i += 2; continue }
    if ('=(),.[]@'.includes(c)) { out.push({ k: 'sym', v: c }); i++; continue }
    return `unexpected '${c}'`
  }
  return out
}

/** Statements: one per line (or `;`), `#` comments; each keeps its line number. */
function statements(text: string): { line: number; toks: Tok[] | string }[] {
  const out: { line: number; toks: Tok[] | string }[] = []
  for (const { line, text: raw } of expand(text)) {
    // a # inside quotes is text
    // quotes: a backslash takes the next character as text (\" does not end the text)
    let s = '', q = false
    for (let i = 0; i < raw.length; i++) { const ch = raw[i]!; if (q && ch === '\\') { s += ch + (raw[i + 1] ?? ''); i++; continue } if (ch === '"') q = !q; if (ch === '#' && !q) break; s += ch }
    let part = '', inQ = false
    const t = s + ';'
    for (let i = 0; i < t.length; i++) {
      const ch = t[i]!
      if (inQ && ch === '\\') { part += ch + (t[i + 1] ?? ''); i++; continue }
      if (ch === '"') inQ = !inQ
      if (ch === ';' && !inQ) { if (part.trim()) out.push({ line, toks: lex(part.trim()) }); part = '' } else part += ch
    }
  }
  return out
}

/** At most this many statements come out of loops (a typo like 1..100000 is an error, not a hang). */
export const ACT_MAX_EXPANDED = 4096

/**
 * Loops — a little procedural compression (Sculta's comprehensions): `for i in 1..4: v{i} = oscillator(freq={110 * i})`
 * repeats the rest of the line for i = 1, 2, 3, 4; `for i, f in [220, 261.63]:` runs over a list (i from 1); `{…}` is arithmetic on the loop names (+ − × / % and
 * parentheses; a whole number is written without a point). A `for` line with nothing after the colon repeats
 * the lines below that are indented deeper. Loops nest. Errors keep the line number of the source line.
 */
function expand(text: string): { line: number; text: string }[] {
  const src = text.split('\n').map((t, i) => ({ line: i + 1, text: t }))
  const out: { line: number; text: string }[] = []
  const indent = (t: string) => t.length - t.trimStart().length
  const run = (lines: typeof src, env: Record<string, number>) => {
    for (let i = 0; i < lines.length; i++) {
      const { line, text: t } = lines[i]!
      // for f in [220, 261.63, 329.63]:   or   for i, f in [...]: (i counts from 1)
      const ml = /^\s*for\s+(?:([A-Za-z_]\w*)\s*,\s*)?([A-Za-z_]\w*)\s+in\s+\[([^\]]*)\]\s*:(.*)$/.exec(t)
      if (ml) {
        const items = ml[3]!.split(',').map(x => x.trim()).filter(Boolean).map(x => arith(x, env, line))
        let body: typeof src
        if (ml[4]!.trim()) body = [{ line, text: ml[4]! }]
        else { const d = indent(t); let j = i + 1; while (j < lines.length && (lines[j]!.text.trim() === '' || indent(lines[j]!.text) > d)) j++; body = lines.slice(i + 1, j); i = j - 1 }
        items.forEach((v, k) => run(body, { ...env, ...(ml[1] ? { [ml[1]]: k + 1 } : {}), [ml[2]!]: v }))
        continue
      }
      const m = /^\s*for\s+([A-Za-z_]\w*)\s+in\s+(.+?)\.\.(.+?)\s*:(.*)$/.exec(t)
      if (!m) { out.push({ line, text: subst(t, env, line) }); if (out.length > ACT_MAX_EXPANDED) throw new Error(`line ${line}: more than ${ACT_MAX_EXPANDED} statements from loops`); continue }
      const a = arith(m[2]!, env, line), b = arith(m[3]!, env, line)
      if (!Number.isInteger(a) || !Number.isInteger(b)) throw new Error(`line ${line}: a loop runs over whole numbers`)
      let body: typeof src
      if (m[4]!.trim()) body = [{ line, text: m[4]! }]
      else { const d = indent(t); let j = i + 1; while (j < lines.length && (lines[j]!.text.trim() === '' || indent(lines[j]!.text) > d)) j++; body = lines.slice(i + 1, j); i = j - 1 }
      for (let v = a; a <= b ? v <= b : v >= b; v += a <= b ? 1 : -1) run(body, { ...env, [m[1]!]: v })
    }
  }
  try { run(src, {}) } catch (e) { const m = /^line (\d+): (.*)$/.exec((e as Error).message); return [{ line: m ? Number(m[1]) : 0, text: `\u0000${m ? m[2] : (e as Error).message}` }] }
  return out
}
function subst(t: string, env: Record<string, number>, line: number): string {
  if (!t.includes('{')) return t
  let out = '', q = false
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!
    if (q && c === '\\') { out += c + (t[i + 1] ?? ''); i++; continue }
    if (c === '"') q = !q
    if (c === '#' && !q) { out += t.slice(i); break }
    if (c === '{' && !q) { const j = t.indexOf('}', i); if (j < 0) throw new Error(`line ${line}: '{' is not closed`); const v = arith(t.slice(i + 1, j), env, line); out += Number.isInteger(v) ? String(v) : String(+v.toPrecision(9)); i = j; continue }
    out += c
  }
  return out
}
/** + − × / % and parentheses over numbers and the loop names. */
function arith(s: string, env: Record<string, number>, line: number): number {
  let i = 0
  const ws = () => { while (s[i] === ' ') i++ }
  const fail = (m: string): never => { throw new Error(`line ${line}: ${m} in {${s}}`) }
  const prim = (): number => {
    ws()
    if (s[i] === '(') { i++; const v = sum(); ws(); if (s[i++] !== ')') fail("missing ')'"); return v }
    if (s[i] === '-') { i++; return -prim() }
    const n = /^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(s.slice(i)); if (n) { i += n[0].length; return Number(n[0]) }
    const id = /^[A-Za-z_]\w*/.exec(s.slice(i)); if (id) { i += id[0].length; if (!(id[0] in env)) fail(`no loop name ${id[0]}`); return env[id[0]]! }
    return fail('expected a number')
  }
  const prod = (): number => { let v = prim(); for (;;) { ws(); const c = s[i]; if (c === '*' || c === '/' || c === '%') { i++; const w = prim(); v = c === '*' ? v * w : c === '/' ? v / w : v % w } else return v } }
  const sum = (): number => { let v = prod(); for (;;) { ws(); const c = s[i]; if (c === '+' || c === '-') { i++; const w = prod(); v = c === '+' ? v + w : v - w } else return v } }
  const v = sum(); ws()
  if (i !== s.length) fail(`unexpected '${s[i]}'`)
  if (!Number.isFinite(v)) fail('not a finite number')
  return v
}

// ---------------------------------------------------------------- names

/** The short name a module is written by: the last part of its id (`renat.prim.oscillator` → `oscillator`). */
export function shortName(id: string): string { return id.split('.').at(-1) ?? id }

function findModule(c: WorkContent, reg: Registry, name: string): ModuleEntry | string {
  const ids = new Set<string>()
  for (const e of reg.list()) if (e.manifest.module.id === name || shortName(e.manifest.module.id) === name) ids.add(e.manifest.module.id)
  if (!ids.size) return `no module ${name}`
  if (ids.size > 1) return `${name} is more than one module: ${[...ids].sort().join(', ')} (write the full id)`
  const id = [...ids][0]!
  // the current native version (an older one is named with version="…"), else the one this work pins, else
  // the newest stored one
  const native = reg.list().find(e => e.kind === 'native' && !e.archived && e.manifest.module.id === id)
  if (native) return native
  const pinned = Object.values(c.modules).filter(p => p.id === id)
  if (pinned.length === 1) return reg.get(pinned[0]!.hash) ?? `module ${id} is pinned but not available`
  const stored = reg.list().filter(e => e.manifest.module.id === id).sort((a, b) => cmpVersion(b.manifest.module.version, a.manifest.module.version))
  return stored[0] ?? `no module ${name}`
}
function cmpVersion(a: string, b: string): number { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0); return 0 }

// ---------------------------------------------------------------- domains

/**
 * Which new domain-polymorphic nodes (added without @audio/@control) run at audio rate: those joined to an
 * audio port, directly or through other such nodes. Decided over the whole text before any command, so the
 * order of the lines does not matter.
 */
function inferAudio(stmts: { toks: Tok[] | string }[], c: WorkContent, reg: Registry): Set<string> {
  const free = new Set<string>() // polymorphic, added here, no domain written
  const fixed = new Map<string, Manifest>() // the rest: their ports' domains are what they are
  for (const [id, n] of Object.entries(c.nodes)) { const e = reg.get(n.module); if (e) fixed.set(id, effectiveManifest(e.manifest, n)) }
  const links: [string, string | undefined, string, string | undefined][] = []
  for (const st of stmts) {
    const t = st.toks
    if (typeof t === 'string' || !t.length) continue
    if (t[0]!.k === 'id' && t[1]?.v === '=' && t[2]?.k === 'id' && t[3]?.v === '(') {
      const e = findModule(c, reg, t[2].v)
      if (typeof e === 'string') continue
      const at = t.findIndex(x => x.v === '@'), d = at > 0 ? t[at + 1]?.v : undefined
      if (e.manifest.capabilities.includes(POLYMORPHIC) && !d) free.add(t[0]!.v)
      else fixed.set(t[0]!.v, effectiveManifest(e.manifest, { ...(d === 'audio' || d === 'control' ? { domain: d } : {}) }))
      continue
    }
    const arrow = t.findIndex(x => x.v === '->')
    if (arrow > 0 && t[0]!.v !== 'del') {
      const end = (a: number, b: number): [string, string | undefined] | null => {
        const x = t.slice(a, b)
        if (x[0]?.k !== 'id') return null // labels and [module] name nodes that exist already: fixed
        return [x[0].v, x[1]?.v === '.' ? x[2]?.v : undefined]
      }
      const from = end(0, arrow)
      let i = arrow + 1
      while (i < t.length && from) {
        let j = i
        while (j < t.length && t[j]!.v !== ',') j++
        const to = end(i, j)
        if (to && to[0] !== 'delay') links.push([from[0], from[1], to[0], to[1]])
        i = j + 1
      }
    }
  }
  const audio = new Set<string>()
  const isAudio = (id: string, port: string | undefined, dir: 'in' | 'out'): boolean => {
    if (free.has(id)) return audio.has(id)
    const m = fixed.get(id)
    if (!m) return false
    const ps = m.ports.filter(p => p.direction === dir && p.type === 'signal' && (!port || p.id === port))
    return ps.length > 0 && ps.every(p => p.time_domain === 'audio')
  }
  for (let changed = true; changed;) {
    changed = false
    for (const [a, ap, b, bp] of links) {
      if (free.has(a) && !audio.has(a) && isAudio(b, bp, 'in')) { audio.add(a); changed = true }
      if (free.has(b) && !audio.has(b) && isAudio(a, ap, 'out')) { audio.add(b); changed = true }
    }
  }
  return audio
}

// ---------------------------------------------------------------- lowering

/**
 * Lower Act text to commands against `content`. Strict: any error and no command is returned. New nodes are
 * placed by the workspace's auto layout. A new domain-polymorphic node joined (directly or through others) to
 * an audio port runs at audio rate unless the text set `@control` ([`inferAudio`]).
 */
export function lowerAct(content: WorkContent, reg: Registry, text: string): ActResult {
  const errors: ActError[] = []
  const ops: Op[] = []
  // lowering checks structure (names, types, ports); protection and pins are the commit's to enforce, with
  // its own outcome for each author (a waiting candidate for an agent), so they are lifted in this copy only
  let c: WorkContent = { ...content, nodes: Object.fromEntries(Object.entries(content.nodes).map(([k, n]) => [k, { ...n, protected: [], pinned: false }])) }
  const names: Record<string, string> = {}
  const added = new Set<string>()
  const needFaust = new Set<string>()
  // time ranges by node and value: all the lines for one value make its whole list (one command)
  const regionSets = new Map<string, { line: number; node: string; param: string; list: RegionOverride[] }>()
  const intoInput = new Map<string, string>()  // input → the output this text connects to it
  const man = (nodeId: string): Manifest | null => { const n = c.nodes[nodeId]; const e = n && reg.get(n.module); return e && n ? effectiveManifest(e.manifest, n) : null }
  const step = (line: number, op: Op): boolean => {
    try { c = applyOps(c, [op], reg, 'human').next; ops.push(op); return true } catch (e) { errors.push({ line, message: (e as Error).message }); return false }
  }
  const nodeRef = (toks: Tok[], i: number): { id: string; next: number } | string => {
    const t = toks[i]
    if (!t) return 'a node is missing'
    if (t.k === 'str') {
      const m = Object.values(c.nodes).filter(n => n.label === t.v)
      if (m.length === 1) return { id: m[0]!.id, next: i + 1 }
      return m.length ? `"${t.v}" names ${m.length} nodes: ${m.map(n => n.id).join(', ')}` : `no node labelled "${t.v}"`
    }
    if (t.k === 'sym' && t.v === '[') {
      const mod = toks[i + 1], close = toks[i + 2]
      if (mod?.k !== 'id' || close?.v !== ']') return 'write [module]'
      const m = Object.values(c.nodes).filter(n => { const p = c.modules[n.module]; return p && (p.id === mod.v || shortName(p.id) === mod.v) })
      if (m.length === 1) return { id: m[0]!.id, next: i + 3 }
      return m.length ? `[${mod.v}] matches ${m.length} nodes: ${m.map(n => n.id).join(', ')}` : `no node runs ${mod.v}`
    }
    if (t.k === 'id') { if (c.nodes[t.v]) return { id: t.v, next: i + 1 }; return `no node ${t.v}` }
    return `expected a node, found '${t.v}'`
  }
  // a node with an optional .port
  const endpoint = (toks: Tok[], i: number): { id: string; port?: string; next: number } | string => {
    const r = nodeRef(toks, i)
    if (typeof r === 'string') return r
    if (toks[r.next]?.v === '.' && toks[r.next + 1]?.k === 'id') {
      let port = toks[r.next + 1]!.v
      // a Faust node's control by its name (not one of its values or ports)
      const m = man(r.id), n = c.nodes[r.id]
      if (m && n && c.modules[n.module]?.id === 'renat.prim.faust' && !paramSpec(m, port) && !m.ports.some(p => p.id === port)) {
        const code = String(n.params.code ?? paramSpec(m, 'code')?.default ?? '')
        const k = faustControlPort(code, port)
        if (k === null) { needFaust.add(code); return `${r.id}.${port}: its Faust program is not compiled yet` }
        if (typeof k !== 'string') return `${r.id}.${port}: ${k.error}`
        port = k
      }
      return { id: r.id, port, next: r.next + 2 }
    }
    return r
  }
  const value = (t: Tok | undefined, spec: ReturnType<typeof paramSpec>): ParamValue | string => {
    if (!t) return 'a value is missing'
    if (t.k === 'num') return Number(t.v)
    if (t.k === 'str') return t.v
    if (t.k === 'id') { if (t.v === 'true') return true; if (t.v === 'false') return false; if (spec?.type === 'enum') return t.v; return `${t.v}: write text in quotes` }
    return `unexpected '${t.v}'`
  }
  const choosePort = (nodeId: string, dir: 'in' | 'out', other?: { node: string; port: string }): string => {
    const m = man(nodeId)!
    let ps = m.ports.filter(p => p.direction === dir)
    if (dir === 'in') ps = ps.filter(p => !Object.values(c.edges).some(e => e.to.node === nodeId && e.to.port === p.id))
    if (other) {
      const om = man(other.node)!, op = om.ports.find(p => p.id === other.port && p.direction !== dir)
      if (op) ps = ps.filter(p => p.type === op.type)
    }
    if (ps.length === 1) return ps[0]!.id
    throw new Error(ps.length ? `${nodeId}: which ${dir === 'in' ? 'input' : 'output'}? ${ps.map(p => `${nodeId}.${p.id}`).join(', ')}` : `${nodeId} has no free ${dir === 'in' ? 'input' : 'output'} that fits`)
  }
  // new nodes first (in the order written), then every other statement in the order written: a line may use
  // a node made further down
  const all = statements(text)
  const isAdd = (x: { toks: Tok[] | string }) => typeof x.toks !== 'string' && x.toks[0]?.k === 'id' && x.toks[1]?.v === '=' && x.toks[2]?.k === 'id' && x.toks[3]?.v === '('
  const stmts = [...all.filter(isAdd), ...all.filter(x => !isAdd(x))]
  const audioNodes = inferAudio(stmts, c, reg)
  // where each new node is written: a line that uses a node whose own line failed says so (one cause, named once)
  const defLine = new Map<string, number>()
  for (const x of stmts) if (isAdd(x)) defLine.set((x.toks as Tok[])[0]!.v, x.line)
  for (const st of stmts) {
    const before = errors.length
    const err = (m: string) => {
      const miss = /^no node (\S+)$/.exec(m)
      if (miss && defLine.has(miss[1]!)) m += ` (its line ${defLine.get(miss[1]!)} has an error)`
      errors.push({ line: st.line, message: m })
    }
    if (typeof st.toks === 'string') { err(st.toks); continue }
    const t = st.toks
    try {
      const w = t[0]!.v
      // title "…"
      if (w === 'title' && t[0]!.k === 'id' && t[1]?.k === 'str') { step(st.line, { op: 'setTitle', title: t[1].v }); continue }
      // clock rate=… duration=… audio=… frame=…
      if (w === 'clock' && t[0]!.k === 'id' && t[1]?.k === 'id') {
        const kv = pairs(t, 1)
        if (typeof kv === 'string') { err(kv); continue }
        const n = (k: string) => (kv[k] !== undefined ? Number(kv[k]) : undefined)
        step(st.line, { op: 'setClock', rate_hz: n('rate') ?? c.clock.rate_hz, duration_s: n('duration') ?? c.clock.duration_s, ...(n('audio') ?? c.clock.audio_hz ? { audio_hz: n('audio') ?? c.clock.audio_hz } : {}), ...(n('frame') ?? c.clock.frame_hz ? { frame_hz: n('frame') ?? c.clock.frame_hz } : {}) })
        continue
      }
      // protect / unprotect a.p b.q
      if ((w === 'protect' || w === 'unprotect') && t[0]!.k === 'id') {
        const want = new Map<string, Set<string>>()
        let i = 1
        while (i < t.length) {
          const e = endpoint(t, i)
          if (typeof e === 'string' || !e.port) { err(typeof e === 'string' ? e : 'write node.value'); break }
          const node = c.nodes[e.id]!
          if (!paramSpec(man(e.id)!, e.port)) { err(`${e.id} has no value ${e.port}`); break }
          if (!want.has(e.id)) want.set(e.id, new Set(content.nodes[e.id]?.protected ?? []))
          void node
          if (w === 'protect') want.get(e.id)!.add(e.port); else want.get(e.id)!.delete(e.port)
          i = e.next
        }
        if (errors.length === before) for (const [id, ps] of want) step(st.line, { op: 'setProtected', node: id, params: [...ps].sort() })
        continue
      }
      // del a.x -> b.y   |   del a
      if (w === 'del' && t[0]!.k === 'id') {
        const a = endpoint(t, 1)
        if (typeof a === 'string') { err(a); continue }
        if (t[a.next]?.v === '->') {
          const b = endpoint(t, a.next + 1)
          if (typeof b === 'string') { err(b); continue }
          const hit = Object.values(c.edges).filter(e => e.from.node === a.id && (!a.port || e.from.port === a.port) && e.to.node === b.id && (!b.port || e.to.port === b.port))
          if (!hit.length) { err(`no connection ${a.id}${a.port ? '.' + a.port : ''} -> ${b.id}${b.port ? '.' + b.port : ''}`); continue }
          for (const e of hit) step(st.line, { op: 'disconnect', id: e.id })
        } else if (a.next === t.length && !a.port) {
          // its connections go first (each its own command, so a protected one stops it with its reason)
          for (const e of Object.values(c.edges).filter(e => e.from.node === a.id || e.to.node === a.id)) if (!step(st.line, { op: 'disconnect', id: e.id })) break
          if (errors.length === before) step(st.line, { op: 'removeNode', id: a.id })
        } else err('write del node, or del a.out -> b.in')
        continue
      }
      // name = module(k=v, …) [@domain]
      if (t[0]!.k === 'id' && t[1]?.v === '=' && t[2]?.k === 'id' && t[3]?.v === '(') {
        const id = t[0]!.v
        if (c.nodes[id]) { err(`${id} already exists (set its values with ${id}.value = …)`); continue }
        let e = findModule(c, reg, t[2].v)
        if (typeof e === 'string') { err(e); continue }
        // version="0.1.11": an older (kept) version of the module, as a work pinned to it runs it
        const vi = t.findIndex((x, k) => k > 3 && x.k === 'id' && x.v === 'version' && t[k + 1]?.v === '=' && t[k + 2]?.k === 'str')
        if (vi > 0 && !paramSpec(e.manifest, 'version')) {
          const want = t[vi + 2]!.v, mid = e.manifest.module.id
          const hit = reg.list().find(x => x.manifest.module.id === mid && x.manifest.module.version === want)
          if (!hit) { err(`${t[2].v} has no version ${want} here`); continue }
          e = hit
        }
        let i = 4
        const given: Record<string, ParamValue> = {}
        let seed = 0, label = id
        while (t[i] && t[i]!.v !== ')') {
          if (t[i]!.k !== 'id' || t[i + 1]?.v !== '=') { err(`write ${t[2].v}(name=value, …)`); break }
          // seed= and label= belong to the node, not the module (unless the module has a value so named)
          if (t[i]!.v === 'seed' && !paramSpec(e.manifest, 'seed') && t[i + 2]?.k === 'num') { seed = Number(t[i + 2]!.v); i += 3; if (t[i]?.v === ',') i++; continue }
          if (t[i]!.v === 'label' && !paramSpec(e.manifest, 'label') && t[i + 2]?.k === 'str') { label = t[i + 2]!.v; i += 3; if (t[i]?.v === ',') i++; continue }
          if (t[i]!.v === 'version' && !paramSpec(e.manifest, 'version') && t[i + 2]?.k === 'str') { i += 3; if (t[i]?.v === ',') i++; continue }
          const spec = paramSpec(e.manifest, t[i]!.v)
          if (!spec) { err(`${t[2].v} has no value ${t[i]!.v} (it has ${e.manifest.parameters.map(p => p.id).join(', ')})`); break }
          const v = value(t[i + 2], spec)
          if (typeof v === 'string' && t[i + 2]?.k !== 'str' && !(spec.type === 'enum' && t[i + 2]?.k === 'id')) { err(v); break }
          given[t[i]!.v] = v as ParamValue
          i += 3
          if (t[i]?.v === ',') i++
        }
        if (errors.length > before) continue
        if (t[i]?.v !== ')') { err("missing ')'"); continue }
        i++
        let domain: 'audio' | 'control' | undefined = audioNodes.has(id) ? 'audio' : undefined
        if (t[i]?.v === '@') {
          const d = t[i + 1]?.v
          if (d !== 'audio' && d !== 'control') { err('write @audio or @control'); continue }
          if (!e.manifest.capabilities.includes(POLYMORPHIC)) { err(`${t[2].v} runs at one rate; it takes no @${d}`); continue }
          domain = d; i += 2
        }
        if (i !== t.length) { err(`unexpected '${t[i]!.v}'`); continue }
        let params: Record<string, ParamValue>
        try { params = resolveParams(e.manifest, given) } catch (x) { err((x as Error).message); continue }
        // only what was written is kept in the document (the rest are the module's defaults)
        void params
        const h = e.manifest.module.hash
        if (!c.modules[h]) step(st.line, { op: 'pinModule', pin: reg.pinOf(h) })
        const node: NodeDoc = { id, module: h, label, params: given, seed, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) }
        if (step(st.line, { op: 'addNode', node })) added.add(id)
        continue
      }
      // a.p @ 4..8 = v | += v | *= v | ramp v1..v2 [exp|smooth]   |   a.p @ none   (time ranges; a person's)
      {
        const a = endpoint(t, 0)
        if (typeof a !== 'string' && a.port && t[a.next]?.v === '@') {
          const spec = paramSpec(man(a.id)!, a.port)
          if (!spec || spec.type !== 'number') { err(`${a.id}.${a.port}: time ranges are for number values`); continue }
          const key = `${a.id}\u0000${a.port}`
          if (!regionSets.has(key)) regionSets.set(key, { line: st.line, node: a.id, param: a.port, list: [] })
          const r = regionSets.get(key)!
          let i = a.next + 1
          if (t[i]?.v === 'none' && i + 1 === t.length) { r.list = []; continue }
          const f = t[i], dd = t[i + 1], to = t[i + 2]
          if (f?.k !== 'num' || dd?.v !== '..' || to?.k !== 'num') { err(`write ${a.id}.${a.port} @ from..to = value`); continue }
          const from_s = Number(f.v), to_s = Number(to.v)
          i += 3
          const op = t[i]?.v
          if ((op === '=' || op === '+=' || op === '*=') && t[i + 1]?.k === 'num' && i + 2 === t.length) {
            r.list.push({ from_s, to_s, mode: op === '=' ? 'set' : op === '+=' ? 'add' : 'mul', amount: Number(t[i + 1]!.v) }); continue
          }
          if (op === 'ramp' && t[i + 1]?.k === 'num' && t[i + 2]?.v === '..' && t[i + 3]?.k === 'num') {
            const curve = t[i + 4]?.v
            if (t.length > i + 5 || (curve !== undefined && curve !== 'exp' && curve !== 'smooth' && curve !== 'linear')) { err('a ramp ends with exp, smooth or nothing'); continue }
            r.list.push({ from_s, to_s, mode: 'ramp', amount: Number(t[i + 1]!.v), to: Number(t[i + 3]!.v), ...(curve && curve !== 'linear' ? { curve: curve as 'exp' | 'smooth' } : {}) }); continue
          }
          err(`write = v, += v, *= v or ramp a..b after the time range`); continue
        }
      }
      // a.p = v
      {
        const a = endpoint(t, 0)
        if (typeof a !== 'string' && a.port && t[a.next]?.v === '=' && !paramSpec(man(a.id)!, a.port) && (a.port === 'seed' || a.port === 'label')) {
          const v = t[a.next + 1]
          if (a.port === 'seed' && v?.k === 'num') step(st.line, { op: 'setSeed', node: a.id, seed: Number(v.v) })
          else if (a.port === 'label' && v?.k === 'str') step(st.line, { op: 'setNodeMeta', node: a.id, label: v.v })
          else err(`write ${a.id}.${a.port} = ${a.port === 'seed' ? 'a number' : '"text"'}`)
          continue
        }
        if (typeof a !== 'string' && a.port && t[a.next]?.v === '=') {
          const spec = paramSpec(man(a.id)!, a.port)
          if (!spec) { err(`${a.id} has no value ${a.port} (it has ${man(a.id)!.parameters.map(p => p.id).join(', ')})`); continue }
          const v = value(t[a.next + 1], spec)
          if (typeof v === 'string' && t[a.next + 1]?.k !== 'str' && !(spec.type === 'enum' && t[a.next + 1]?.k === 'id')) { err(v); continue }
          if (a.next + 2 !== t.length) { err(`unexpected '${t[a.next + 2]!.v}'`); continue }
          step(st.line, { op: 'setParam', node: a.id, param: a.port, value: v as ParamValue })
          continue
        }
        // a.x -> b.y, c.z [delay=n]
        if (typeof a !== 'string' && t[a.next]?.v === '->') {
          let i = a.next + 1
          const targets: { id: string; port?: string }[] = []
          let delay: number | undefined
          while (i < t.length) {
            if (t[i]!.k === 'id' && t[i]!.v === 'delay' && t[i + 1]?.v === '=' && t[i + 2]?.k === 'num') { delay = Number(t[i + 2]!.v); i += 3; continue }
            const b = endpoint(t, i)
            if (typeof b === 'string') { err(b); break }
            targets.push(b); i = b.next
            if (t[i]?.v === ',') i++
          }
          if (errors.length > before) continue
          if (!targets.length) { err('connect to what?'); continue }
          for (const b of targets) {
            const fromPort = a.port ?? choosePort(a.id, 'out', b.port ? { node: b.id, port: b.port } : undefined)
            const toPort = b.port ?? choosePort(b.id, 'in', { node: a.id, port: fromPort })
            const from = { node: a.id, port: fromPort }, to = { node: b.id, port: toPort }
            const fp = man(a.id)!.ports.find(p => p.id === fromPort && p.direction === 'out'), tp = man(b.id)!.ports.find(p => p.id === toPort && p.direction === 'in')
            if (!fp) { err(`${a.id} has no output ${fromPort}`); break }
            if (!tp) { err(`${b.id} has no input ${toPort}`); break }
            const pc = portCompatibility(fp, tp)
            if (pc.errors.length) { err(`${a.id}.${fromPort} -> ${b.id}.${toPort}: ${pc.errors.map(x => x.message).join('; ')}`); break }
            // an input takes one connection: two in the same text is a mistake to say, not to settle silently
            const tk = `${b.id}.${toPort}`, fk = `${a.id}.${fromPort}`, prior = intoInput.get(tk)
            if (prior && prior !== fk) { err(`${tk} gets two connections in this text (${prior}, ${fk}): an input takes one, so mix them first (e.g. m = mix(); ${prior} -> m.in1; ${fk} -> m.in2; m.out -> ${tk})`); break }
            intoInput.set(tk, fk)
            // the input's old connection gives way (an input takes one connection)
            for (const old of Object.values(c.edges)) if (old.to.node === b.id && old.to.port === toPort) step(st.line, { op: 'disconnect', id: old.id })
            const edge: EdgeDoc = { id: edgeId(c, from, to), from, to, ...(delay ? { delay } : {}) }
            step(st.line, { op: 'connect', edge })
          }
          continue
        }
        if (typeof a === 'string' && (t[0]!.k !== 'id' || ['->', '.', '=', '@'].includes(t[1]?.v ?? ''))) { err(a); continue }
      }
      err(`not an Act statement: ${t.map(x => (x.k === 'str' ? JSON.stringify(x.v) : x.v)).join(' ')}`)
    } catch (e) { errors.push({ line: st.line, message: (e as Error).message }) }
  }
  for (const r of regionSets.values()) step(r.line, { op: 'setRegions', node: r.node, param: r.param, regions: r.list })
  if (errors.length) return needFaust.size ? { ok: false, errors, faust: [...needFaust] } : { ok: false, errors }
  // place the new nodes (the same layout as the workspace's tidy)
  if (added.size) {
    const pos = autoLayout(c, id => { const m = man(id); return { ins: m?.ports.filter(p => p.direction === 'in').length ?? 1, outs: m?.ports.filter(p => p.direction === 'out').length ?? 1 } }, [...added])
    for (const op of ops) if (op.op === 'addNode' && pos[op.node.id]) op.node = { ...op.node, at: pos[op.node.id]! }
  }
  for (const id of added) names[id] = id
  return { ok: true, ops, names }
}

function pairs(t: Tok[], i: number): Record<string, string> | string {
  const out: Record<string, string> = {}
  while (i < t.length) {
    if (t[i]!.k !== 'id' || t[i + 1]?.v !== '=' || t[i + 2]?.k !== 'num') return 'write name=number'
    out[t[i]!.v] = t[i + 2]!.v; i += 3
  }
  return out
}

function edgeId(c: WorkContent, from: { node: string; port: string }, to: { node: string; port: string }): string {
  const base = `e_${from.node}_${from.port}_${to.node}_${to.port}`.replace(/[^A-Za-z0-9_-]/g, '_')
  let id = base, k = 2
  while (c.edges[id]) id = `${base}_${k++}`
  return id
}

// ---------------------------------------------------------------- writing a work as Act

/** The nodes a view `around` some nodes shows: them and what is within `depth` connections. */
export function actScope(c: WorkContent, around: string[], depth = 1): Set<string> {
  const keep = new Set(around.filter(id => c.nodes[id]))
  for (let d = 0; d < depth; d++) {
    const add: string[] = []
    for (const e of Object.values(c.edges)) if (keep.has(e.from.node) || keep.has(e.to.node)) add.push(e.from.node, e.to.node)
    for (const x of add) keep.add(x)
  }
  return keep
}

/**
 * Make the work (or the nodes in `scope`, as a view showed them) what the Act text says: the text is the
 * whole of that part — nodes it leaves out go, new ones come, values and connections change to match. The
 * result is the ordinary minimal commands (diffOps), so nodes that stay keep everything Act does not show
 * (protection, pins, overrides, captured state, place; time ranges are in the text), connections to nodes outside the part
 * stay, and unchanged connections keep their ids. This is how a person edits the text of a view and applies it.
 */
export function reconcileAct(content: WorkContent, reg: Registry, text: string, scope?: Set<string>): ActResult {
  const inScope = scope ?? new Set(Object.keys(content.nodes))
  const base: WorkContent = structuredClone(content)
  for (const id of inScope) delete base.nodes[id]
  for (const [id, e] of Object.entries(base.edges)) if (inScope.has(e.from.node) || inScope.has(e.to.node)) delete base.edges[id]
  const low = lowerAct(base, reg, text)
  if (!low.ok) return low
  let target: WorkContent
  try { target = applyOps(base, low.ops, reg, 'human').next } catch (e) { return { ok: false, errors: [{ line: 0, message: (e as Error).message }] } }
  for (const [id, n] of Object.entries(target.nodes)) {
    const was = content.nodes[id]
    if (!was || was.module !== n.module) continue
    n.protected = [...was.protected]; n.at = { ...was.at }; n.state = was.state ? structuredClone(was.state) : null
    if (was.pinned) n.pinned = true; else delete n.pinned
    if (was.overrides) n.overrides = structuredClone(was.overrides); else delete n.overrides
  }
  // connections the text did not show (to nodes outside the part) come back; a same connection keeps its id
  const key = (e: EdgeDoc) => `${e.from.node}.${e.from.port}>${e.to.node}.${e.to.port}:${e.delay ?? 0}`
  const orig = new Map(Object.values(content.edges).map(e => [key(e), e]))
  for (const [id, e] of Object.entries(target.edges)) { const o = orig.get(key(e)); if (o && o.id !== id && !target.edges[o.id]) { delete target.edges[id]; target.edges[o.id] = structuredClone(o) } }
  for (const e of Object.values(content.edges)) {
    if (!(inScope.has(e.from.node) !== inScope.has(e.to.node))) continue
    if (!target.nodes[e.from.node] || !target.nodes[e.to.node] || target.edges[e.id]) continue
    if (Object.values(target.edges).some(x => x.to.node === e.to.node && x.to.port === e.to.port)) continue
    target.edges[e.id] = structuredClone(e)
  }
  return { ok: true, ops: diffOps(content, target), names: low.names }
}

const fmt = (v: ParamValue): string => (typeof v === 'string' ? JSON.stringify(v) : String(v))
const isWord = (s: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s)

/**
 * The work (or the part within `depth` connections of `around`) as Act text: nodes with the values that differ
 * from their module's defaults, then connections. Applying it to a work without those nodes rebuilds the same
 * graph (`test/act.test.ts`). Time ranges are lines (`lp.freq @ 4..8 = 900`); protections and the other
 * things only a person sets (overrides, constraints, surfaces) are listed as comments, not commands.
 */
export function renderAct(c: WorkContent, reg: Registry, opts: { around?: string[]; depth?: number } = {}): string {
  const keep = opts.around?.length ? actScope(c, opts.around, opts.depth ?? 1) : null
  const ids = Object.keys(c.nodes).filter(id => !keep || keep.has(id)).sort()
  const lines: string[] = []
  for (const id of ids) {
    const n = c.nodes[id]!, e = reg.get(n.module), pin = c.modules[n.module]
    const name = pin ? shortName(pin.id) : '?'
    const ref = isWord(id) ? id : JSON.stringify(n.label)
    const args = Object.entries(n.params).filter(([k, v]) => { const s = e && paramSpec(e.manifest, k); return !s || s.default !== v }).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${fmt(v)}`)
    // a node on another version than the one Act would choose by name says which
    const cur = pin && findModule({ ...c, modules: {} }, reg, pin.id)
    if (pin && typeof cur !== 'string' && cur && cur.manifest.module.hash !== pin.hash) args.push(`version=${JSON.stringify(pin.version)}`)
    if (n.seed) args.push(`seed=${n.seed}`)
    if (n.label !== id) args.push(`label=${JSON.stringify(n.label)}`)
    const notes: string[] = []
    if (n.protected.length) notes.push(`protected ${n.protected.join(' ')}`)
    if (n.pinned) notes.push('pinned')
    if (Object.keys(n.overrides ?? {}).length) notes.push(`overrides ${Object.keys(n.overrides!).join(' ')}`)
    lines.push(`${ref} = ${name}(${args.join(', ')})${n.domain ? ` @${n.domain}` : ''}${notes.length ? `  # ${notes.join('; ')}` : ''}`)
    for (const [p, list] of Object.entries(n.regions ?? {}).sort(([a], [b]) => a.localeCompare(b))) for (const r of list) {
      const what = r.mode === 'set' ? `= ${r.amount}` : r.mode === 'add' ? `+= ${r.amount}` : r.mode === 'mul' ? `*= ${r.amount}` : `ramp ${r.amount}..${r.to ?? r.amount}${r.curve && r.curve !== 'linear' ? ` ${r.curve}` : ''}`
      lines.push(`${ref}.${p} @ ${r.from_s}..${r.to_s} ${what}`)
    }
  }
  const ref = (id: string) => (isWord(id) ? id : JSON.stringify(c.nodes[id]?.label ?? id))
  for (const e of Object.values(c.edges).filter(e => !keep || (keep.has(e.from.node) && keep.has(e.to.node))).sort((a, b) => a.id.localeCompare(b.id))) {
    const tn = c.nodes[e.to.node], toFaust = tn && c.modules[tn.module]?.id === 'renat.prim.faust' && faustControlName(String(tn.params.code ?? ''), e.to.port)
    lines.push(`${ref(e.from.node)}.${e.from.port} -> ${ref(e.to.node)}.${toFaust || e.to.port}${e.delay ? ` delay=${e.delay}` : ''}`)
  }
  if (keep) {
    const outside = Object.values(c.edges).filter(e => keep!.has(e.from.node) !== keep!.has(e.to.node)).length
    if (outside) lines.push(`# ${outside} more connection(s) to nodes outside this view`)
  }
  return lines.join('\n') + (lines.length ? '\n' : '')
}

// ---------------------------------------------------------------- help and results

/** Lazy help: the statements and the module names (short); with a module name, its inputs, outputs and values. */
export function actSpec(reg: Registry, module?: string): string {
  if (!module) {
    const names = [...new Set(reg.list().filter(e => !e.archived).map(e => shortName(e.manifest.module.id)))].sort()
    return [
      'Act: one statement per line, applied together or not at all (one undo step).',
      'n = module(k=v, ...) [@audio|@control]   n.k = v   a.out -> b.in, c.in [delay=1]',
      'del n   del a.out -> b.in   protect n.k   unprotect n.k   title "..."   clock rate=200 duration=8 audio=48000',
      'nodes: id, "label", or [module] when one node runs it. values: 1.5, "text", true, enum words. ports may be left out when only one fits.',
      `modules: ${names.join(' ')}`,
      'details: spec <module>',
    ].join('\n')
  }
  const e = reg.list().filter(x => !x.archived && (x.manifest.module.id === module || shortName(x.manifest.module.id) === module))
  if (!e.length) return `no module ${module}`
  const m = e[0]!.manifest
  const port = (p: Manifest['ports'][number]) => `${p.id}${p.type !== 'signal' ? `:${p.type}` : ''}${p.unit && p.unit !== '1' ? `[${p.unit}]` : ''}${p.time_domain === 'audio' ? '~' : ''}${p.optional ? '?' : ''}`
  const val = (p: Manifest['parameters'][number]) => `${p.id}=${typeof p.default === 'string' ? JSON.stringify(p.default) : p.default}${p.type === 'enum' ? ` {${(p.choices ?? []).join('|')}}` : p.range ? ` [${p.range[0] ?? ''}..${p.range[1] ?? ''}]` : ''}${p.unit && p.unit !== '1' ? ` ${p.unit}` : ''}`
  return [
    `${shortName(m.module.id)} ${m.module.version}${m.module.title ? ` — ${m.module.title}` : ''}${m.capabilities.includes(POLYMORPHIC) ? ' (@audio or @control)' : ''}`,
    `in: ${m.ports.filter(p => p.direction === 'in').map(port).join(' ') || '-'}`,
    `out: ${m.ports.filter(p => p.direction === 'out').map(port).join(' ') || '-'}`,
    `values: ${m.parameters.map(val).join(', ') || '-'}`,
  ].join('\n')
}

/** What a commit changed, in a few words: +added ~changed −removed nodes and connections. */
export function actDigest(before: WorkContent, after: WorkContent): string {
  const out: string[] = []
  for (const id of Object.keys(after.nodes)) if (!before.nodes[id]) out.push(`+${id}`)
  for (const id of Object.keys(before.nodes)) if (!after.nodes[id]) out.push(`-${id}`)
  for (const [id, n] of Object.entries(after.nodes)) {
    const b = before.nodes[id]
    if (!b) continue
    for (const k of new Set([...Object.keys(n.params), ...Object.keys(b.params)])) if (JSON.stringify(n.params[k]) !== JSON.stringify(b.params[k])) out.push(`~${id}.${k}=${n.params[k] === undefined ? 'default' : fmt(n.params[k]!)}`)
    if (JSON.stringify(n.protected) !== JSON.stringify(b.protected)) out.push(`~${id} protected ${n.protected.join(' ') || '-'}`)
    if (n.domain !== b.domain) out.push(`~${id} @${n.domain ?? 'default'}`)
  }
  const ek = (e: EdgeDoc) => `${e.from.node}.${e.from.port}->${e.to.node}.${e.to.port}${e.delay ? ` delay=${e.delay}` : ''}`
  const be = new Set(Object.values(before.edges).map(ek)), ae = new Set(Object.values(after.edges).map(ek))
  for (const k of ae) if (!be.has(k)) out.push(`+${k}`)
  for (const k of be) if (!ae.has(k)) out.push(`-${k}`)
  if (before.title !== after.title) out.push(`title ${JSON.stringify(after.title)}`)
  if (JSON.stringify(before.clock) !== JSON.stringify(after.clock)) out.push(`clock ${after.clock.rate_hz}/${after.clock.duration_s}s`)
  return out.join(' ')
}

// ---------------------------------------------------------------- grammar for constrained decoding

const gq = (s: string) => JSON.stringify(s)
const ruleName = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'x'

/**
 * A GBNF grammar (llama.cpp's format) of Act for this registry: a model decoding under it writes only
 * statements whose module names, value names and value kinds exist (`oscillator(` is followed only by
 * oscillator's values, an enum value only by its choices). Names of nodes and ports are free words here
 * (they depend on earlier lines), so those are still checked when the text is applied; so are the loop names
 * a `{…}` uses (a loop line's one statement may hold {arithmetic} in its names and numbers).
 */
export function actGbnf(reg: Registry): string {
  const mods = new Map<string, Manifest>()
  for (const e of reg.list()) if (!e.archived) { const n = shortName(e.manifest.module.id); if (!mods.has(n)) mods.set(n, e.manifest) }
  const lines: string[] = [
    'root ::= (stmt "\\n")+',
    'stmt ::= add | set | link | del | prot | title | clock | loop | range',
    'range ::= node "." name " @ " ("none" | num ".." num " " (("=" | "+=" | "*=") " " num | "ramp " num ".." num (" exp" | " smooth")?))',
    // a loop line repeats one statement whose names and numbers may hold {arithmetic} over the loop names
    'loop ::= "for " (name " in " int ".." int | name (", " name)? " in " "[" num ("," ws num){0,63} "]") ":" ws (ladd | lset | llink)',
    'brace ::= "{" bexpr "}"',
    'bexpr ::= bterm (ws [-+] ws bterm){0,4}',
    'bterm ::= bfac (ws [*/%] ws bfac){0,4}',
    'bfac ::= "-"? ([0-9]{1,6} ("." [0-9]{1,4})? | name | "(" bexpr ")")',
    'lname ::= [a-zA-Z] ([a-zA-Z0-9_] | brace){0,31}',
    'lnum ::= num | brace',
    'lint ::= int | brace',
    'lnode ::= lname | "[" name "]"',
    'lend ::= lnode ("." lname)?',
    'lval ::= lnum | str | "true" | "false" | lname',
    'lset ::= lnode "." name ws "=" ws lval',
    'llink ::= lend ws "->" ws lend (ws "," ws lend){0,7}',
    'ws ::= " "?',
    'name ::= [a-zA-Z] [a-zA-Z0-9_]{0,31}',
    'node ::= name | "\\"" [^"\\n]{1,40} "\\"" | "[" name "]"',
    'end ::= node ("." name)?',
    'num ::= "-"? [0-9]{1,9} ("." [0-9]{1,6})? ([eE] [-+]? [0-9]{1,2})?',
    'str ::= "\\"" ([^"\\\\\\n] | "\\\\" ["\\\\nt]){0,4000} "\\""',
    'int ::= "-"? [0-9]{1,9}',
    'val ::= num | str | "true" | "false" | name',
    'set ::= node "." name ws "=" ws val',
    'link ::= end ws "->" ws end (ws "," ws end){0,7} (" delay=" [1-9] [0-9]{0,4})?',
    'del ::= "del " (end ws "->" ws end | node)',
    'prot ::= ("protect" | "unprotect") (" " node "." name){1,8}',
    'title ::= "title " str',
    'clock ::= "clock" (" " ("rate" | "duration" | "audio" | "frame") "=" num){1,4}',
    'node-args ::= ("seed=" [0-9]{1,9} | "label=" str)',
  ]
  // the node-making statement twice: plain, and inside a loop (numbers may be {…})
  for (const [pre, num, int, name] of [['', 'num', 'int', 'name'], ['l', 'lnum', 'lint', 'lname']] as const) {
    const adds: string[] = []
    for (const [n, m] of [...mods].sort(([a], [b]) => a.localeCompare(b))) {
      const r = ruleName(n)
      const args = m.parameters.map(p => {
        const v = p.type === 'enum' ? `(${(p.choices ?? []).map(x => gq(String(x))).join(' | ')})` : p.type === 'boolean' ? '("true" | "false")' : p.type === 'string' ? 'str' : p.type === 'integer' ? int : num
        return `${gq(p.id + '=')} ${v}`
      })
      args.push('node-args')
      lines.push(`${pre}arg-${r} ::= ${args.length > 1 ? `(${args.join(' | ')})` : args[0]}`)
      const dom = m.capabilities.includes(POLYMORPHIC) ? ' (" @audio" | " @control")?' : ''
      adds.push(`${gq(n + '(')} (${pre}arg-${r} ("," ws ${pre}arg-${r}){0,15})? ")"${dom}`)
    }
    lines.push(`${pre}add ::= ${name} ws "=" ws (${adds.join(' | ')})`)
  }
  return lines.join('\n') + '\n'
}
