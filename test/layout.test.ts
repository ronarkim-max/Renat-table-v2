/** Automatic placement: signal flow left to right, no overlaps, one undo step; a part stays where it is; pins hold. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WORKSPACE_SIZE as S } from '../src/core/layout.ts'
import { Session } from '../src/host/session.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

function work(t: any) {
  const s = Session.create(tmp(t), 'lay', 'Layout')
  t.after(() => s.close())
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
    ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
  const edge = (id: string, a: string, ap: string, b: string, bp: string, delay?: number): Op => ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp }, ...(delay ? { delay } : {}) } })
  const commit = (ops: Op[], origin = 'human') => { const h = s.store.current.head; return s.commit({ commandId: `c${h.revision}${origin}`, expectedRevision: h.revision, expectedHash: h.hash, origin, label: 'edit', ops }) }
  // everything at (0, 0), as a script or an agent leaves it: three voices into a mixer, a feedback echo, an output
  assert.ok(commit([...['oscillator', 'noise', 'math', 'mix', 'filter', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
    node('a', 'oscillator', {}, 'audio'), node('b', 'oscillator', {}, 'audio'), node('n', 'noise', {}, 'audio'), node('lp', 'filter', {}, 'audio'), edge('e0', 'n', 'out', 'lp', 'in'),
    node('m', 'mix', {}, 'audio'), edge('e1', 'a', 'out', 'm', 'in1'), edge('e2', 'b', 'out', 'm', 'in2'), edge('e3', 'lp', 'out', 'm', 'in3'),
    node('fb', 'math', { op: 'add' }, 'audio'), node('fg', 'math', { op: 'mul', b: 0.4 }, 'audio'), edge('f1', 'm', 'out', 'fb', 'a'), edge('f2', 'fb', 'out', 'fg', 'a'), edge('f3', 'fg', 'out', 'fb', 'b', 400),
    node('spk', 'audio_out'), edge('o', 'fb', 'out', 'spk', 'left'),
    node('lone', 'oscillator')]).ok)
  return { s, commit }
}
const at = (s: Session) => ({ revision: s.store.current.head.revision, hash: s.store.current.head.hash })
const box = (s: Session, id: string) => {
  const n = s.store.current.content.nodes[id]!, m = s.store.registry.get(n.module)!.manifest
  const ports = Math.max(m.ports.filter(p => p.direction === 'in').length, m.ports.filter(p => p.direction === 'out').length)
  return { x: n.at.x, y: n.at.y, w: S.w, h: Math.max(S.base, 10 + ports * S.perPort + 8) }
}

test('whole work: zero-delay edges point right, nothing overlaps, feedback is fine, one undo', t => {
  const { s } = work(t)
  const before = { ...s.store.current.head }
  const r = s.autoLayout(undefined, 'human', at(s))
  assert.ok(r.ok, JSON.stringify(r))
  assert.equal(s.store.current.head.revision, before.revision + 1, 'one command')
  const c = s.store.current.content
  for (const e of Object.values(c.edges)) if (!e.delay) assert.ok(c.nodes[e.from.node]!.at.x < c.nodes[e.to.node]!.at.x, `${e.id} points right`)
  const ids = Object.keys(c.nodes)
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    const p = box(s, ids[i]!), q = box(s, ids[j]!)
    assert.ok(p.x + p.w <= q.x || q.x + q.w <= p.x || p.y + p.h <= q.y || q.y + q.h <= p.y, `${ids[i]} and ${ids[j]} do not overlap`)
  }
  assert.deepEqual(['a', 'b', 'n', 'lone'].map(id => c.nodes[id]!.at.x), [S.x0, S.x0, S.x0, S.x0], 'sources in the first column')
  assert.ok(c.nodes['fg']!.at.x > c.nodes['fb']!.at.x, 'the feedback stage after the sum, its delayed return ignored')
  assert.equal((s.autoLayout(undefined, 'human', at(s)) as any).code, 'nothing-to-do', 'already in place')
  assert.ok(s.undo().ok)
  assert.equal(s.store.current.head.hash, before.hash, 'undo is a new revision with the earlier content')
  assert.ok(Object.values(s.store.current.content.nodes).every(n => n.at.x === 0 && n.at.y === 0))
})

test('a part is arranged where it is and the rest stays; an agent cannot move a pinned node', t => {
  const { s, commit } = work(t)
  assert.ok(s.autoLayout(undefined, 'human', at(s)).ok)
  assert.ok(commit([{ op: 'setNodeMeta', node: 'fb', at: { x: 900, y: 500 } }, { op: 'setNodeMeta', node: 'fg', at: { x: 700, y: 650 } }, { op: 'setNodeMeta', node: 'spk', at: { x: 650, y: 520 } }]).ok)
  const others = Object.fromEntries(Object.entries(s.store.current.content.nodes).filter(([id]) => !['fb', 'fg', 'spk'].includes(id)).map(([id, n]) => [id, n.at]))
  assert.ok(s.autoLayout(['fb', 'fg', 'spk'], 'human', at(s)).ok)
  const c = s.store.current.content
  assert.deepEqual(Object.fromEntries(Object.entries(c.nodes).filter(([id]) => !['fb', 'fg', 'spk'].includes(id)).map(([id, n]) => [id, n.at])), others, 'the rest did not move')
  assert.deepEqual(c.nodes['fb']!.at, { x: 650, y: 500 }, 'the part starts at its own top-left (650, 500)')
  assert.ok(c.nodes['spk']!.at.x > c.nodes['fb']!.at.x && c.nodes['fg']!.at.x > c.nodes['fb']!.at.x)
  // a pinned node is not moved by an agent's layout: the command waits for a person
  assert.ok(commit([{ op: 'setNodeMeta', node: 'a', at: { x: 0, y: 900 } }, { op: 'setPinned', node: 'a', pinned: true }]).ok)
  const h = { ...s.store.current.head }
  const ag = s.autoLayout(undefined, 'ai:tidy', at(s)) as any
  assert.equal(ag.ok, false); assert.equal(ag.code, 'conflict-pending')
  assert.deepEqual(s.store.current.head, h)
})
