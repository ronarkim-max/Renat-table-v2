/**
 * Selective protection of a captured state (`@state` in a node's protected list, user decision 2026-12-10):
 * a protected state is not dropped by the way — a new seed, another module version or domain, another clock, a
 * rebuild-class value, an agent capturing over it or clearing it — until a human lifts the protection. An agent's
 * command that would drop it becomes a conflict-pending candidate (nothing applied); a human's is refused with
 * the reason. A human may still capture over it or clear it on purpose. An unprotected state stays free to edit.
 * The same in the TypeScript and the Rust store; reverting to a saved version (diffOps) lifts and puts back the
 * protection by itself.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { diffOps } from '../src/core/diff.ts'
import { applyOps, contentHash, STATE_KEY } from '../src/core/document.ts'
import { WorkStore } from '../src/core/store.ts'
import { RustWorkStore } from '../src/host/rust-store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

type Store = WorkStore | RustWorkStore
const kinds: [string, (dir: string) => Store][] = [['TypeScript', dir => WorkStore.create(dir, 'sp')]]
if (RustWorkStore.available()) kinds.push(['Rust', dir => RustWorkStore.create(dir, 'sp', 'SP')])

for (const [kind, make] of kinds) test(`${kind} store: a protected captured state is never dropped by the way`, t => {
  const s = make(tmp(t))
  t.after(() => s.close())
  const osc = s.registry.native('renat.prim.oscillator').manifest.module.hash
  const ok = (ops: Op[], extra = {}) => { const r = s.commit(cmd(s, ops, extra)) as any; assert.ok(r.ok, JSON.stringify(r)); return r }
  ok([{ op: 'pinModule', pin: s.registry.pinOf(osc) },
    { op: 'addNode', node: { id: 'o', module: osc, label: 'o', params: { freq: 2, amp: 1 }, seed: 1, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'addNode', node: { id: 'u', module: osc, label: 'u', params: { freq: 3, amp: 1 }, seed: 1, protected: [], state: null, at: { x: 0, y: 0 } } }])
  const st = (phase: number) => ({ module: osc, at_s: 1.5, value: { phase } })
  ok([{ op: 'captureState', node: 'o', state: st(0.25) }, { op: 'captureState', node: 'u', state: st(0.5) }, { op: 'setProtected', node: 'o', params: [STATE_KEY] }])
  const state = (id: string) => s.current.content.nodes[id]!.state
  const v1 = structuredClone(s.current.content)

  // an agent: each would-drop becomes a candidate, nothing applied
  const agentOps: Op[][] = [[{ op: 'setSeed', node: 'o', seed: 9 }], [{ op: 'clearState', node: 'o' }], [{ op: 'captureState', node: 'o', state: st(0.9) }],
    [{ op: 'replaceModule', node: 'o', to: osc, params: { freq: 2, amp: 1 } }], [{ op: 'setClock', rate_hz: 250, duration_s: 4 }]]
  for (const [i, ops] of agentOps.entries()) {
    const head = s.current.head
    const r = s.commitOrQuarantine(cmd(s, ops, { origin: 'ai:renat', commandId: `ai-${i}`, label: 'x' })) as any
    assert.equal(r.code, 'conflict-pending', `${ops[0]!.op}: ${JSON.stringify(r)}`)
    assert.equal(r.reason.code, 'protected')
    assert.match(r.reason.message, /captured state of o is protected/)
    assert.deepEqual(s.current.head, head)
    assert.deepEqual(state('o'), st(0.25))
  }
  // the unprotected node's state stays free, for agents too
  ok([{ op: 'setSeed', node: 'u', seed: 5 }], { origin: 'ai:renat', commandId: 'ai-free' })
  assert.equal(state('u'), null)

  // a human: the by-the-way drops are refused with the reason; on purpose (capture over, clear) is allowed
  for (const ops of [[{ op: 'setSeed', node: 'o', seed: 9 }], [{ op: 'setClock', rate_hz: 250, duration_s: 4 }], [{ op: 'replaceModule', node: 'o', to: osc, params: { freq: 2, amp: 1 } }]] as Op[][]) {
    const r = s.commit(cmd(s, ops)) as any
    assert.equal(r.ok, false); assert.equal(r.code, 'protected'); assert.match(r.message, /lift its protection first/)
  }
  ok([{ op: 'captureState', node: 'o', state: st(0.75) }])
  assert.deepEqual(state('o'), st(0.75))
  // a human lifts it: then the seed is free and the state goes with it
  ok([{ op: 'setProtected', node: 'o', params: [] }, { op: 'setSeed', node: 'o', seed: 9 }])
  assert.equal(state('o'), null)

  // only modules that restore state can protect it
  const env = s.registry.native('renat.prim.math').manifest
  if (!env.lifecycle.supports.includes('restore')) {
    ok([{ op: 'pinModule', pin: s.registry.pinOf(env.module.hash) }, { op: 'addNode', node: { id: 'm', module: env.module.hash, label: 'm', params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }])
    const r = s.commit(cmd(s, [{ op: 'setProtected', node: 'm', params: [STATE_KEY] }])) as any
    assert.equal(r.code, 'unknown-param')
  }

  // back to v1 (protected state, other clock): the diff lifts the protection, sets the clock, captures, protects
  const here = structuredClone(s.current.content)
  ok([{ op: 'setClock', rate_hz: 250, duration_s: 4 }])
  const now = structuredClone(s.current.content)
  const ops = diffOps(now, v1)
  const { next } = applyOps(now, ops, s.registry, 'human')
  assert.equal(contentHash(next), contentHash(v1))
  // and away from it again (a protected state and a clock change on the way out)
  const back = applyOps(v1, diffOps(v1, here), s.registry, 'human').next
  assert.equal(contentHash(back), contentHash(here))
})
