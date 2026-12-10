/**
 * Fixes from the independent review of 2026-12-10 (docs/reviews/2026-12-10-independent-review.md) that the
 * document-level properties (test/invariants.test.ts) do not cover:
 *  F3  a client cannot take the command ids the host makes for itself (adopt-, revert-, frag-...), so it cannot
 *      block a person's later adoption with "command-id-reused";
 *  F9  the launch link opens one browser once; the open page can ask for a fresh one; agents cannot;
 *  F11 a stop between an adoption's commit and its "resolve" record: on reopen the candidate is adopted, not
 *      pending again (TypeScript and Rust stores).
 */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { WorkStore } from '../src/core/store.ts'
import { RustWorkStore } from '../src/host/rust-store.ts'
import { startServer } from '../src/host/server.ts'
import { Session } from '../src/host/session.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

function build(s: WorkStore | RustWorkStore) {
  const h = s.registry.native('renat.prim.oscillator').manifest.module.hash
  const r = s.commit(cmd(s, [{ op: 'pinModule', pin: s.registry.pinOf(h) },
    { op: 'addNode', node: { id: 'o', module: h, label: 'o', params: { freq: 0.5, amp: 1 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'setProtected', node: 'o', params: ['freq'] }]))
  assert.ok(r.ok)
}

test('F3 + F9: reserved command ids; the launch link opens once; a fresh link only for the person', async t => {
  const s = Session.create(tmp(t), 'rf')
  build(s.store)
  const { server, token, ready } = startServer(s, 0)
  const { url: base, launch } = await ready
  t.after(() => { server.close(); s.close() })
  const head = () => s.store.current.head
  const agent = { 'x-renat-token': token, 'content-type': 'application/json' }
  // the agent proposes a conflict, then tries to take the adoption's command id first
  const r = await (await fetch(`${base}/api/commit`, { method: 'POST', headers: agent, body: JSON.stringify({ commandId: 'ai-1', expectedRevision: head().revision, expectedHash: head().hash, origin: 'ai:renat', label: 'x', ops: [{ op: 'setParam', node: 'o', param: 'freq', value: 3 }, { op: 'setParam', node: 'o', param: 'amp', value: 0.5 }] }) })).json() as any
  assert.equal(r.code, 'conflict-pending')
  for (const id of [`adopt-${r.pending}-1`, 'revert-1-2', 'frag-x-3', 'tool-a-1', 'apply-p1']) {
    const q = await fetch(`${base}/api/commit`, { method: 'POST', headers: agent, body: JSON.stringify({ commandId: id, expectedRevision: head().revision, expectedHash: head().hash, origin: 'ai:renat', label: 'squat', ops: [{ op: 'setTitle', title: 'T' }] }) })
    assert.equal(q.status, 400, id); assert.equal(((await q.json()) as any).code, 'invalid-command')
  }
  // the launch link: once
  const l = await fetch(launch, { redirect: 'manual' })
  assert.equal(l.status, 303)
  const cookie = l.headers.get('set-cookie')!.split(';')[0]!
  assert.equal((await fetch(launch, { redirect: 'manual' })).status, 401, 'a second use of the link is refused')
  const h = { cookie, 'x-renat-human': '1', 'content-type': 'application/json' }
  // the person adopts (their command id was not taken)
  const a = await fetch(`${base}/api/pending/${r.pending}/adopt`, { method: 'POST', headers: h, body: JSON.stringify({ expected: { revision: head().revision, hash: head().hash }, ops: [1] }) })
  assert.equal(a.status, 200)
  assert.equal(s.store.current.content.nodes['o']!.params['amp'], 0.5)
  // a fresh link: for the person, not for an agent; it works once
  assert.equal((await fetch(`${base}/api/launch`, { method: 'POST', headers: agent, body: '{}' })).status, 403)
  const fresh = await (await fetch(`${base}/api/launch`, { method: 'POST', headers: h, body: '{}' })).json() as any
  assert.equal((await fetch(base + fresh.launch, { redirect: 'manual' })).status, 303)
  assert.equal((await fetch(base + fresh.launch, { redirect: 'manual' })).status, 401)
})

const kinds: [string, (d: string) => WorkStore | RustWorkStore, (d: string) => WorkStore | RustWorkStore][] = [['TypeScript', d => WorkStore.create(d, 'w'), d => WorkStore.open(d)]]
if (RustWorkStore.available()) kinds.push(['Rust', d => RustWorkStore.create(d, 'w', 'W'), d => RustWorkStore.open(d)])
for (const [kind, make, open] of kinds) test(`F11 ${kind}: a stop before an adoption's "resolve" record — reopened, the candidate is adopted`, t => {
  const dir = tmp(t)
  const s = make(dir)
  build(s)
  const ops: Op[] = [{ op: 'setParam', node: 'o', param: 'freq', value: 3 }, { op: 'setParam', node: 'o', param: 'amp', value: 0.5 }]
  const q = s.commitOrQuarantine(cmd(s, ops, { origin: 'ai:renat', commandId: 'ai-x' })) as any
  assert.equal(q.code, 'conflict-pending')
  const h = s.current.head
  assert.ok(s.adoptPending(q.pending, 'human', { revision: h.revision, hash: h.hash }, [1]).ok)
  s.close()
  // drop the last line of pending.jsonl: as if the host stopped between the two writes
  const pp = join(dir, 'pending.jsonl'), lines = readFileSync(pp, 'utf8').trimEnd().split('\n')
  assert.match(lines.at(-1)!, /"resolve"/)
  writeFileSync(pp, lines.slice(0, -1).join('\n') + '\n')
  const s2 = open(dir)
  t.after(() => s2.close())
  const c = s2.pending(true).find(x => x.id === q.pending)!
  assert.equal(c.status, 'adopted')
  assert.deepEqual(c.resolved?.ops, [1])
  assert.equal(s2.pending().length, 0)
  assert.equal(s2.current.content.nodes['o']!.params['amp'], 0.5)
})
