/**
 * Override & Pin: an AI/tool command that conflicts with the work is kept as a conflict-pending candidate,
 * never applied and never dropped; only a human adopts (whole or chosen ops) or rejects it; it survives
 * reopen; protection and human edits are never lost without a human decision.
 */
import assert from 'node:assert/strict'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { WorkStore } from '../src/core/store.ts'
import { startServer } from '../src/host/server.ts'
import { Session } from '../src/host/session.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

function build(s: WorkStore | import("../src/host/rust-store.ts").RustWorkStore) {
  const osc = s.registry.native('renat.prim.oscillator')
  const h = osc.manifest.module.hash
  const r = s.commit(cmd(s, [
    { op: 'pinModule', pin: s.registry.pinOf(h) },
    { op: 'addNode', node: { id: 'o', module: h, label: 'o', params: { freq: 0.5, amp: 1 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'setProtected', node: 'o', params: ['freq'] },
  ]))
  assert.ok(r.ok)
}
const freq = (s: WorkStore) => s.current.content.nodes['o']!.params['freq']
const amp = (s: WorkStore) => s.current.content.nodes['o']!.params['amp']

test('a conflicting AI command becomes a candidate: head, protection and human edits unchanged', t => {
  const dir = tmp(t)
  const s = WorkStore.create(dir, 'p1')
  build(s)
  const before = s.current.head
  const ops: Op[] = [{ op: 'setParam', node: 'o', param: 'amp', value: 0.25 }, { op: 'setParam', node: 'o', param: 'freq', value: 3 }]
  const r = s.commitOrQuarantine(cmd(s, ops, { origin: 'ai:renat', commandId: 'ai-1', label: 'brighter' })) as any
  assert.equal(r.code, 'conflict-pending')
  assert.equal(r.reason.code, 'protected')
  assert.deepEqual(s.current.head, before, 'not a revision: other editors are not made stale')
  assert.equal(freq(s), 0.5); assert.equal(amp(s), 1)
  assert.deepEqual(s.current.content.nodes['o']!.protected, ['freq'])
  const [c] = s.pending()
  assert.equal(c!.id, r.pending); assert.equal(c!.origin, 'ai:renat'); assert.deepEqual(c!.ops, ops); assert.equal(c!.base.revision, before.revision)
  // re-delivery: same candidate, no duplicate; reused id with another payload is refused
  assert.equal((s.commitOrQuarantine(cmd(s, ops, { origin: 'ai:renat', commandId: 'ai-1', label: 'brighter' })) as any).pending, c!.id)
  assert.equal((s.commitOrQuarantine(cmd(s, ops.slice(0, 1), { origin: 'ai:renat', commandId: 'ai-1', label: 'brighter' })) as any).code, 'command-id-reused')
  assert.equal(s.pending().length, 1)
  // a stale AI command (human edited meanwhile) is a candidate too
  const stale = cmd(s, [{ op: 'setParam', node: 'o', param: 'amp', value: 0.9 }], { origin: 'ai:renat', commandId: 'ai-2' })
  assert.ok(s.commit(cmd(s, [{ op: 'setParam', node: 'o', param: 'amp', value: 0.7 }])).ok)
  assert.equal((s.commitOrQuarantine(stale) as any).reason.code, 'stale')
  assert.equal(amp(s), 0.7, 'the human edit stays')
  // AI asking to change protection: candidate, protection untouched
  assert.equal((s.commitOrQuarantine(cmd(s, [{ op: 'setProtected', node: 'o', params: [] }], { origin: 'ai:renat', commandId: 'ai-3' })) as any).reason.code, 'forbidden')
  assert.deepEqual(s.current.content.nodes['o']!.protected, ['freq'])
  // malformed commands and human commands are not quarantined
  assert.equal((s.commitOrQuarantine(cmd(s, [{ op: 'setParam', node: 'o', param: 'nope', value: 1 }], { origin: 'ai:renat', commandId: 'ai-4' })) as any).code, 'unknown-param')
  assert.equal((s.commitOrQuarantine(cmd(s, [{ op: 'setParam', node: 'o', param: 'freq', value: 2 }])) as any).code, 'protected')
  assert.equal(s.pending().length, 3)
  s.close()

  // reopen: candidates persist
  const s2 = WorkStore.open(dir)
  t.after(() => s2.close())
  assert.deepEqual(s2.pending().map(x => x.reason.code), ['protected', 'stale', 'forbidden'])
})

test('only a human resolves; partial adopt; a failed adopt leaves it pending; provenance; undo; reopen', t => {
  const dir = tmp(t)
  const s = WorkStore.create(dir, 'p2')
  build(s)
  const ops: Op[] = [{ op: 'setParam', node: 'o', param: 'amp', value: 0.25 }, { op: 'setParam', node: 'o', param: 'freq', value: 3 }]
  const id = (s.commitOrQuarantine(cmd(s, ops, { origin: 'ai:renat', commandId: 'ai-1', label: 'brighter' })) as any).pending as string
  const at = () => ({ revision: s.current.head.revision, hash: s.current.head.hash })

  assert.equal(s.adoptPending(id, 'ai:renat', at()).ok, false, 'an AI cannot adopt')
  assert.equal(s.rejectPending(id, 'tool:x').ok, false, 'a tool cannot reject')
  const whole = s.adoptPending(id, 'human', at()) as any
  assert.equal(whole.code, 'protected', 'adopting the protected op fails while it is protected')
  assert.equal(s.pending()[0]!.status, 'pending')
  assert.equal(freq(s), 0.5)
  assert.equal((s.adoptPending(id, 'human', at(), [5]) as any).code, 'invalid-command')

  const part = s.adoptPending(id, 'human', at(), [0])
  assert.ok(part.ok)
  assert.equal(amp(s), 0.25); assert.equal(freq(s), 0.5, 'the protected value is untouched')
  const e = s.history().journal.at(-1)!
  assert.equal(e.origin, 'human'); assert.deepEqual(e.adopts, { pending: id, proposer: 'ai:renat', ops: [0] })
  assert.equal(s.pending().length, 0)
  assert.equal(s.pending(true)[0]!.resolved!.revision, part.ok ? part.head.revision : -1)
  assert.equal((s.adoptPending(id, 'human', at(), [1]) as any).code, 'already-resolved')
  // the adoption is an ordinary human step: undoable by a human, not by the AI that proposed it
  assert.equal(s.undo('ai:renat').ok, false)
  assert.ok(s.undo('human').ok)
  assert.equal(amp(s), 1)

  const id2 = (s.commitOrQuarantine(cmd(s, [{ op: 'setParam', node: 'o', param: 'freq', value: 9 }], { origin: 'ai:renat', commandId: 'ai-2' })) as any).pending
  assert.ok(s.rejectPending(id2, 'human').ok)
  assert.equal(s.rejectPending(id2, 'human').ok, false)
  s.close()

  const s2 = WorkStore.open(dir)
  t.after(() => s2.close())
  assert.deepEqual(s2.pending(true).map(x => x.status), ['adopted', 'rejected'])
  assert.equal(s2.pending().length, 0)
})

test('a torn last line of pending.jsonl is cut off on reopen; earlier candidates survive', t => {
  const dir = tmp(t)
  const s = WorkStore.create(dir, 'p3')
  build(s)
  s.commitOrQuarantine(cmd(s, [{ op: 'setParam', node: 'o', param: 'freq', value: 3 }], { origin: 'ai:a', commandId: 'ai-1' }))
  s.close()
  appendFileSync(join(dir, 'pending.jsonl'), '{"kind":"pending","cand":{"id":"pc-tor')
  const s2 = WorkStore.open(dir)
  t.after(() => s2.close())
  assert.equal(s2.pending().length, 1)
  assert.ok(readFileSync(join(dir, 'pending.jsonl'), 'utf8').endsWith('\n'))
})

test('host API: agent conflict → 409 conflict-pending; agent cannot resolve; human adopts', async t => {
  const s = Session.create(tmp(t), 'p4')
  build(s.store)
  const { server, token, ready } = startServer(s, 0)
  const { url: base, launch } = await ready
  t.after(() => { server.close(); s.close() })
  const head = () => s.store.current.head
  const agent = { 'x-renat-token': token, 'content-type': 'application/json' }
  const body = JSON.stringify({ commandId: 'ai-http', expectedRevision: head().revision, expectedHash: head().hash, origin: 'ai:renat', label: 'x', ops: [{ op: 'setParam', node: 'o', param: 'freq', value: 3 }, { op: 'setParam', node: 'o', param: 'amp', value: 0.5 }] })
  const r = await fetch(`${base}/api/commit`, { method: 'POST', headers: agent, body })
  assert.equal(r.status, 409)
  const j = await r.json() as any
  assert.equal(j.code, 'conflict-pending')
  const list = await (await fetch(`${base}/api/pending`, { headers: agent })).json() as any[]
  assert.equal(list[0].id, j.pending)
  const exp = JSON.stringify({ expected: { revision: head().revision, hash: head().hash }, ops: [1] })
  assert.equal((await fetch(`${base}/api/pending/${j.pending}/adopt`, { method: 'POST', headers: agent, body: exp })).status, 403)
  assert.equal((await fetch(`${base}/api/pending/${j.pending}/reject`, { method: 'POST', headers: agent, body: '{}' })).status, 403)
  const l = await fetch(launch, { redirect: 'manual' })
  const cookie = l.headers.get('set-cookie')!.split(';')[0]!
  const h = { cookie, 'x-renat-human': '1', 'content-type': 'application/json' }
  const a = await fetch(`${base}/api/pending/${j.pending}/adopt`, { method: 'POST', headers: h, body: exp })
  assert.equal(a.status, 200)
  assert.equal(s.store.current.content.nodes['o']!.params['amp'], 0.5)
  assert.equal(s.store.current.content.nodes['o']!.params['freq'], 0.5)
  assert.equal(((await (await fetch(`${base}/api/work`, { headers: agent })).json()) as any).pending.length, 0)
})

test('the same conflict proposed again is suppressed; candidates whose target was removed are marked', t => {
  const dir = tmp(t)
  const s = WorkStore.create(dir, 'p5')
  build(s)
  const ops: Op[] = [{ op: 'setParam', node: 'o', param: 'freq', value: 3 }]
  const a = s.commitOrQuarantine(cmd(s, ops, { origin: 'ai:renat', commandId: 'ai-a', label: 'faster' })) as any
  const b = s.commitOrQuarantine(cmd(s, ops, { origin: 'ai:renat', commandId: 'ai-b', label: 'faster, again' })) as any
  assert.equal(b.code, 'conflict-pending'); assert.equal(b.duplicate, true); assert.equal(b.pending, a.pending)
  assert.equal(s.pending().length, 1, 'shown once')
  // another proposer with the same ops is a different candidate
  assert.notEqual((s.commitOrQuarantine(cmd(s, ops, { origin: 'ai:other', commandId: 'ai-c' })) as any).pending, a.pending)
  // after a rejection the same change may be proposed again (a new decision)
  assert.ok(s.rejectPending(a.pending, 'human').ok)
  const d = s.commitOrQuarantine(cmd(s, ops, { origin: 'ai:renat', commandId: 'ai-d' })) as any
  assert.notEqual(d.pending, a.pending); assert.equal(d.duplicate, undefined)
  // a candidate that also adds a node and wires it: not orphaned while its targets exist
  const add: Op[] = [
    { op: 'setParam', node: 'o', param: 'freq', value: 7 },
    { op: 'addNode', node: { id: 'n2', module: s.current.content.nodes['o']!.module, label: 'n2', params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'connect', edge: { id: 'e9', from: { node: 'n2', port: 'out' }, to: { node: 'o', port: 'freq_mod' } } },
  ]
  const e = (s.commitOrQuarantine(cmd(s, add, { origin: 'ai:renat', commandId: 'ai-e' })) as any).pending
  assert.equal(s.pending().find(c => c.id === e)!.orphaned, undefined)
  // the human removes the target node: the waiting candidates are marked, nothing else changes
  assert.ok(s.commit(cmd(s, [{ op: 'removeNode', id: 'o' }])).ok)
  const after = s.pending()
  assert.deepEqual(after.find(c => c.id === e)!.orphaned, [0, 2])
  assert.deepEqual(after.find(c => c.id === d.pending)!.orphaned, [0])
  assert.equal((s.adoptPending(e, 'human', { revision: s.current.head.revision, hash: s.current.head.hash }, [0]) as any).code, 'unknown-node')
  assert.equal(s.pending().length, 3, 'still waiting for an explicit decision')
  s.close()
  const s2 = WorkStore.open(dir)
  t.after(() => s2.close())
  const b2 = s2.commitOrQuarantine(cmd(s2, ops, { origin: 'ai:renat', commandId: 'ai-f' })) as any
  assert.equal(b2.code, 'unknown-node', 'after the node is gone the command is malformed, not a conflict')
})

test('partial adoption: an op that relies on another op of the candidate is refused with that op named (suggest only, V1 D6)', t => {
  const s = WorkStore.create(tmp(t), 'p6')
  t.after(() => s.close())
  build(s)
  const mod = s.current.content.nodes['o']!.module
  const ops: Op[] = [
    { op: 'setParam', node: 'o', param: 'freq', value: 9 }, // protected → the whole command conflicts
    { op: 'addNode', node: { id: 'lfo', module: mod, label: 'lfo', params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'connect', edge: { id: 'm1', from: { node: 'lfo', port: 'out' }, to: { node: 'o', port: 'freq_mod' } } },
    { op: 'setParam', node: 'o', param: 'amp', value: 0.2 },
  ]
  const id = (s.commitOrQuarantine(cmd(s, ops, { origin: 'ai:renat', commandId: 'ai-dep' })) as any).pending
  assert.deepEqual(s.pending()[0]!.needs, { 2: [1] })
  const at = () => ({ revision: s.current.head.revision, hash: s.current.head.hash })
  const r = s.adoptPending(id, 'human', at(), [2, 3]) as any
  assert.equal(r.code, 'needs-ops'); assert.deepEqual(r.needs, [1])
  assert.equal(s.current.content.nodes['lfo'], undefined, 'nothing added silently')
  assert.ok(s.adoptPending(id, 'human', at(), [1, 2, 3]).ok)
  assert.ok(s.current.content.edges['m1']); assert.equal(s.current.content.nodes['o']!.params['freq'], 0.5)
})

test('Structural Pin: an AI cannot change a pinned node or its connections; it becomes a candidate; a human can', t => {
  const s = WorkStore.create(tmp(t), 'p7')
  t.after(() => s.close())
  build(s)
  const mod = s.current.content.nodes['o']!.module
  assert.ok(s.commit(cmd(s, [
    { op: 'addNode', node: { id: 'q', module: mod, label: 'q', params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'connect', edge: { id: 'e1', from: { node: 'q', port: 'out' }, to: { node: 'o', port: 'freq_mod' } } },
  ])).ok)
  assert.equal((s.commitOrQuarantine(cmd(s, [{ op: 'setPinned', node: 'o', pinned: true }], { origin: 'ai:renat', commandId: 'ai-pin' })) as any).reason.code, 'forbidden', 'an AI cannot pin')
  assert.ok(s.commit(cmd(s, [{ op: 'setPinned', node: 'o', pinned: true }])).ok)
  const before = s.current.head.hash
  const tries: [string, Op][] = [
    ['amp', { op: 'setParam', node: 'o', param: 'amp', value: 0.3 }],
    ['move', { op: 'setNodeMeta', node: 'o', at: { x: 9, y: 9 } }],
    ['unwire', { op: 'disconnect', id: 'e1' }],
    ['remove', { op: 'removeNode', id: 'o' }],
    // removing a neighbour drops its connection to the pinned node (found by the store fuzz, seeds 15/22/24/33)
    ['remove-neighbour', { op: 'removeNode', id: 'q' }],
    ['unpin', { op: 'setPinned', node: 'o', pinned: false }],
  ]
  for (const [name, op] of tries) {
    const r = s.commitOrQuarantine(cmd(s, [op], { origin: 'ai:renat', commandId: `ai-${name}` })) as any
    assert.equal(r.code, 'conflict-pending', name)
    assert.ok(['pinned', 'forbidden'].includes(r.reason.code), `${name}: ${r.reason.code}`)
  }
  // wiring into a pinned node from outside is a change of its connections too
  const r = s.commitOrQuarantine(cmd(s, [{ op: 'disconnect', id: 'e1' }, { op: 'connect', edge: { id: 'e2', from: { node: 'q', port: 'out' }, to: { node: 'o', port: 'freq_mod' } } }], { origin: 'ai:renat', commandId: 'ai-rewire' })) as any
  assert.equal(r.reason.code, 'pinned')
  assert.equal(s.current.head.hash, before, 'the pinned node and its connections are untouched')
  // the other node stays free for the AI
  assert.ok(s.commitOrQuarantine(cmd(s, [{ op: 'setParam', node: 'q', param: 'amp', value: 0.2 }], { origin: 'ai:renat', commandId: 'ai-q' })).ok)
  // a human may change it, and adopt a candidate
  assert.ok(s.commit(cmd(s, [{ op: 'setParam', node: 'o', param: 'amp', value: 0.9 }])).ok)
  const amp = s.pending().find(c => c.commandId === 'ai-amp')!
  assert.ok(s.adoptPending(amp.id, 'human', { revision: s.current.head.revision, hash: s.current.head.hash }).ok)
  assert.equal(s.current.content.nodes['o']!.params['amp'], 0.3)
  assert.equal(s.current.content.nodes['o']!.pinned, true)
})

test('undo/redo: an AI cannot redo a step a person undid, nor undo a step a person redid; its own moves stay its own; survives reopen', t => {
  const dir = tmp(t)
  let s = WorkStore.create(dir, 'ur')
  build(s)
  const amp = () => s.current.content.nodes['o']!.params['amp']
  const ai = (commandId: string, value: number) => s.commit(cmd(s, [{ op: 'setParam', node: 'o', param: 'amp', value }], { origin: 'ai:renat', commandId }))
  assert.ok(ai('a1', 0.3).ok)
  // its own step, nobody else moved it: the AI may take it back and put it again
  assert.ok(s.undo('ai:renat').ok); assert.ok(s.redo('ai:renat').ok); assert.equal(amp(), 0.3)
  // a person undoes it: the AI cannot put it back (found 2026-12-10: it could, and the person's undo was lost)
  assert.ok(s.undo('human').ok)
  const before = amp()
  const r = s.redo('ai:renat') as any
  assert.equal(r.ok, false); assert.equal(r.code, 'forbidden'); assert.equal(amp(), before)
  // reopen: the history remembers who undid it
  s.close(); s = WorkStore.open(dir)
  assert.equal((s.redo('ai:renat') as any).code, 'forbidden')
  // the person redoes it: the AI cannot take it back now either
  assert.ok(s.redo('human').ok); assert.equal(amp(), 0.3)
  assert.equal((s.undo('ai:renat') as any).code, 'forbidden')
  assert.equal(amp(), 0.3)
  assert.ok(s.undo('human').ok, 'a person still can')
  s.close()
})

test('an AI cannot remove a node that carries a person\'s overrides or time ranges (found 2026-12-10: it could, and they were lost)', t => {
  const s = WorkStore.create(tmp(t), 'ov'); t.after(() => s.close())
  const H = s.registry.native('renat.prim.oscillator').manifest.module.hash
  const add = (id: string): Op => ({ op: 'addNode', node: { id, module: H, label: id, params: { freq: 2 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  assert.ok(s.commit(cmd(s, [{ op: 'pinModule', pin: s.registry.pinOf(H) }, add('a'), add('b'), add('c'),
    { op: 'setOverride', node: 'a', param: 'freq', mode: 'mul', amount: 2 },
    { op: 'setRegions', node: 'b', param: 'amp', regions: [{ from_s: 0, to_s: 1, mode: 'set', amount: 0.2 }] }])).ok)
  const head = s.current.head.hash
  for (const id of ['a', 'b']) {
    const r = s.commitOrQuarantine(cmd(s, [{ op: 'removeNode', id }], { origin: 'ai:renat', commandId: `ai-rm-${id}` })) as any
    assert.equal(r.code, 'conflict-pending', id); assert.equal(r.reason.code, 'protected', id)
  }
  assert.equal(s.current.head.hash, head, 'overrides and time ranges kept')
  assert.ok(s.commitOrQuarantine(cmd(s, [{ op: 'removeNode', id: 'c' }], { origin: 'ai:renat', commandId: 'ai-rm-c' })).ok, 'a plain node stays the AI\'s to remove')
  assert.ok(s.commit(cmd(s, [{ op: 'removeNode', id: 'a' }])).ok, 'a person can')
})
