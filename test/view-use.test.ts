import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Session, viewVerdict } from '../src/host/session.ts'
import { viewGuide } from '../src/ui/view-guide.ts'

test('a module view\'s observed use adds up, is capped, and reads as one verdict in the capability report', () => {
  const s = Session.create(join(mkdtempSync(join(tmpdir(), 'vu-')), 'w'), 'w', 'w')
  try {
    assert.equal(s.observeView({ module: 'h1', file: 'ui/v.html', sdk: true, shown: 1 }).ok, true)
    let v = s.capabilityReport().views[0]!
    assert.match(v.verdict, /handshake never completed/)
    s.observeView({ module: 'h1', file: 'ui/v.html', handshake: 1, held: 2 })
    assert.match(s.capabilityReport().views[0]!.verdict, /hand was in the view 2 time\(s\) but it never called/)
    s.observeView({ module: 'h1', file: 'ui/v.html', calls: 3, refused: { 'called while no hand was in the view': 3 } })
    assert.match(s.capabilityReport().views[0]!.verdict, /refused: called while no hand/)
    s.observeView({ module: 'h1', file: 'ui/v.html', calls: 2, applied: 2, errors: { 'x is not defined': 1 } })
    v = s.capabilityReport().views[0]!
    assert.equal(v.calls, 5); assert.equal(v.applied, 2); assert.equal(v.errors['x is not defined'], 1)
    assert.match(v.verdict, /^works/)
    // sizes are capped: twelve kinds of error, long texts cut, nonsense ignored
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`e${i}` + 'x'.repeat(300), 1]))
    s.observeView({ module: 'h1', file: 'ui/v.html', errors: many, calls: -5, held: 'a' })
    v = s.capabilityReport().views[0]!
    assert.equal(Object.keys(v.errors).length, 12)
    assert.ok(Object.keys(v.errors).every(k => k.length <= 200))
    assert.equal(v.calls, 5)
    assert.equal(s.observeView({ module: 7, file: 'x' }).ok, false)
  } finally { s.close() }
})

test('the guide for a view\'s author states the record shape, the hand rule and the tokens', () => {
  const g = viewGuide()
  assert.match(g.contract.values_in, /\{ value: number/)
  assert.match(g.contract.hand_rule, /hand is in the view/)
  assert.ok(Object.keys(g.tokens.standard).length > 5)
  assert.match(g.skeleton, /McpApps\.App/)
  assert.equal(viewVerdict({ module: '', id: '', version: '', file: '', trust: '', sdk: false, shown: 0, handshake: 0, held: 0, calls: 0, applied: 0, refused: {}, errors: {}, last: '' }), 'not shown yet')
})
