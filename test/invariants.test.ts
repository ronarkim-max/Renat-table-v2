/**
 * Properties that hold whatever language runs them (the TS = Rust parity tests cannot find a bug both share;
 * independent review 2026-12-10, F1 F2 F4 F8):
 *  (a) bringing back a work: applyOps(from, diffOps(from, to)) as a human gives exactly `to`, over random works
 *      with captured states (protected or not), seeds, rebuild-class values, clocks, overrides, time ranges;
 *  (b) no command by an agent changes what a person decided: pinned nodes, protected values, a protected captured
 *      state, overrides, time ranges, a person's surfaces — every op kind, many random works.
 * Both run against the TypeScript core and the Rust core (when built).
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { diffOps } from '../src/core/diff.ts'
import { applyOps, contentHash, emptyWork, STATE_KEY } from '../src/core/document.ts'
import { canonical } from '../src/core/jcs.ts'
import { Registry } from '../src/core/registry.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import type { Op, WorkContent } from '../src/core/types.ts'

function rng(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
const reg = new Registry(null)
const H = (m: string) => reg.native(`renat.prim.${m}`).manifest.module.hash
const MODS = ['oscillator', 'delay', 'integrator', 'math', 'place']

/** a random work: each step a valid human command (tried; refused ones skipped) */
function works(seed: number, steps: number): WorkContent[] {
  const R = rng(seed), pick = <T,>(xs: T[]): T => xs[Math.floor(R() * xs.length)]!
  let c = applyOps(emptyWork('w'), MODS.map(m => ({ op: 'pinModule', pin: reg.pinOf(H(m)) }) as Op), reg, 'human').next
  const out: WorkContent[] = [structuredClone(c)]
  let k = 0
  for (let i = 0; i < steps; i++) {
    const ids = Object.keys(c.nodes), id = ids.length ? pick(ids) : ''
    const n = c.nodes[id], m = n ? reg.get(n.module)!.manifest : null
    const p = m && m.parameters.length ? pick(m.parameters.filter(x => x.type === 'number')) : undefined
    const r = R()
    let ops: Op[]
    if (r < 0.2 || !n) { const mod = pick(MODS); ops = [{ op: 'addNode', node: { id: `n${k++}`, module: H(mod), label: 'x', params: {}, seed: Math.floor(R() * 5), protected: [], state: null, at: { x: 0, y: 0 } } }] }
    else if (r < 0.35 && p) ops = [{ op: 'setParam', node: id, param: p.id, value: +(Number(p.range?.[0] ?? 0) + R() * Math.min(10, Number(p.range?.[1] ?? 10) - Number(p.range?.[0] ?? 0))).toFixed(3) }]
    else if (r < 0.45) ops = [{ op: 'captureState', node: id, state: { module: n.module, at_s: +(R() * 3).toFixed(2), value: { phase: +R().toFixed(3) } } }]
    else if (r < 0.55) ops = [{ op: 'setProtected', node: id, params: [...(R() < 0.5 && p ? [p.id] : []), ...(R() < 0.6 ? [STATE_KEY] : [])] }]
    else if (r < 0.63) ops = [{ op: 'setSeed', node: id, seed: Math.floor(R() * 5) }]
    else if (r < 0.68) ops = [{ op: 'setClock', rate_hz: pick([100, 200]), duration_s: pick([4, 8]) }]
    else if (r < 0.74 && p && p.update === 'live') ops = [{ op: 'setOverride', node: id, param: p.id, mode: 'mul', amount: 2 } as Op]
    else if (r < 0.8 && p && p.update === 'live') ops = [{ op: 'setRegions', node: id, param: p.id, regions: [{ from_s: 0.5, to_s: 1.5, mode: 'set', amount: Number(p.default) }] } as Op]
    else if (r < 0.85) ops = [{ op: 'setPinned', node: id, pinned: R() < 0.5 }]
    else if (r < 0.9) ops = [{ op: 'putSurface', surface: { id: pick(['s1', 's2']), title: 'S', controls: p ? [{ kind: 'slider', id: 'c', bind: { node: id, param: p.id } }] : [] } } as Op]
    else if (r < 0.95 && ids.length > 1) ops = [{ op: 'connect', edge: { id: `e${k++}`, from: { node: pick(ids), port: 'out' }, to: { node: id, port: pick(['in', 'a', 'b']) } } }]
    else ops = [{ op: 'removeNode', id }]
    try { c = applyOps(c, ops, reg, 'human').next; out.push(structuredClone(c)) } catch { /* refused: try another */ }
  }
  return out
}

const rust = RustEngine.locate() ? RustEngine.find() : null
test.after(() => rust?.close())
const registry: Record<string, { manifest: unknown; native: boolean }> = {}
for (const e of reg.list()) registry[e.manifest.module.hash] = { manifest: e.manifest, native: e.kind === 'native' }

test('(a) diffOps brings back any version exactly (TypeScript core; Rust core when built)', async () => {
  let pairs = 0, withState = 0
  const rustCases: { content: WorkContent; ops: Op[]; origin: string; want: string }[] = []
  for (let seed = 1; seed <= 12; seed++) {
    const ws = works(seed, 90), R = rng(seed * 7)
    for (let i = 0; i < 40; i++) {
      const a = ws[Math.floor(R() * ws.length)]!, b = ws[Math.floor(R() * ws.length)]!
      const ops = diffOps(a, b)
      const { next } = applyOps(a, ops, reg, 'human')
      assert.equal(canonical(next as any), canonical(b as any), `seed ${seed} pair ${i}: ${JSON.stringify(ops).slice(0, 400)}`)
      pairs++; if (Object.values(b.nodes).some(n => n.state)) withState++
      if (rust && i % 4 === 0) rustCases.push({ content: a, ops, origin: 'human', want: contentHash(b) })
    }
  }
  assert.ok(withState > pairs / 4, `${withState} of ${pairs} targets hold captured states`)
  if (rust) {
    const res = (await rust.request({ cmd: 'apply_many', registry, cases: rustCases.map(x => ({ content: x.content, ops: x.ops, origin: x.origin })) })).results as any[]
    res.forEach((r, i) => assert.equal(r.hash, rustCases[i]!.want, `Rust case ${i}: ${JSON.stringify(r).slice(0, 300)}`))
  }
})

/** what a person decided, per node and surface */
function decided(c: WorkContent) {
  const nodes: Record<string, unknown> = {}
  for (const [id, n] of Object.entries(c.nodes)) {
    const prot: Record<string, unknown> = {}
    for (const p of n.protected) prot[p] = p === STATE_KEY ? (n.state ?? 'none') : n.params[p]
    if (n.pinned) nodes[id] = { pinned: canonical({ ...n, at: null, label: null } as any) }
    else if (n.protected.length || Object.keys(n.overrides ?? {}).length || Object.keys(n.regions ?? {}).length) nodes[id] = { prot, overrides: n.overrides ?? {}, regions: n.regions ?? {}, module: Object.keys(n.overrides ?? {}).length || Object.keys(n.regions ?? {}).length ? n.module : null }
  }
  const surfaces = Object.fromEntries(Object.entries(c.surfaces).filter(([, s]) => s.origin === 'human'))
  return canonical({ nodes, surfaces } as any)
}

test('(b) no agent command changes what a person decided (every op kind, random works)', async () => {
  let tried = 0, applied = 0
  const rustCases: { content: WorkContent; ops: Op[]; origin: string; was: string }[] = []
  for (let seed = 20; seed <= 31; seed++) {
    const ws = works(seed, 80), R = rng(seed * 13), pick = <T,>(xs: T[]): T => xs[Math.floor(R() * xs.length)]!
    for (const c of ws.filter((_, i) => i % 3 === 2)) {
      const ids = Object.keys(c.nodes)
      if (!ids.length) continue
      const before = decided(c)
      for (let j = 0; j < 12; j++) {
        const id = pick(ids), n = c.nodes[id]!, m = reg.get(n.module)!.manifest, p = m.parameters.length ? pick(m.parameters) : undefined
        const other = pick(MODS.map(H))
        const ops: Op[] = [pick<Op>([
          ...(p ? [{ op: 'setParam', node: id, param: p.id, value: p.default } as Op] : []),
          { op: 'setSeed', node: id, seed: 7 }, { op: 'clearState', node: id },
          { op: 'captureState', node: id, state: { module: n.module, at_s: 1, value: { phase: 0.9 } } },
          { op: 'replaceModule', node: id, to: other, params: {} }, { op: 'replaceModule', node: id, to: n.module, params: {} },
          { op: 'setDomain', node: id, domain: 'audio' }, { op: 'setClock', rate_hz: 250, duration_s: 5 },
          { op: 'removeNode', id }, { op: 'setNodeMeta', node: id, label: 'agent' },
          { op: 'putSurface', surface: { id: pick(['s1', 's2']), title: 'mine', origin: 'human', controls: [] } } as Op,
          { op: 'removeSurface', id: pick(['s1', 's2']) },
          ...Object.keys(c.edges).slice(0, 1).map(e => ({ op: 'disconnect', id: e }) as Op),
        ])]
        tried++
        let next: WorkContent | null = null
        try { next = applyOps(c, ops, reg, 'ai:test').next } catch { /* refused */ }
        if (next) { applied++; assert.equal(decided(next), before, `agent ${JSON.stringify(ops)} changed a person's decision`) }
        if (rust && j % 3 === 0) rustCases.push({ content: c, ops, origin: 'ai:test', was: before })
      }
    }
  }
  assert.ok(applied > tried / 5, `${applied} of ${tried} agent commands applied (the rest refused)`)
  if (rust) {
    const res = (await rust.request({ cmd: 'apply_many', registry, cases: rustCases.map(x => ({ content: x.content, ops: x.ops, origin: x.origin, return_content: true })) })).results as any[]
    res.forEach((r, i) => { if (r.content) assert.equal(decided(r.content), rustCases[i]!.was, `Rust: agent ${JSON.stringify(rustCases[i]!.ops)}`) })
  }
})
