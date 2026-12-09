/**
 * The person/agent split on every POST route of the host: an agent token can never act as a person.
 * (1) every route that records an origin refuses an agent claiming "human" (403);
 * (2) every human-only decision refuses an agent whatever it claims (403 or a refused result);
 * and nothing changed in the work after all of it.
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { FragmentLibrary } from '../src/core/fragments.ts'
import { startServer } from '../src/host/server.ts'
import { Session } from '../src/host/session.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

test('agent token: no route lets it act as a person; human-only decisions are refused', async t => {
  const root = tmp(t)
  const s = Session.create(join(root, 'w'), 'http', 'HTTP')
  s.library = new FragmentLibrary(join(root, 'lib'))
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const h0 = s.store.current.head
  assert.ok(s.commit({ commandId: 'b', expectedRevision: h0.revision, expectedHash: h0.hash, origin: 'human', label: 'build', ops: [
    { op: 'pinModule', pin: s.store.registry.pinOf(H('oscillator')) }, { op: 'pinModule', pin: s.store.registry.pinOf(H('audio_out')) },
    { op: 'setClock', rate_hz: 100, duration_s: 1, audio_hz: 8000 },
    { op: 'addNode', node: { id: 'o', module: H('oscillator'), label: 'o', params: {}, seed: 0, protected: ['freq'], state: null, at: { x: 0, y: 0 } } },
    { op: 'addNode', node: { id: 'spk', module: H('audio_out'), label: 'spk', params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
  ] as Op[] }).ok)
  // things a person would later decide on: a waiting candidate, a tested tool, a library tool and fragment
  const h1 = s.store.current.head
  const pend = s.commit({ commandId: 'ai1', expectedRevision: h1.revision, expectedHash: h1.hash, origin: 'ai:x', label: 'x', ops: [{ op: 'setParam', node: 'o', param: 'freq', value: 3 }] }) as any
  assert.equal(pend.code, 'conflict-pending')
  const a = s.store.current.head.revision
  const h2 = s.store.current.head
  assert.ok(s.commit({ commandId: 'h2', expectedRevision: h2.revision, expectedHash: h2.hash, origin: 'human', label: 'amp', ops: [{ op: 'setParam', node: 'o', param: 'amp', value: 0.7 }] }).ok)
  const tool = (s.recordTool(a + 1, a + 1, 'amp tool', 'human') as any).tool
  const frag = s.saveFragment(['o'], 'osc') as any
  const { server, token, ready } = startServer(s, 0)
  const { url: base } = await ready
  t.after(() => { server.close(); s.close() })
  const ex = () => ({ revision: s.store.current.head.revision, hash: s.store.current.head.hash })
  const post = async (path: string, body: any) => {
    const r = await fetch(`${base}${path}`, { method: 'POST', headers: { 'x-renat-token': token, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: r.status, body: await r.json().catch(() => null) as any }
  }
  const before = { ...s.store.current.head }
  // (1) routes that record an origin: claiming "human" is refused
  const claim = { origin: 'human' }
  const asHuman: [string, any][] = [
    ['/api/commit', { ...claim, commandId: 'x1', expectedRevision: before.revision, expectedHash: before.hash, label: 'x', ops: [{ op: 'setParam', node: 'o', param: 'amp', value: 0.1 }] }],
    ['/api/preview', { ...claim, ops: [] }],
    ['/api/undo', claim], ['/api/redo', claim],
    ['/api/capture', { ...claim, node: 'o', at_s: 0.5, expected: ex() }],
    ['/api/tools', { ...claim, from: 1, to: 1, name: 'x' }],
    ['/api/layout', { ...claim, expected: ex() }],
    ['/api/captures', { ...claim, from_s: 0, to_s: 0.5 }],
    [`/api/fragments/${frag.id}/insert`, { ...claim, at: { x: 0, y: 0 }, expected: ex() }],
    [`/api/tools/${tool.id}/run`, { ...claim, bind: { $1: 'o' }, expected: ex() }],
    ['/api/versions', claim],
  ]
  for (const [path, body] of asHuman) assert.equal((await post(path, body)).status, 403, `${path}: an agent claiming "human" is refused`)
  // (2) human-only decisions: refused for an agent whatever it claims
  const lib = s.library.tools()
  const humanOnly: [string, any][] = [
    [`/api/pending/${pend.pending}/adopt`, { origin: 'ai:x', expected: ex() }],
    [`/api/pending/${pend.pending}/reject`, { origin: 'ai:x' }],
    ['/api/revert', { origin: 'ai:x', seq: 1, expected: ex() }],
    [`/api/proposals/p-none/apply`, { origin: 'ai:x', expected: ex() }],
    [`/api/tools/${tool.id}/register`, { origin: 'ai:x' }],
    [`/api/tools/${tool.id}/share`, { origin: 'ai:x' }],
    ...(lib[0] ? [[`/api/library/tools/${lib[0].id}/import`, { origin: 'ai:x' }] as [string, any]] : []),
  ]
  for (const [path, body] of humanOnly) {
    const r = await post(path, body)
    assert.ok(r.status === 403 || (r.status === 409 && r.body && r.body.ok === false), `${path}: refused for an agent (got ${r.status})`)
  }
  assert.equal(s.tools.get(tool.id)!.status, 'tested', 'the agent did not register the tool')
  assert.deepEqual(s.library.tools(), [], 'nor share it')
  assert.equal(s.store.pending().find(x => x.id === pend.pending)!.status, 'pending', 'nor resolve the candidate')
  assert.deepEqual(s.store.current.head, before, 'nothing in the work changed')
})
