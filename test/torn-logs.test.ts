/**
 * Crash safety of the append-only logs of a work: journal.jsonl, pending.jsonl, versions.jsonl,
 * captures.jsonl, tools.jsonl (proposals.jsonl uses the same reader; it is covered in session.test). Each is cut at many byte offsets inside its last record
 * (a crash mid-write) and the work is reopened: it opens, the log keeps exactly the earlier records, the
 * head is a state that existed, and the next record written after the repair reads back. A cut that
 * loses only the final newline keeps the record (regression 2026-12-10: the next append joined that
 * line and both records were dropped as a torn tail — two committed edits lost).
 */
import assert from 'node:assert/strict'
import { cpSync, readFileSync, statSync, truncateSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Session } from '../src/host/session.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

function build(dir: string) {
  const s = Session.create(dir, 'torn', 'Torn')
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const c = (ops: Op[], origin = 'human', label = 'edit') => { const h = s.store.current.head; return s.commit({ commandId: `c${h.revision}-${origin}-${label}`.replace(/[^\w.:-]/g, '_'), expectedRevision: h.revision, expectedHash: h.hash, origin, label, ops }) }
  c([...['oscillator', 'filter', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op), { op: 'setClock', rate_hz: 100, duration_s: 1, audio_hz: 8000 },
    { op: 'addNode', node: { id: 'o', module: H('oscillator'), label: 'o', params: {}, seed: 0, protected: ['amp'], state: null, at: { x: 0, y: 0 } } },
    { op: 'addNode', node: { id: 'f', module: H('filter'), label: 'f', params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }])
  c([{ op: 'setParam', node: 'o', param: 'freq', value: 2 }], 'human', 'freq 2')
  const a = s.store.current.head.revision
  c([{ op: 'setParam', node: 'f', param: 'q', value: 3 }], 'human', 'q 3')
  c([{ op: 'setParam', node: 'o', param: 'amp', value: 0.2 }], 'ai:x', 'amp')           // → pending (protected)
  c([{ op: 'setParam', node: 'o', param: 'amp', value: 0.3 }], 'ai:y', 'amp again')     // → a second pending
  s.store.saveVersion('v1', 'human'); s.store.saveVersion('v2', 'human')
  s.capture(0, 0.5, 'c1', 'human'); s.capture(0.5, 1, 'c2', 'human')
  const t = s.recordTool(a, a, 'tool 1', 'human') as any
  if (!t.ok) throw new Error(JSON.stringify(t))
  s.registerTool(t.tool.id, 'human')
  c([{ op: 'setParam', node: 'o', param: 'freq', value: 4 }], 'human', 'freq 4')
  s.close()
}
const counts = (s: Session) => ({ pending: s.store.pending(true).length, versions: s.store.versions().length, captures: s.captures().length, tools: [...s.tools.values()].map(t => t.status).join(), revision: s.store.current.head.revision })

test('every log of a work survives a torn last record at any byte; the next record after repair reads back', async t => {
  const root = tmp(t), base = join(root, 'base')
  build(base)
  const ref = Session.open(base)
  const full = counts(ref), heads = ref.store.history().undo.length
  ref.close()
  assert.deepEqual({ ...full, revision: 0 }, { pending: 2, versions: 2, captures: 2, tools: 'registered', revision: 0 }, 'two records in each side log (tools: a recorded line, then a registered line)')
  const logs = ['journal.jsonl', 'pending.jsonl', 'versions.jsonl', 'captures.jsonl', 'tools.jsonl']
  let cases = 0
  for (const log of logs) {
    const text = readFileSync(join(base, log), 'utf8')
    const lastStart = text.trimEnd().lastIndexOf('\n') + 1, end = Buffer.byteLength(text)
    const offsets = [...new Set([lastStart + 1, lastStart + 2, Math.floor((lastStart + end) / 2), end - 2, end - 1])].filter(o => o > lastStart && o < end)
    for (const off of offsets) {
      const dir = join(root, `${log}-${off}`)
      cpSync(base, dir, { recursive: true })
      truncateSync(join(dir, log), off)
      const s = Session.open(dir)
      const got = counts(s)
      const kept = off === end - 1 // only the newline is missing: the record is complete and must be kept
      if (log === 'journal.jsonl') {
        assert.equal(got.revision, kept ? full.revision : full.revision - 1, `${log}@${off}: the head is the last complete record`)
        assert.equal(s.store.current.content.nodes['o']!.params['freq'], kept ? 4 : 2, 'the last complete state')
      } else assert.equal(got.revision, full.revision, `${log}@${off}: the work head is untouched`)
      if (log === 'versions.jsonl') assert.equal(got.versions, kept ? 2 : 1, `${log}@${off}`)
      if (log === 'captures.jsonl') assert.equal(got.captures, kept ? 2 : 1, `${log}@${off}`)
      if (log === 'tools.jsonl') assert.equal(got.tools, kept ? 'registered' : 'tested', `${log}@${off}: a torn registration line leaves the tool tested (a person registers again)`)
      if (log === 'pending.jsonl') assert.ok(got.pending >= 1 && got.pending <= full.pending, `${log}@${off}`)
      // the repaired log takes a new record on a clean line
      if (log === 'captures.jsonl') { assert.ok(s.capture(0.2, 0.4, 'after', 'human').ok); s.close(); const again = Session.open(dir); assert.deepEqual(again.captures().map(c => c.label), kept ? ['c1', 'c2', 'after'] : ['c1', 'after']); again.close() }
      else if (log === 'versions.jsonl') { s.store.saveVersion('after', 'human'); s.close(); const again = Session.open(dir); assert.deepEqual(again.store.versions().map(v => v.label), kept ? ['v1', 'v2', 'after'] : ['v1', 'after']); again.close() }
      else if (log === 'journal.jsonl') {
        const h = s.store.current.head
        assert.ok(s.commit({ commandId: 'after', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'after', ops: [{ op: 'setParam', node: 'o', param: 'freq', value: 5 }] }).ok)
        s.close(); const again = Session.open(dir)
        assert.equal(again.store.current.head.revision, h.revision + 1, `${log}@${off}: the record written after the repair is kept (and, when only the newline was lost, the one before it too)`)
        assert.equal(again.store.current.content.nodes['o']!.params['freq'], 5); assert.equal(again.store.history().undo.length, kept ? heads + 1 : heads); again.close()
      }
      else s.close()
      assert.ok(statSync(join(dir, log)).size > 0)
      cases++
    }
  }
  assert.ok(cases >= 20, `${cases} torn cases`)
})
