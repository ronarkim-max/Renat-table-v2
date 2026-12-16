/**
 * The Rust work core's applyOps (rust/renat-core document.rs) = the TypeScript one (src/core/document.ts):
 * seeded random command sequences by a person and by agents, with every op kind and many invalid ones
 * (unknown nodes, protected values, pinned nodes, bad clocks, cycles, unit mismatches, bad regions...),
 * each answered by both: the next work's hash and the changed keys, or the same error code, message and
 * place. The work goes on with the TypeScript result. Skipped when the Rust engine is not built.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyOps, contentHash, emptyWork, OpError, validate } from '../src/core/document.ts'
import { Registry } from '../src/core/registry.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import type { Op, WorkContent } from '../src/core/types.ts'

function rng(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }

test('Rust applyOps and validate = TypeScript on random person/agent command sequences (valid and invalid) and damaged works', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const eng = RustEngine.find()!
  t.after(() => eng.close())
  const reg = new Registry(null)
  const registry: Record<string, { manifest: unknown; native: boolean }> = {}
  for (const e of reg.list()) registry[e.manifest.module.hash] = { manifest: e.manifest, native: e.kind === 'native' }
  const natives = reg.list().filter(e => e.kind === 'native')
  const SEEDS = Number(process.env.RUST_DOC_SEEDS ?? 24), STEPS = 120
  const stats = { cases: 0, ok: 0, errors: new Map<string, number>(), validated: 0, invalidWorks: 0 }
  for (let seed = 1; seed <= SEEDS; seed++) {
    const R = rng(seed)
    const pick = <T,>(xs: T[]): T => xs[Math.floor(R() * xs.length)]!
    // most modules pinned at the start (some left for pinModule to do)
    let c: WorkContent = applyOps(emptyWork('w'), natives.filter(() => R() < 0.8).map(e => ({ op: 'pinModule', pin: reg.pinOf(e.manifest.module.hash) }) as Op), reg, 'human').next
    let n = 0, k = 0
    const cases: { content: WorkContent; ops: Op[]; origin: string; ts: any }[] = []
    for (let step = 0; step < STEPS; step++) {
      const ids = Object.keys(c.nodes), origin = R() < 0.6 ? 'human' : pick(['ai:x', 'tool:y'])
      const someNode = () => (ids.length && R() < 0.95 ? pick(ids) : pick(['ghost', 'n999', 'undefined']))
      const entry = (id: string) => reg.get(c.nodes[id]?.module ?? '')
      const someParam = (id: string) => { const m = entry(id)?.manifest; return m && m.parameters.length && R() < 0.9 ? pick(m.parameters) : { id: pick(['nope', 'freq']), type: 'number' } as any }
      const val = (p: any) => {
        const r = R()
        if (r < 0.1) return pick([null, 'x', true, -1e9, 1e300, 0.5, 2 ** 53, 1.5])
        if (p.type === 'enum') return pick([...(p.choices ?? []), 'bogus'])
        if (p.type === 'boolean') return R() < 0.5
        if (p.type === 'string') return pick(['', 'p', 'p + n * 0.1', '0 1 2'])
        const lo = p.range?.[0] ?? -10, hi = p.range?.[1] ?? 10
        const v = Math.max(lo, -1000) + R() * (Math.min(hi, 1000) - Math.max(lo, -1000))
        return p.type === 'integer' ? Math.round(v) : +v.toPrecision(5)
      }
      let ops: Op[]
      const r = R()
      if (r < 0.06 || !Object.keys(c.modules).length) {
        const e = pick(natives)
        ops = [{ op: 'pinModule', pin: R() < 0.9 ? reg.pinOf(e.manifest.module.hash) : { ...reg.pinOf(e.manifest.module.hash), version: '9.9.9' } } as Op]
      } else if (r < 0.26) {
        const e = pick(natives), m = e.manifest
        const params: Record<string, unknown> = {}
        for (const p of m.parameters) if (R() < 0.2) params[p.id] = val(p)
        if (R() < 0.05) params['zzz'] = 1
        const node: any = { id: R() < 0.95 ? `n${n++}` : pick(['9bad', '', 'x'.repeat(70)]), module: m.module.hash, label: R() < 0.97 ? m.module.id : 'L'.repeat(130), params, seed: R() < 0.97 ? Math.floor(R() * 100) : 1.5, protected: R() < 0.2 && m.parameters.length ? [pick(m.parameters).id] : [], state: null, at: { x: Math.round(R() * 500), y: R() < 0.98 ? 3 : null } }
        if (R() < 0.15 && m.capabilities.includes('signal.domain-polymorphic')) node.domain = pick(['audio', 'control', 'frame'])
        if (R() < 0.05) node.pinned = pick([true, false])
        ops = [{ op: 'addNode', node } as Op]
      } else if (r < 0.4) {
        const id = someNode(), p = someParam(id)
        ops = [{ op: 'setParam', node: id, param: p.id, value: val(p) } as Op]
      } else if (r < 0.46) {
        const id = someNode(), p = someParam(id)
        ops = [{ op: 'setProtected', node: id, params: R() < 0.8 ? (R() < 0.4 ? [p.id, '@state'] : [p.id]) : R() < 0.4 ? ['@state'] : [] } as Op]
      } else if (r < 0.5) ops = [{ op: 'setPinned', node: someNode(), pinned: pick([true, false, true, 'yes']) } as Op]
      else if (r < 0.55) ops = [{ op: 'removeNode', id: someNode() } as Op]
      else if (r < 0.6) ops = [{ op: 'setNodeMeta', node: someNode(), ...(R() < 0.5 ? { label: pick(['a', 'é😂', 'L'.repeat(121)]) } : {}), ...(R() < 0.7 ? { at: { x: R() * 900 - 100, y: pick([R() * 600, 2.5, -2.5, 0.49999999999999994]) } } : {}) } as Op]
      else if (r < 0.72 && ids.length >= 1) {
        const a = pick(ids), b = pick(ids), ma = entry(a)?.manifest, mb = entry(b)?.manifest
        const outs = ma?.ports.filter(p => p.direction === 'out') ?? [], ins = mb?.ports.filter(p => p.direction === 'in') ?? []
        const edge: any = { id: R() < 0.97 ? `e${k++}` : '1bad', from: { node: a, port: outs.length && R() < 0.95 ? pick(outs).id : 'nope' }, to: { node: b, port: ins.length ? pick(ins).id : 'in' } }
        if (R() < 0.25) edge.delay = pick([1, 64, 0, 1.5, 10 ** 9])
        ops = [{ op: 'connect', edge } as Op]
      } else if (r < 0.77) ops = [{ op: 'disconnect', id: Object.keys(c.edges).length && R() < 0.9 ? pick(Object.keys(c.edges)) : 'e-none' } as Op]
      else if (r < 0.81) {
        const id = someNode(), p = someParam(id)
        ops = [R() < 0.7 ? { op: 'setOverride', node: id, param: p.id, ...(R() < 0.7 ? { mode: pick(['mul', 'add', 'pow']), amount: pick([2, -1, 0.5, null]) } : { mode: 'map', fn: pick(['map-linear/1', 'x']), points: pick([[[0, 0], [1, 2]], [[1, 0], [0, 1]], [[0, 0]]]) }) } as Op : { op: 'clearOverride', node: id, param: p.id } as Op]
      } else if (r < 0.86) {
        const id = someNode(), p = someParam(id)
        const reg1 = () => pick([{ from_s: 0, to_s: 1, mode: 'set', amount: 2 }, { from_s: 0.5, to_s: 2, mode: 'ramp', amount: 1, to: 3, ...(R() < 0.5 ? { curve: pick(['exp', 'smooth', 'linear', 'zig']) } : {}) },
          { from_s: 1, to_s: 0.5, mode: 'set', amount: 1 }, { from_s: 0, to_s: 1, mode: 'ramp', amount: 0, to: 1, curve: 'exp' }, { from_s: 0, to_s: 1, mode: 'mul', amount: 2, curve: 'smooth' }, { from_s: 0, to_s: 1, mode: 'ramp', amount: 1 }])
        ops = [{ op: 'setRegions', node: id, param: p.id, regions: R() < 0.2 ? [] : [reg1(), ...(R() < 0.3 ? [reg1()] : [])] } as Op]
      } else if (r < 0.9 && ids.length) {
        const a = pick(ids), b = pick(ids), pa = someParam(a), pb = someParam(b)
        ops = [R() < 0.8 ? { op: 'putConstraint', constraint: { id: R() < 0.95 ? `k${k++}` : '9k', a: { node: a, param: pa.id }, b: { node: b, param: pb.id }, rel: pick(['ratio', 'offset', 'order', 'more']), ...(R() < 0.9 ? { value: pick([1, 2, 0.5, -3]) } : {}), ...(R() < 0.2 ? { tolerance: pick([0, 0.1, -1]) } : {}) } } as Op
          : { op: 'removeConstraint', id: Object.keys(c.constraints ?? {}).length && R() < 0.8 ? pick(Object.keys(c.constraints!)) : 'k-none' } as Op]
      } else if (r < 0.92) ops = [{ op: 'setSeed', node: someNode(), seed: pick([1, 42, 1.5, -7]) } as Op]
      else if (r < 0.94) ops = [{ op: 'setClock', rate_hz: pick([100, 200, 0, 50000, 1000]), duration_s: pick([1, 8, 4000, 0.5, 3000]), ...(R() < 0.5 ? { audio_hz: pick([48000, 44100, 1000, 48000.5]) } : {}), ...(R() < 0.2 ? { frame_hz: pick([60, 0, 2000]) } : {}) } as Op]
      else if (r < 0.95) ops = [{ op: 'setTitle', title: pick(['t', 'T'.repeat(201), 'é']) } as Op]
      else if (r < 0.958) ops = [{ op: 'clearState', node: someNode() } as Op]
      else if (r < 0.97) { const id = someNode(); ops = [{ op: 'captureState', node: id, state: { module: R() < 0.85 ? c.nodes[id]?.module : 'other', at_s: pick([0.5, -1, 2]), value: { phase: R(), buf: [1, 2.5, -0] } } } as Op] }
      else if (r < 0.975) {
        const id = someNode(), e = entry(id)
        const others = natives.filter(x => x.manifest.module.id === e?.manifest.module.id || R() < 0.1)
        const to = others.length ? pick(others).manifest.module.hash : 'none'
        ops = [{ op: 'replaceModule', node: id, to, params: { ...(c.nodes[id]?.params ?? {}) } } as Op]
      } else if (r < 0.985) ops = [{ op: 'setDomain', node: someNode(), domain: pick(['audio', 'control', 'frame']) } as Op]
      else if (r < 0.993 && ids.length) {
        const id = pick(ids), p = someParam(id)
        ops = [{ op: 'putSurface', surface: { id: pick(['s1', 's2', '9s']), title: 'S', controls: [pick([{ kind: 'slider', id: 'c', bind: { node: id, param: p.id } }, { kind: 'toggle', id: 'c', bind: { node: id, param: p.id } },
          { kind: 'scope', id: 'c', bind: { node: id, port: 'out' } }, { kind: 'dial', id: 'c', bind: { node: id, param: p.id } }, { kind: 'xy', id: 'c', x: { node: id, param: p.id }, y: { node: 'ghost', param: 'a' } },
          // V2-IMPL-92: meaning handles and plans across nodes (good, bad bounds, an empty one, a ghost node)
          { kind: 'macro', id: 'c', bind: [{ node: id, param: p.id, from: 0, to: 1 }] }, { kind: 'macro', id: 'c', bind: [{ node: id, param: p.id, from: 0, to: null }] }, { kind: 'macro', id: 'c', bind: [] },
          { kind: 'plane', id: 'c', width: { node: id, param: p.id }, depth: { node: id, param: p.id }, points: [{ x: { node: id, param: p.id }, y: { node: 'ghost', param: 'a' } }] },
          { kind: 'plane', id: 'c', width: { node: id, param: p.id }, depth: { node: id, param: p.id }, points: [] }])] } } as Op]
      } else if (r < 0.996) ops = [{ op: 'removeSurface', id: pick(['s1', 's2']) } as Op]
      else if (r < 0.998) ops = [{ op: 'unpinModule', hash: pick(Object.keys(c.modules)) } as Op]
      else ops = [{ op: 'teleport' } as unknown as Op]
      // sometimes two ops in one command (the second may fail after the first succeeded)
      if (R() < 0.1 && ids.length) ops.push({ op: 'setSeed', node: pick(ids), seed: 3 } as Op)
      // sometimes a person captures a state and protects it first (what the later ops may try to drop)
      if (R() < 0.08 && ids.length) {
        const id = pick(ids), n = c.nodes[id]!
        ops.unshift({ op: 'captureState', node: id, state: { module: n.module, at_s: 1, value: { phase: 0.5 } } } as Op, { op: 'setProtected', node: id, params: [...n.protected, '@state'] } as Op)
      }
      let ts: any
      try { const { next, changed } = applyOps(c, ops, reg, origin as any); ts = { hash: contentHash(next), changed: [...changed].sort(), next } }
      catch (e) { ts = { error: { code: (e as any).code, message: (e as Error).message, at: e instanceof OpError ? e.at ?? null : null } } }
      cases.push({ content: c, ops, origin, ts })
      if (ts.next) c = ts.next
    }
    // validate: every work on the way, and damaged copies (what a hand-edited or old file may hold)
    const works: WorkContent[] = []
    for (const x of cases.filter((_, i) => i % 4 === 0)) {
      works.push(x.content)
      const d: any = structuredClone(x.content), r2 = R()
      if (r2 < 0.2 && Object.keys(d.modules).length) delete d.modules[pick(Object.keys(d.modules))]
      else if (r2 < 0.4 && Object.keys(d.nodes).length) delete d.nodes[pick(Object.keys(d.nodes))]
      else if (r2 < 0.55 && Object.keys(d.nodes).length) { const n = d.nodes[pick(Object.keys(d.nodes))]; n.params = { ...n.params, [pick(['freq', 'zzz', 'q'])]: pick([-5, 'x', 1e9]) } }
      else if (r2 < 0.65) d.schema = 'renat.work/9'
      else if (r2 < 0.8 && Object.keys(d.nodes).length) d.nodes[pick(Object.keys(d.nodes))].module = 'f'.repeat(64)
      else if (r2 < 0.9 && Object.keys(d.edges).length) { const e = d.edges[pick(Object.keys(d.edges))]; e.delay = 0 }
      works.push(d)
    }
    const vres = (await eng.request({ cmd: 'apply_many', validate: true, registry, cases: works.map(content => ({ content })) })).results as any[]
    works.forEach((w, i) => {
      const v = validate(w, reg), norm = (xs: any[]) => xs.map(x => ({ code: x.code, message: x.message, at: x.at ?? null }))
      assert.deepEqual({ errors: norm(vres[i].errors), warnings: norm(vres[i].warnings) }, { errors: norm(v.errors), warnings: norm(v.warnings) }, `seed ${seed} validate ${i}`)
      stats.validated++; if (v.errors.length) stats.invalidWorks++
    })
    const res = (await eng.request({ cmd: 'apply_many', registry, cases: cases.map(x => ({ content: x.content, ops: x.ops, origin: x.origin })) })).results as any[]
    cases.forEach((x, i) => {
      const r = res[i]
      stats.cases++
      const where = `seed ${seed} step ${i} ${x.origin} ${JSON.stringify(x.ops).slice(0, 300)}`
      if (x.ts.error) {
        stats.errors.set(x.ts.error.code, (stats.errors.get(x.ts.error.code) ?? 0) + 1)
        assert.ok(r.error, `${where}: TypeScript refused (${x.ts.error.code}: ${x.ts.error.message}), Rust applied`)
        assert.deepEqual({ ...r.error, at: r.error.at ?? null }, x.ts.error, where)
      } else {
        stats.ok++
        assert.ok(!r.error, `${where}: Rust refused (${r.error?.code}: ${r.error?.message})`)
        assert.equal(r.hash, x.ts.hash, `${where}: next work`)
        assert.deepEqual([...r.changed].sort(), x.ts.changed, `${where}: changed keys`)
      }
    })
  }
  t.diagnostic(`cases ${stats.cases}, applied ${stats.ok}, refused by code: ${JSON.stringify(Object.fromEntries(stats.errors))}; validated ${stats.validated} works (${stats.invalidWorks} with errors)`)
  assert.ok(stats.ok > 500 && stats.errors.size >= 15, 'a broad spread of outcomes')
})
