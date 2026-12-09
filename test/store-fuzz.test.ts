/**
 * Store fuzz (R1: "zero unauthorized loss of protected or human edits"): seeded random mixes of human and
 * agent commands over a small work. After every command:
 *  - a refused or quarantined command leaves the head unchanged;
 *  - an agent command that went through changed no protected value, touched no pinned node, and broke no
 *    relation that held before it.
 * Every 40 steps: k undos then k redos return the same hash, and reopening the store gives the same head
 * and content. A person adopts some waiting candidates along the way.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { constraintHolds } from '../src/core/document.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op, WorkContent } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

function rng(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }

function violations(before: WorkContent, after: WorkContent, reg: any): string[] {
  const v: string[] = []
  for (const [id, n] of Object.entries(before.nodes)) {
    const m = after.nodes[id]
    if (n.pinned) {
      if (!m) { v.push(`pinned ${id} removed`); continue }
      if (JSON.stringify({ ...n, at: 0, label: 0 }) !== JSON.stringify({ ...m, at: 0, label: 0 }) || n.at.x !== m.at.x || n.at.y !== m.at.y || n.label !== m.label) v.push(`pinned ${id} changed`)
      const inE = (c: WorkContent) => JSON.stringify(Object.values(c.edges).filter(e => e.to.node === id || e.from.node === id).sort((a, b) => a.id.localeCompare(b.id)))
      if (inE(before) !== inE(after)) v.push(`pinned ${id} rewired`)
    }
    for (const p of n.protected) {
      if (!m) { v.push(`node ${id} with protected ${p} removed`); continue }
      if (JSON.stringify(n.params[p]) !== JSON.stringify(m.params[p])) v.push(`protected ${id}.${p} changed`)
      if (!m.protected.includes(p)) v.push(`protection ${id}.${p} removed`)
    }
    // a person's overrides and time ranges (only a human sets them) stay as they were
    for (const f of ['overrides', 'regions'] as const) if (Object.keys(n[f] ?? {}).length && JSON.stringify(n[f]) !== JSON.stringify(m?.[f])) v.push(`${f} of ${id} ${m ? 'changed' : 'removed with the node'}`)
  }
  for (const k of Object.values(before.constraints ?? {})) {
    if (!constraintHolds(before, k, reg)) continue
    const k2 = after.constraints?.[k.id]
    if (!k2) { v.push(`relation ${k.id} removed`); continue }
    if (!constraintHolds(after, k2, reg)) v.push(`relation ${k.id} broken`)
  }
  return v
}

// 4 seeds missed a defect that 40 found (removing a pinned node's neighbour); STORE_FUZZ_N for more
for (const seed of Array.from({ length: Number(process.env.STORE_FUZZ_N ?? 40) }, (_, i) => i + 1)) test(`store fuzz seed ${seed}: agents never take what a person protected; undo/redo and reopen are exact`, t => {
  const dir = tmp(t)
  let s = WorkStore.create(dir, 'fuzz')
  t.after(() => { try { s.close() } catch {} })
  const R = rng(seed)
  const pick = <T,>(xs: T[]): T => xs[Math.floor(R() * xs.length)]!
  const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
  const MODS = ['oscillator', 'math', 'filter']
  let n = 0, cid = 0
  const commit = (ops: Op[], origin: string) => { const h = s.current.head; return s.commitOrQuarantine({ commandId: `f${seed}-${cid++}`, expectedRevision: h.revision, expectedHash: h.hash, origin, label: 'fuzz', ops }) }
  assert.ok(commit(MODS.map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op), 'human').ok)
  const nums = (id: string) => { const m = s.registry.get(s.current.content.nodes[id]!.module)!.manifest; return m.parameters.filter(p => p.type === 'number') }
  const stats = { ok: 0, refused: 0, pending: 0, adopted: 0, human: 0, agent: 0 }
  for (let step = 0; step < 220; step++) {
    const c = s.current.content, ids = Object.keys(c.nodes)
    const human = R() < 0.55
    const origin = human ? 'human' : pick(['ai:fuzz', 'tool:fuzz'])
    let ops: Op[] = []
    const r = R()
    if (!ids.length || r < 0.12) {
      const m = pick(MODS), first = s.registry.get(H(m))!.manifest.parameters.find(x => x.type === 'number')!.id
      ops = [{ op: 'addNode', node: { id: `n${n++}`, module: H(m), label: m, params: {}, seed: 0, protected: human && R() < 0.3 ? [first] : [], state: null, at: { x: 0, y: 0 } } }]
    } else {
      const id = pick(ids), ps = nums(id), p = ps.length ? pick(ps) : null
      if (r < 0.45 && p) {
        const [lo, hi] = [p.range?.[0] ?? -10, p.range?.[1] ?? 10]
        ops = [{ op: 'setParam', node: id, param: p.id, value: +(Math.max(lo ?? -10, -1000) + R() * (Math.min(hi ?? 10, 1000) - Math.max(lo ?? -10, -1000))).toPrecision(4) }]
      } else if (r < 0.52 && p) ops = [{ op: 'setProtected', node: id, params: R() < 0.7 ? [p.id] : [] }]
      else if (r < 0.57) ops = [{ op: 'setPinned', node: id, pinned: R() < 0.6 }]
      else if (r < 0.64) ops = [{ op: 'removeNode', id }]
      else if (r < 0.72) ops = [{ op: 'setNodeMeta', node: id, at: { x: Math.round(R() * 900), y: Math.round(R() * 600) } }]
      else if (r < 0.82 && ids.length > 1) {
        const a = pick(ids), b = pick(ids.filter(x => x !== a))
        const ma = s.registry.get(c.nodes[a]!.module)!.manifest, mb = s.registry.get(c.nodes[b]!.module)!.manifest
        const out = ma.ports.find(x => x.direction === 'out'), inp = mb.ports.filter(x => x.direction === 'in')
        if (out && inp.length) ops = [{ op: 'connect', edge: { id: `e${cid}`, from: { node: a, port: out.id }, to: { node: b, port: pick(inp).id } } }]
      } else if (r < 0.87 && Object.keys(c.edges).length) ops = [{ op: 'disconnect', id: pick(Object.keys(c.edges)) }]
      else if (r < 0.93 && ids.length > 1 && p) {
        const b = pick(ids.filter(x => x !== id)), pb = nums(b)
        if (pb.length) ops = [{ op: 'putConstraint', constraint: { id: `k${cid}`, a: { node: id, param: p.id }, b: { node: b, param: pick(pb).id }, rel: 'order', tolerance: 0 } }]
      } else if (p) ops = [{ op: 'setOverride', node: id, param: p.id, mode: 'mul', amount: +(0.5 + R()).toFixed(2) }]
    }
    if (!ops.length) continue
    human ? stats.human++ : stats.agent++
    const before = structuredClone(s.current.content), head = { ...s.current.head }
    const res = commit(ops, origin)
    if (res.ok) {
      stats.ok++
      if (!human) assert.deepEqual(violations(before, s.current.content, s.registry), [], `seed ${seed} step ${step}: agent ${JSON.stringify(ops)}`)
    } else {
      res.code === 'conflict-pending' ? stats.pending++ : stats.refused++
      assert.deepEqual(s.current.head, head, `seed ${seed} step ${step}: a refused/waiting command left the head as it was`)
    }
    // undo / redo by a person or an agent: an agent only moves its own step, and never over a person's move
    if (R() < 0.12) {
      const who = R() < 0.5 ? 'human' : pick(['ai:fuzz', 'tool:fuzz']), kind = R() < 0.6 ? 'undo' : 'redo'
      const before = structuredClone(s.current.content), h0 = s.current.head.hash
      const mv = kind === 'undo' ? s.undo(who) : s.redo(who)
      if (mv.ok && who !== 'human') {
        const j = s.history().journal
        // the entry that last moved this step the other way (an undo for a redo, a redo for an undo), if any
        const prev = [...j.slice(0, -1)].reverse().find(e => kind === 'redo' ? e.kind === 'undo' && e.from === s.current.head.hash : e.kind === 'redo' && e.to === h0)
        if (prev) assert.equal(prev.origin, who, `seed ${seed} step ${step}: ${who} ${kind} over a move by ${prev.origin}`)
        // an undo/redo returns exactly to a state the history already had (its own step on top, nothing after
        // it): a relation that only held because of the agent's step may stop holding again; everything else stays
        assert.deepEqual(violations(before, s.current.content, s.registry).filter(x => !/^relation .* broken$/.test(x)), [], `seed ${seed} step ${step}: agent ${kind}`)
      }
    }
    // a person sometimes adopts the oldest waiting candidate (a human decision may override protection)
    if (human && R() < 0.15) {
      const pend = s.pending().filter(x => x.status === 'pending')
      if (pend.length) { const h = s.current.head; if (s.adoptPending(pend[0]!.id, 'human', { revision: h.revision, hash: h.hash }).ok) stats.adopted++ }
    }
    if (step % 40 === 39) {
      const h0 = s.current.head.hash
      const k = 1 + Math.floor(R() * 5)
      let done = 0
      for (let i = 0; i < k; i++) if (s.undo().ok) done++
      for (let i = 0; i < done; i++) assert.ok(s.redo().ok, 'redo after undo')
      assert.equal(s.current.head.hash, h0, `seed ${seed} step ${step}: ${done} undos + redos return the same content`)
      const head = { ...s.current.head }, content = JSON.stringify(s.current.content)
      s.close(); s = WorkStore.open(dir)
      assert.deepEqual(s.current.head, head, 'reopen: same head'); assert.equal(JSON.stringify(s.current.content), content, 'reopen: same content')
    }
  }
  console.log(`store-fuzz seed ${seed}: ${JSON.stringify(stats)}`)
  assert.ok(stats.agent > 50 && stats.ok > 60 && stats.pending > 3, `the fuzz exercised the paths: ${JSON.stringify(stats)}`)
})
