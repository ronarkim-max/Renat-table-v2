/**
 * The Rust store when its engine stops right after a write is on disk but before it answers (independent review
 * 2026-12-10, F6): the host restarts the engine and answers as if it had not stopped, applying nothing twice —
 * a commit (its command id) and an offer are asked again; an undo, redo, revert or adoption that moved the head
 * was applied; a reject or a saved version that is on disk was applied. Linux/macOS with python3 (the stand-in
 * engine). On Windows discard the completed real reply at the synchronous host boundary.
 */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { RustEngine } from '../src/host/rust-engine.ts'
import { RustSync } from '../src/host/rust-sync.ts'
import { RustWorkStore } from '../src/host/rust-store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

const real = RustEngine.locate()
test('Rust store: a stop after a durable write is answered once, nothing applied twice', { skip: !real && 'needs the Rust engine' }, t => {
  const arm = join(tmp(t), 'arm')
  let armed: string | undefined
  const windows = process.platform === 'win32'
  if (windows) {
    // A shebang script is not a native executable here. Interrupt this test's
    // own Rust process only after it really wrote and replied, but before
    // RustWorkStore sees the reply. No production crash flag or shell wrapper.
    const call = RustSync.prototype.call
    t.mock.method(RustSync.prototype, 'call', function (this: RustSync, request: Record<string, unknown>, timeout?: number) {
      const answer = call.call(this, request, timeout)
      if (armed && request.call === armed) {
        armed = undefined
        this.killEngine()
        this.close()
        throw new Error('dropped durable write acknowledgement')
      }
      return answer
    })
  } else {
    const saved = { e: process.env.RENAT_ENGINE, r: process.env.RENAT_REAL_ENGINE, a: process.env.RENAT_CRASH_ARM }
    process.env.RENAT_REAL_ENGINE = real!; process.env.RENAT_CRASH_ARM = arm
    process.env.RENAT_ENGINE = fileURLToPath(new URL('./fixtures/crash-engine.py', import.meta.url))
    t.after(() => { for (const [k, v] of [['RENAT_ENGINE', saved.e], ['RENAT_REAL_ENGINE', saved.r], ['RENAT_CRASH_ARM', saved.a]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v })
  }
  const s = RustWorkStore.create(tmp(t), 'w', 'W')
  t.after(() => s.close())
  s.restartWindowMs = 0 // six stops in a row here, each one restarted
  const crash = (call: string) => { if (windows) armed = call; else writeFileSync(arm, call) }
  const H = s.registry.native('renat.prim.oscillator').manifest.module.hash
  const node = (id: string): Op => ({ op: 'addNode', node: { id, module: H, label: id, params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  assert.ok(s.commit(cmd(s, [{ op: 'pinModule', pin: s.registry.pinOf(H) }, node('a')])).ok)

  crash('commit')
  const r = s.commit(cmd(s, [node('b')]))
  assert.ok(r.ok, JSON.stringify(r)); assert.equal(s.restarts, 1)
  assert.deepEqual(Object.keys(s.current.content.nodes).sort(), ['a', 'b'])
  assert.equal(s.history().journal.length, 3, 'the commit is in the journal once')

  crash('undo')
  assert.ok(s.undo().ok); assert.deepEqual(Object.keys(s.current.content.nodes), ['a'])
  crash('redo')
  assert.ok(s.redo().ok); assert.deepEqual(Object.keys(s.current.content.nodes).sort(), ['a', 'b'])

  crash('saveVersion')
  const v = s.saveVersion('mix A', 'human')
  assert.equal(v.label, 'mix A'); assert.equal(s.versions().length, 1, 'saved once')

  // a candidate: rejected once, another adopted once
  s.commit(cmd(s, [{ op: 'setProtected', node: 'a', params: ['freq'] }]))
  const q1 = s.commitOrQuarantine(cmd(s, [{ op: 'setParam', node: 'a', param: 'freq', value: 3 }], { origin: 'ai:x', commandId: 'ai-1' })) as any
  crash('reject')
  assert.deepEqual(s.rejectPending(q1.pending, 'human'), { ok: true })
  const q2 = s.commitOrQuarantine(cmd(s, [{ op: 'setParam', node: 'a', param: 'freq', value: 4 }, { op: 'setParam', node: 'a', param: 'amp', value: 0.5 }], { origin: 'ai:x', commandId: 'ai-2' })) as any
  const h = s.current.head
  crash('adopt')
  const a = s.adoptPending(q2.pending, 'human', { revision: h.revision, hash: h.hash }, [1])
  assert.ok(a.ok, JSON.stringify(a))
  assert.equal(s.current.head.revision, h.revision + 1, 'adopted once')
  assert.equal(s.pending(true).find(x => x.id === q2.pending)!.status, 'adopted')
  assert.equal(s.restarts, 6)
})
