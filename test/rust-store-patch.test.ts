/**
 * The host's Rust store receives each new snapshot as a patch on the last one it holds (rust/renat-core
 * diff::patch, RustWorkStore.applyPatch) instead of the whole work. The content it gives the host must be
 * the TypeScript store's, key order included (JSON.stringify equal), after adds, removals, edits, clock
 * changes, undo/redo jumps, and a reopen; earlier snapshots it handed out must not change.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WorkStore } from '../src/core/store.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { applyPatch, RustWorkStore } from '../src/host/rust-store.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

test('applyPatch: map edits in place, removals, appended keys, whole fallback', () => {
  const base: any = { a: 1, nodes: { x: { v: 1 }, y: { v: 2 }, z: { v: 3 } }, edges: {} }
  const out: any = applyPatch(base, { top: { a: 2 }, maps: { nodes: { set: { y: { v: 9 }, w: { v: 4 } }, del: ['x'] } } })
  assert.equal(JSON.stringify(out), JSON.stringify({ a: 2, nodes: { y: { v: 9 }, z: { v: 3 }, w: { v: 4 } }, edges: {} }))
  assert.equal(out.nodes.z, base.nodes.z, 'unchanged entities are shared')
  assert.equal(JSON.stringify(base), JSON.stringify({ a: 1, nodes: { x: { v: 1 }, y: { v: 2 }, z: { v: 3 } }, edges: {} }), 'the base is not changed')
  assert.deepEqual(applyPatch(base, { whole: { b: 1 } as any }), { b: 1 })
})

test('Rust store through patches = TypeScript store, key order included', { skip: RustEngine.locate() === null && 'renat-engine not built' }, t => {
  const ts = WorkStore.create(tmp(t), 'w'), rs = RustWorkStore.create(tmp(t), 'w')
  t.after(() => { ts.close(); rs.close() })
  const H = ts.registry.native('renat.prim.oscillator').manifest.module.hash
  let k = 0, seed = 7
  const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296 }
  const both = (ops: Op[]) => {
    const a = ts.commit({ commandId: `c${k}`, expectedRevision: ts.current.head.revision, expectedHash: ts.current.head.hash, origin: 'human', label: 'x', ops })
    const b = rs.commit({ commandId: `c${k++}`, expectedRevision: rs.current.head.revision, expectedHash: rs.current.head.hash, origin: 'human', label: 'x', ops })
    assert.equal(a.ok, b.ok)
  }
  const same = (what: string) => {
    assert.equal(rs.current.head.hash, ts.current.head.hash, what)
    assert.equal(JSON.stringify(rs.current.content), JSON.stringify(ts.current.content), `${what}: content and key order`)
  }
  both([{ op: 'pinModule', pin: ts.registry.pinOf(H) }])
  const handed: { hash: string; json: string; obj: unknown }[] = []
  const ids: string[] = []
  for (let i = 0; i < 160; i++) {
    const r = rnd()
    if (r < 0.35 || ids.length < 3) { const id = `n${i}`; ids.push(id); both([{ op: 'addNode', node: { id, module: H, label: id, params: { freq: 100 + i }, seed: 0, protected: [], state: null, at: { x: i, y: 0 } } }]) }
    else if (r < 0.55) { const id = ids.splice(Math.floor(rnd() * ids.length), 1)[0]!; both([{ op: 'removeNode', id }]) }
    else if (r < 0.75) both([{ op: 'setParam', node: ids[Math.floor(rnd() * ids.length)]!, param: 'freq', value: Math.round(rnd() * 1e6) / 1e3 }])
    else if (r < 0.8) both([{ op: 'setClock', rate_hz: 100, duration_s: 1 + Math.floor(rnd() * 20) }])
    else if (r < 0.9) { ts.undo('human'); rs.undo('human'); ids.length = 0; ids.push(...Object.keys(ts.current.content.nodes)) }
    else { ts.redo('human'); rs.redo('human'); ids.length = 0; ids.push(...Object.keys(ts.current.content.nodes)) }
    same(`step ${i}`)
    if (i % 20 === 0) { const c = rs.current; handed.push({ hash: c.head.hash, json: JSON.stringify(c.content), obj: c.content }) }
  }
  for (const h of handed) assert.equal(JSON.stringify(h.obj), h.json, 'a snapshot handed out earlier is unchanged')
  const dir = rs.dir
  rs.close()
  const re = RustWorkStore.open(dir); t.after(() => re.close())
  assert.equal(JSON.stringify(re.current.content), JSON.stringify(ts.current.content), 'after reopening')
})
