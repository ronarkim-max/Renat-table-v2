/**
 * A work whose snapshots were damaged is refused by default (tampering is never accepted; the message says
 * what a recovery would do). When a person chooses recovery (host --recover), it opens at the last revision
 * that verifies: the unreadable tail of the journal is moved (not deleted) to journal.recovered-<time>.jsonl
 * and reported, editing goes on from there, and a version whose snapshot cannot be read is set aside.
 */
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

function build(dir: string) {
  const s = WorkStore.create(dir, 'rec', 'Recover')
  const H = s.registry.native('renat.prim.oscillator').manifest.module.hash
  const heads: string[] = [s.current.head.hash]
  const c = (ops: Op[]) => { assert.ok(s.commit(cmd(s, ops)).ok); heads.push(s.current.head.hash) }
  c([{ op: 'pinModule', pin: s.registry.pinOf(H) }, { op: 'addNode', node: { id: 'o', module: H, label: 'o', params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }])
  for (const f of [2, 3, 4]) c([{ op: 'setParam', node: 'o', param: 'freq', value: f }])
  s.saveVersion('at r4', 'human')
  s.close()
  return heads // revision i → heads[i]
}
const snap = (dir: string, h: string) => join(dir, 'snapshots', `${h}.json`)

test('the head snapshot is missing: refused by default; with recovery, open at the revision before, tail moved aside, editing goes on', t => {
  const dir = tmp(t), heads = build(dir)
  rmSync(snap(dir, heads[4]!))
  assert.throws(() => WorkStore.open(dir), /revision 4 is corrupt or missing; the work was not opened\. Opening with recovery .* continues from revision 3/)
  const s = WorkStore.open(dir, { recover: true })
  t.after(() => { try { s.close() } catch {} })
  assert.equal(s.current.head.revision, 3)
  assert.equal(s.current.content.nodes['o']!.params['freq'], 3)
  assert.equal(s.recovered!.entries, 1); assert.equal(s.recovered!.from_revision, 4)
  const side = readFileSync(join(dir, s.recovered!.file), 'utf8').trim().split('\n')
  assert.equal(side.length, 1); assert.equal(JSON.parse(side[0]!).to, heads[4], 'the unreadable record is kept, not deleted')
  assert.deepEqual(s.recovered!.versions, ['at r4'], 'the version of that state is set aside too')
  assert.ok(s.commit(cmd(s, [{ op: 'setParam', node: 'o', param: 'freq', value: 9 }])).ok, 'editing goes on')
  assert.ok(s.undo().ok); assert.ok(s.redo().ok)
  s.close()
  const again = WorkStore.open(dir)
  t.after(() => again.close())
  assert.equal(again.recovered, null, 'opens normally again: nothing left to recover')
  assert.equal(again.current.content.nodes['o']!.params['freq'], 9)
})

test('a corrupt snapshot in the middle: refused; with recovery, open before it, every later record moved aside', t => {
  const dir = tmp(t), heads = build(dir)
  writeFileSync(snap(dir, heads[2]!), readFileSync(snap(dir, heads[2]!), 'utf8').replace('"freq":2', '"freq":7'))
  assert.throws(() => WorkStore.open(dir), /corrupt/)
  const s = WorkStore.open(dir, { recover: true })
  t.after(() => s.close())
  assert.equal(s.current.head.revision, 1)
  assert.equal(s.recovered!.entries, 3)
  assert.equal(readFileSync(join(dir, s.recovered!.file), 'utf8').trim().split('\n').length, 3)
  assert.equal(readdirSync(dir).filter(f => f.startsWith('journal.recovered-')).length, 1)
})

test('a version pointing at a missing snapshot is set aside; nothing readable at all still refuses', t => {
  const dir = tmp(t), heads = build(dir)
  appendFileSync(join(dir, 'versions.jsonl'), JSON.stringify({ id: 'vx', label: 'ghost', revision: 9, hash: 'f'.repeat(64), by: 'human', at: '2026-12-10T00:00:00Z' }) + '\n')
  assert.throws(() => WorkStore.open(dir), /saved version "ghost" is corrupt or missing/)
  const s = WorkStore.open(dir, { recover: true })
  assert.equal(s.current.head.revision, 4)
  assert.deepEqual(s.recovered!.versions, ['ghost']); assert.equal(s.recovered!.entries, 0)
  assert.deepEqual(s.versions().map(v => v.label), ['at r4'])
  assert.match(readFileSync(join(dir, s.recovered!.versions_file!), 'utf8'), /ghost/, 'the unreadable version is kept aside')
  s.close()
  const re = WorkStore.open(dir); assert.equal(re.recovered, null, 'set aside once'); assert.deepEqual(re.versions().map(v => v.label), ['at r4']); re.close()
  const dir2 = tmp(t), h2 = build(dir2)
  rmSync(snap(dir2, h2[0]!))
  assert.throws(() => WorkStore.open(dir2, { recover: true }), /no revision of this work can be read/)
  assert.ok(existsSync(join(dir2, 'journal.jsonl')), 'nothing is moved when nothing can be opened')
})
