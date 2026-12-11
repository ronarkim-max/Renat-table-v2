/**
 * A continuous change (a drag: commits with the same coalesceKey and origin) keeps its middle steps as deltas in
 * the journal and writes a full snapshot every CHECKPOINT_STEPS steps (a recovery checkpoint) and at its end.
 * Undo/redo, crash recovery, every revision of the history and saved versions stay as before; old works (all
 * snapshots) open unchanged. The same for the TypeScript and the Rust store, and across them.
 */
import assert from 'node:assert/strict'
import { cpSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { CHECKPOINT_STEPS, WorkStore } from '../src/core/store.ts'
import { RustWorkStore } from '../src/host/rust-store.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

type AnyStore = WorkStore | RustWorkStore
const stores: [string, { create: (d: string) => AnyStore; open: (d: string) => AnyStore } | null][] = [
  ['TypeScript', { create: d => WorkStore.create(d, 'drag'), open: d => WorkStore.open(d) }],
  ['Rust', RustWorkStore.available() ? { create: d => RustWorkStore.create(d, 'drag'), open: d => RustWorkStore.open(d) } : null],
]
const snaps = (d: string) => readdirSync(join(d, 'snapshots')).length

function setup(s: AnyStore): void {
  const H = s.registry.native('renat.prim.oscillator').manifest.module.hash, h = s.current.head
  assert.ok(s.commit({ commandId: 'n', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'nodes', ops: [
    { op: 'pinModule', pin: s.registry.pinOf(H) } as Op,
    ...Array.from({ length: 40 }, (_, i) => ({ op: 'addNode', node: { id: `o${i}`, module: H, label: 'o', params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }) as Op)] }).ok)
}
function drag(s: AnyStore, steps: number, key = 'drag:o1.freq', first = 0): string[] {
  const hashes: string[] = []
  for (let i = 0; i < steps; i++) {
    const h = s.current.head
    const r = s.commit({ commandId: `${key}-${first + i}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'freq', coalesceKey: key, ops: [{ op: 'setParam', node: 'o1', param: 'freq', value: 100 + first + i }] })
    assert.ok(r.ok, (r as any).message); hashes.push(r.head.hash)
  }
  return hashes
}

for (const [name, mk] of stores) {
  test(`${name} store: a 100-step drag writes checkpoints, not 100 snapshots; undo, redo and every revision as before`, { skip: !mk && 'renat-engine not built' }, t => {
    const d = join(tmp(t), 'w'), s = mk!.create(d)
    setup(s)
    const before = snaps(d), start = s.current.head
    const hs = drag(s, 100)
    const during = snaps(d) - before
    assert.ok(during <= Math.ceil(100 / CHECKPOINT_STEPS) + 1, `${during} snapshots for 100 steps`)
    // one undo step for the drag
    assert.equal(s.history().undo.length, 2)
    // the end of the drag is written when anything else happens (here: undo)
    assert.ok(s.undo().ok); assert.equal(s.current.head.hash, start.hash)
    assert.ok(s.redo().ok); assert.equal(s.current.head.hash, hs.at(-1))
    assert.equal(s.current.content.nodes['o1']!.params['freq'], 199)
    // a revision in the middle of the drag (no snapshot of its own) is rebuilt from the journal
    const mid = s.history().journal.find(e => e.to === hs[50])!
    assert.ok(mid && (mid as any).delta, 'step 51 is a delta step')
    s.close()
    const s2 = mk!.open(d); t.after(() => s2.close())
    assert.equal(s2.current.head.hash, hs.at(-1))
    assert.equal(s2.load(hs[50]!).nodes['o1']!.params['freq'], 150)
  })

  test(`${name} store: stopped in the middle of a drag (no close), the work opens at its last step and writes it later`, { skip: !mk && 'renat-engine not built' }, t => {
    const d = join(tmp(t), 'w'), s = mk!.create(d)
    setup(s)
    const hs = drag(s, 45)
    // a crash in the middle of the drag: the files as they are on disk now (no close), its lock left behind
    const c = join(tmp(t), 'crashed'); cpSync(d, c, { recursive: true }); rmSync(join(c, 'work.lock'), { force: true })
    s.close()
    const s2 = mk!.open(c)
    t.after(() => s2.close())
    assert.equal(s2.current.head.hash, hs.at(-1))
    assert.equal(s2.current.content.nodes['o1']!.params['freq'], 144)
    const n = snaps(c)
    const h = s2.current.head
    assert.ok(s2.commit({ commandId: 'after', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'other', ops: [{ op: 'setParam', node: 'o2', param: 'freq', value: 5 }] }).ok)
    assert.equal(snaps(c), n + 2, 'the drag\'s last state, then the new one')
  })

  test(`${name} store: a saved version in the middle of a drag stands on its own snapshot`, { skip: !mk && 'renat-engine not built' }, t => {
    const d = join(tmp(t), 'w'), s = mk!.create(d); t.after(() => s.close())
    setup(s)
    const hs = drag(s, 10)
    const n = snaps(d)
    s.saveVersion('mid-drag', 'human')
    assert.equal(snaps(d), n + 1)
    drag(s, 10, 'drag:o1.freq', 10)
    assert.equal(s.history().undo.length, 2, 'the version does not split the drag')
    assert.ok(hs.length)
  })
}

test('a drag written by one store opens in the other, every revision rebuilt the same', { skip: !RustWorkStore.available() && 'renat-engine not built' }, t => {
  for (const [w, r] of [[(d: string) => WorkStore.create(d, 'x'), (d: string) => RustWorkStore.open(d)], [(d: string) => RustWorkStore.create(d, 'x'), (d: string) => WorkStore.open(d)]] as const) {
    const d = join(tmp(t), `w${Math.random().toString(36).slice(2)}`), s = w(d)
    setup(s)
    const hs = drag(s, 70)
    s.close()
    const o = r(d)
    try {
      assert.equal(o.current.head.hash, hs.at(-1))
      assert.ok(o.undo().ok); assert.ok(o.redo().ok)
      assert.equal(o.current.head.hash, hs.at(-1))
    } finally { o.close() }
  }
})
