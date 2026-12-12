import assert from 'node:assert/strict'
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { WorkStore } from '../src/core/store.ts'
import { Session } from '../src/host/session.ts'
import { RustWorkStore } from '../src/host/rust-store.ts'
import { tmp } from './helpers.ts'

function change(s: WorkStore | RustWorkStore, value: number, drag = true) {
  const h = s.current.head
  const r = s.commit({ commandId: 'change-' + h.revision, origin: 'human', expectedRevision: h.revision,
    expectedHash: h.hash, label: 'edit', coalesceKey: drag ? 'drag' : undefined,
    ops: [{ op: 'setClock', rate_hz: 100, duration_s: value }] })
  assert.ok(r.ok)
  return r.head.hash
}

for (const Store of [WorkStore, RustWorkStore]) {
  const options = { skip: Store === RustWorkStore && !RustWorkStore.available() && 'renat-engine not built' }
  const name = Store.name

  test(name + ': revisited drag values survive eviction, reopening and undo', options, t => {
    const d = tmp(t), s = Store.create(d, 'history')
    t.after(() => s.close())
    const before = s.current.head.hash
    const hashes = [9, 10, 11, 10, 12].map(x => change(s, x))
    for (let i = 0; i < 300; i++) change(s, 13 + i / 100)
    s.close()
    const re = Store.open(d)
    t.after(() => re.close())
    assert.equal(re.current.head.revision, 305)
    assert.equal(re.load(hashes[1]!).clock.duration_s, 10)
    assert.equal(re.load(hashes[2]!).clock.duration_s, 11)
    const last = re.current.head.hash
    assert.ok(re.undo().ok)
    assert.equal(re.current.head.hash, before)
    assert.ok(re.redo().ok)
    assert.equal(re.current.head.hash, last)
  })

  test(name + ': after recovery the same edit is durable, original damage retained', options, t => {
    const d = tmp(t), s = Store.create(d, 'history')
    const h = change(s, 9)
    s.close()
    const dir = join(d, 'snapshots')
    writeFileSync(join(dir, h + '.json'), 'incomplete')
    const recovered = Store.open(d, { recover: true })
    t.after(() => recovered.close())
    assert.equal(change(recovered, 9), h)
    recovered.close()
    const again = Store.open(d)
    t.after(() => again.close())
    assert.equal(again.current.content.clock.duration_s, 9)
    assert.ok(readdirSync(dir).some(x => x.startsWith(h + '.json.damaged-') &&
      readFileSync(join(dir, x), 'utf8') === 'incomplete'))
  })

  test(name + ': missing revision and a corrupt terminated line never silently roll back', options, t => {
    const d = tmp(t), s = Store.create(d, 'history')
    change(s, 9)
    change(s, 10)
    s.close()
    const p = join(d, 'journal.jsonl'), lines = readFileSync(p, 'utf8').trimEnd().split('\n')
    for (const last of [[lines[0], lines[2]], [lines[0], lines[1], '{bad']]) {
      const raw = last.join('\n') + '\n'
      writeFileSync(p, raw)
      assert.throws(() => Store.open(d).close())
      assert.equal(readFileSync(p, 'utf8'), raw)
    }
  })

  test(name + ': a torn multibyte tail preserves the last committed step', options, t => {
    const d = tmp(t), s = Store.create(d, 'history')
    const h = change(s, 9)
    s.close()
    appendFileSync(join(d, 'journal.jsonl'), Buffer.from('{"label":"곡').subarray(0, -1))
    const re = Store.open(d)
    t.after(() => re.close())
    assert.equal(re.current.head.hash, h)
    change(re, 10)
    re.close()
    const again = Store.open(d)
    t.after(() => again.close())
    assert.equal(again.current.head.revision, 2)
  })

  test(name + ': a late retry returns the old receipt without rewinding the current work', options, t => {
    const d = tmp(t), s = Store.create(d, 'history')
    t.after(() => s.close())
    const initial = s.current.head
    const first = { commandId: 'first', origin: 'human', expectedRevision: initial.revision,
      expectedHash: initial.hash, label: 'edit', ops: [{ op: 'setClock', rate_hz: 100, duration_s: 9 }] } as const
    const one = { ...first, ops: [...first.ops] }
    assert.ok(s.commit(one).ok)
    const latest = change(s, 11)
    const receipt = s.commit(one)
    assert.ok(receipt.ok && receipt.reused && receipt.head.revision === 1)
    assert.equal(s.current.head.hash, latest)
    assert.equal(s.current.content.clock.duration_s, 11)
    const third = change(s, 12)
    s.close()
    const re = Store.open(d)
    t.after(() => re.close())
    assert.equal(re.current.head.revision, 3)
    assert.equal(re.current.head.hash, third)
  })

  test(name + ': committed invalid UTF-8 is rejected with no journal changes', options, t => {
    const d = tmp(t), s = Store.create(d, 'history')
    change(s, 9)
    s.close()
    const path = join(d, 'journal.jsonl'), bytes = readFileSync(path)
    const i = bytes.indexOf('edit')
    assert.ok(i > 0)
    bytes[i] = 255
    writeFileSync(path, bytes)
    assert.throws(() => Store.open(d).close())
    assert.deepEqual(readFileSync(path), bytes)
  })

  test(name + ': disposal is final, repeated close cannot unlock a later session', options, t => {
    const d = tmp(t), s = Store.create(d, 'history')
    s.close()
    const re = Store.open(d)
    t.after(() => re.close())
    s.close()
    assert.ok(existsSync(join(d, 'work.lock')))
    assert.throws(() => s.saveVersion('late', 'human'), /closed/)
    assert.equal(re.versions().length, 0)
  })
}


test('damaged take is never served as immutable audio; importing the original repairs it', t => {
  const d = tmp(t), s = Session.create(d, 'asset')
  t.after(() => s.close())
  const data = Buffer.from(new Float32Array([0, .25, .5]).buffer)
  const damaged = Buffer.from(new Float32Array([0, .5, 1]).buffer)
  const original = s.saveAsset(data), dir = join(d, 'assets')
  writeFileSync(join(dir, original.hash + '.f32'), damaged)
  assert.throws(() => s.asset(original.hash), /corrupt/)
  assert.deepEqual(s.saveAsset(data), original)
  assert.deepEqual(s.saveAsset(data), original)
  const backups = readdirSync(dir).filter(f => f.includes('.damaged-'))
  assert.equal(backups.length, 1)
  assert.deepEqual(readFileSync(join(dir, backups[0]!)), damaged)
  s.close()
  const again = Session.open(d)
  t.after(() => again.close())
  assert.deepEqual(again.asset(original.hash), data)
})
