/**
 * The Rust store's engine process can stop (a crash, a kill). Everything it wrote is in the work's files, so the
 * host's RustWorkStore starts a new engine on them: reads are asked again, a write that the stopped engine did
 * not apply is sent again, the work is never left half-written, and the TypeScript store opens the same files
 * at the same head. After three restarts a fourth stop is an error (no endless restarting).
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WorkStore } from '../src/core/store.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { RustWorkStore } from '../src/host/rust-store.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

test('closing a store twice leaves its successor alone and never restarts a worker',
  { skip: RustEngine.locate() === null && 'renat-engine not built' }, t => {
    const dir = tmp(t)
    const first = RustWorkStore.create(dir, 'w', 'W')
    const head = first.current.head
    first.close()
    const next = RustWorkStore.open(dir)
    t.after(() => next.close())
    first.close()
    assert.throws(() => first.history(), /closed/)
    assert.equal(first.restarts, 0)
    assert.deepEqual(next.current.head, head)
    assert.equal(next.restarts, 0)
  })

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

test('Rust store: the engine stops, a new one takes over on the same files', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const dir = tmp(t)
  const rs = RustWorkStore.create(dir, 'w', 'W')
  t.after(() => rs.close())
  const H = rs.registry.native('renat.prim.oscillator').manifest.module.hash
  let k = 0
  const commit = (ops: Op[]) => rs.commit({ commandId: `c${k++}`, expectedRevision: rs.current.head.revision, expectedHash: rs.current.head.hash, origin: 'human', label: 'x', ops })
  assert.equal(commit([{ op: 'pinModule', pin: rs.registry.pinOf(H) }]).ok, true)
  const node = (id: string, freq: number) => ({ op: 'addNode', node: { id, module: H, label: id, params: { freq }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }) as Op
  assert.equal(commit([node('a', 110)]).ok, true)
  const head1 = rs.current.head

  // a read after the engine stopped: answered by a new engine, same head
  rs.killEngineForTest(); await sleep(200)
  assert.deepEqual(rs.history().undo.length, 2)
  assert.equal(rs.restarts, 1)
  assert.deepEqual(rs.current.head, head1)

  // a write as the first call after a stop: not applied by the stopped engine, so it is sent again, once
  rs.killEngineForTest(); await sleep(200)
  const r = commit([node('b', 220)])
  assert.equal(r.ok, true)
  assert.equal(rs.restarts, 2)
  assert.equal(rs.current.head.revision, head1.revision + 1)
  assert.deepEqual(Object.keys(rs.current.content.nodes).sort(), ['a', 'b'], 'applied exactly once')

  // undo works on the restarted engine
  assert.equal(rs.undo().ok, true)
  const head2 = rs.current.head

  // the fourth stop is not restarted
  rs.killEngineForTest(); await sleep(200); assert.ok(rs.history())
  rs.killEngineForTest(); await sleep(200)
  assert.throws(() => rs.history(), /rust engine exited/)

  // the TypeScript store opens the same files at the same head (the stopped engine's lock is stale)
  const ts = WorkStore.open(dir)
  assert.deepEqual(ts.current.head, head2)
  assert.deepEqual(Object.keys(ts.current.content.nodes), ['a'])
  ts.close()
})

test('Rust store: right after a host is killed, its work opens (the old engine is given time to exit)', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const { spawn } = await import('node:child_process')
  const { join } = await import('node:path')
  const dir = join(tmp(t), 'w')
  RustWorkStore.create(dir, 'k', 'K').close()
  // another host process opens the work and is killed (SIGKILL: no clean close, its engine still holds the lock)
  const { writeFileSync } = await import('node:fs')
  const script = join(tmp(t), 'host.ts')
  // (a file: URL, not a path: on Windows an absolute path is not a valid import specifier)
  writeFileSync(script, `import { RustWorkStore } from ${JSON.stringify(new URL('../src/host/rust-store.ts', import.meta.url).href)}\nRustWorkStore.open(${JSON.stringify(dir)}); console.log('open'); setInterval(() => {}, 1000)\n`)
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] })
  // the other host has the work open (or it failed: then this test fails, it does not wait for ever)
  await new Promise<void>((r, j) => { child.stdout!.once('data', () => r()); child.once('exit', c => j(new Error(`the other host exited (${c}) before opening the work`))); setTimeout(() => j(new Error('the other host did not open the work in 30 s')), 30_000).unref() })
  child.kill('SIGKILL'); await new Promise(r => child.once('exit', r))
  const s = RustWorkStore.open(dir)
  assert.equal(s.current.head.revision, 0)
  s.close()
})
