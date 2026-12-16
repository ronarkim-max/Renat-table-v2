/**
 * Working together (V2-IMPL-76): a person and an agent on one work at once. Different parts: the agent's change made on
 * an earlier revision is carried onto the head; the same part: it waits for the person (conflict-pending), as before;
 * a layout move does not block a value change. The person interrupts: the agent's commands are refused until it reads
 * the new fence. Each side says what it attends to; both are kept and sent.
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { lowerAct, lowerActReady } from '../src/core/act.ts'
import { Session } from '../src/host/session.ts'
import { tmp } from './helpers.ts'

async function work(t: any) {
  const s = Session.create(join(tmp(t), 'w'), 'together', 'Together'); t.after(() => s.close())
  const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, `clock rate=100 duration=1 audio=8000
a = oscillator(freq=220, amp=0.3)
b = oscillator(freq=330, amp=0.3)
spk = audio_out(gain=0.5)
a.out -> spk.left
b.out -> spk.right`))
  assert.ok(low.ok)
  const h = s.store.current.head
  assert.ok(s.commit({ commandId: 'init', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'piece', ops: low.ops }).ok)
  return s
}
const set = (node: string, param: string, value: number) => [{ op: 'setParam', node, param, value }] as any

test('side by side: the agent changes one part while the person changes another; the same part waits for the person', async t => {
  const s = await work(t)
  const seen = s.store.current.head // the agent reads here
  const events: any[] = []; s.on('change', e => events.push(e))
  // the person turns a's pitch
  assert.ok(s.commit({ commandId: 'h1', ...s.store.current.head && { expectedRevision: s.store.current.head.revision, expectedHash: s.store.current.head.hash }, origin: 'human', label: 'a pitch', ops: set('a', 'freq', 247) }).ok)
  // the agent, from what it read, changes b: carried onto the head
  const r = s.commit({ commandId: 'g1', expectedRevision: seen.revision, expectedHash: seen.hash, origin: 'agent', label: 'b pitch', ops: set('b', 'freq', 370), rebase: true }) as any
  assert.ok(r.ok, JSON.stringify(r)); assert.equal(r.rebased, 1)
  assert.equal(s.store.current.content.nodes['a']!.params['freq'], 247)
  assert.equal(s.store.current.content.nodes['b']!.params['freq'], 370)
  assert.equal(events.at(-1).rebased, 1)
  // the agent, still from the old read, changes a's pitch too: the same part the person changed — it waits for them
  const q = s.commit({ commandId: 'g2', expectedRevision: seen.revision, expectedHash: seen.hash, origin: 'agent', label: 'a pitch too', ops: set('a', 'freq', 200), rebase: true }) as any
  assert.equal(q.ok, false); assert.equal(q.code, 'conflict-pending')
  assert.equal(s.store.current.content.nodes['a']!.params['freq'], 247, 'the person\'s change stands')
  // without asking for it, a stale agent command waits for the person as before (no silent carry-over)
  const w = s.commit({ commandId: 'g3', expectedRevision: seen.revision, expectedHash: seen.hash, origin: 'agent', label: 'b amp', ops: set('b', 'amp', 0.2) }) as any
  assert.equal(w.code, 'conflict-pending')
})

test('a layout move does not stand in the way of a value change on the same node; a whole-node change does', async t => {
  const s = await work(t)
  const seen = s.store.current.head
  const cur = () => ({ expectedRevision: s.store.current.head.revision, expectedHash: s.store.current.head.hash })
  assert.ok(s.commit({ commandId: 'h-move', ...cur(), origin: 'human', label: 'move b', ops: [{ op: 'setNodeMeta', node: 'b', at: { x: 300, y: 40 } } as any] }).ok)
  const r = s.commit({ commandId: 'g-amp', expectedRevision: seen.revision, expectedHash: seen.hash, origin: 'agent', label: 'b amp', ops: set('b', 'amp', 0.1), rebase: true }) as any
  assert.ok(r.ok && r.rebased === 1, JSON.stringify(r))
  const seen2 = s.store.current.head
  assert.ok(s.commit({ commandId: 'h-del', ...cur(), origin: 'human', label: 'remove b', ops: [{ op: 'removeNode', id: 'b' } as any] }).ok)
  const q = s.commit({ commandId: 'g-amp2', expectedRevision: seen2.revision, expectedHash: seen2.hash, origin: 'agent', label: 'b amp', ops: set('b', 'amp', 0.15), rebase: true }) as any
  assert.equal(q.ok, false, 'b is gone: not carried over')
})

test('the person interrupts: the agent\'s commands are refused until it reads the new fence; attention is shared', async t => {
  const s = await work(t)
  const sent: any[] = []; s.on('presence', e => sent.push(['presence', e])); s.on('interrupt', e => sent.push(['interrupt', e]))
  const cur = () => ({ expectedRevision: s.store.current.head.revision, expectedHash: s.store.current.head.hash })
  s.attend('agent', { nodes: ['b'], say: 'b를 조금 더 밝게 해 볼게요', doing: 'trying' })
  s.attend('human', { nodes: ['a'], point: [0.1, 0, 0.2] })
  const at = s.attention()
  assert.deepEqual([at.agent?.nodes, at.human?.nodes, at.fence], [['b'], ['a'], 0])
  assert.ok(s.commit({ commandId: 'g0', ...cur(), origin: 'agent', label: 'b', ops: set('b', 'amp', 0.25) }).ok, 'no interruption yet: no fence needed')
  const { fence } = s.interrupt('그만')
  assert.equal(fence, 1); assert.equal(s.attention().agent, null, 'the agent\'s attention is cleared')
  const r = s.commit({ commandId: 'g1', ...cur(), origin: 'agent', label: 'b', ops: set('b', 'amp', 0.4) }) as any
  assert.equal(r.code, 'interrupted'); assert.equal(s.store.current.content.nodes['b']!.params['amp'], 0.25)
  assert.ok(s.commit({ commandId: 'h1', ...cur(), origin: 'human', label: 'a', ops: set('a', 'amp', 0.2) }).ok, 'the person is never fenced')
  assert.ok(s.commit({ commandId: 'g2', ...cur(), origin: 'agent', label: 'b', ops: set('b', 'amp', 0.4), fence }).ok, 'having read the fence, the agent goes on')
  assert.deepEqual(sent.map(x => x[0]), ['presence', 'presence', 'interrupt'])
  assert.equal(sent[2][1].reason, '그만')
})

test('the person interrupts while the agent is learning: its render and search end there, nothing comes back', async t => {
  const s = await work(t)
  const pending = s.learnRule('a.out', { inputs: ['b'], by: 'agent' })
  s.interrupt('그만')
  const r = await pending
  assert.equal(r.ok, false); assert.equal((r as any).code, 'interrupted')
})
