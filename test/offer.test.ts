/**
 * Offers (V2-IMPL-89): an AI change that must not land until the person adopts it. Checked as a commit would be
 * (an offer that could not apply is refused the same way), kept as a candidate the person can listen to, adopt or
 * reject; the work does not move. A person's own `offer` is an ordinary commit. TypeScript and Rust stores agree.
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { WorkStore } from '../src/core/store.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

function build(s: WorkStore): Op[] {
  const h = s.registry.native('renat.prim.oscillator').manifest.module.hash
  return [{ op: 'pinModule', pin: s.registry.pinOf(h) },
    { op: 'addNode', node: { id: 'o', module: h, label: 'o', params: { freq: 0.5, amp: 1 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }]
}

test('an AI offer is checked, kept as a candidate, not applied; the person adopts it; a person\'s offer is a commit', t => {
  const s = WorkStore.create(tmp(t), 'w')
  assert.ok(s.commit(cmd(s, build(s))).ok)
  const before = s.current.head
  const r = s.commitOrQuarantine({ ...cmd(s, [{ op: 'setParam', node: 'o', param: 'freq', value: 2 }], { origin: 'ai:renat', commandId: 'ai-offer-1', label: 'faster' }), offer: true, rationale: '빠르게 떨리도록' } as any) as any
  assert.equal(r.code, 'conflict-pending'); assert.equal(r.offered, true)
  assert.equal(r.reason.code, 'offered'); assert.equal(r.reason.message, '빠르게 떨리도록')
  assert.deepEqual(s.current.head, before, 'the work did not move')
  assert.equal(s.current.content.nodes['o']!.params['freq'], 0.5)
  // an offer that could not apply is refused like a commit (nothing kept)
  const bad = s.commitOrQuarantine({ ...cmd(s, [{ op: 'setParam', node: 'nope', param: 'freq', value: 2 }], { origin: 'ai:renat', commandId: 'ai-offer-2' }), offer: true } as any) as any
  assert.equal(bad.ok, false); assert.notEqual(bad.code, 'conflict-pending')
  assert.equal(s.pending().length, 1)
  // only the person adopts
  assert.equal(s.adoptPending(r.pending, 'ai:renat', s.current.head).ok, false)
  assert.ok(s.adoptPending(r.pending, 'human', s.current.head).ok)
  assert.equal(s.current.content.nodes['o']!.params['freq'], 2)
  // a person's offer flag means nothing: their edit is theirs
  assert.ok(s.commitOrQuarantine({ ...cmd(s, [{ op: 'setParam', node: 'o', param: 'amp', value: 0.5 }]), offer: true } as any).ok)
})

test('Rust store: the same offer, the same answers', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const eng = RustEngine.find()!
  t.after(() => eng.close())
  const ts = WorkStore.create(join(tmp(t), 'ts'), 'w', 'W')
  const registry: Record<string, unknown> = {}
  for (const e of ts.registry.list()) registry[e.manifest.module.hash] = { manifest: e.manifest, native: e.kind === 'native' }
  const rh = (await eng.request({ cmd: 'store_create', dir: join(tmp(t), 'rs'), workId: 'w', title: 'W', registry })).handle
  const rs = async (call: string, args: unknown = {}) => (await eng.request({ cmd: 'store', handle: rh, call, args })).result
  const c0 = cmd(ts, build(ts), { commandId: 'b' })
  assert.ok(ts.commit(c0).ok); assert.ok((await rs('commit', { cmd: c0 })).ok)
  const offer = { ...cmd(ts, [{ op: 'setParam', node: 'o', param: 'freq', value: 2 }], { origin: 'ai:renat', commandId: 'ai-offer-1', label: 'faster' }), offer: true, rationale: 'r' }
  const a = ts.commitOrQuarantine(offer as any) as any, b = await rs('commitOrQuarantine', { cmd: offer })
  assert.deepEqual([b.code, b.offered, b.pending, b.reason.code, b.reason.message, b.head.hash], [a.code, a.offered, a.pending, a.reason.code, a.reason.message, a.head.hash])
  const bad = { ...cmd(ts, [{ op: 'setParam', node: 'nope', param: 'freq', value: 2 }], { origin: 'ai:renat', commandId: 'ai-offer-2' }), offer: true }
  const x = ts.commitOrQuarantine(bad as any) as any, y = await rs('commitOrQuarantine', { cmd: bad })
  assert.deepEqual([y.ok, y.code], [x.ok, x.code])
  assert.equal((await rs('pending', { all: false })).length, 1)
})
