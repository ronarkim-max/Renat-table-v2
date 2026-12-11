/**
 * The expression language as a typed grammar for constrained decoding: what an AI decodes under it is what
 * Table compiles. The host serves it; its examples compile in the place of that kind.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RustEngine } from '../src/host/rust-engine.ts'
import { Session } from '../src/host/session.ts'
import { tmp } from './helpers.ts'

test('the host serves the GBNF of each kind; its examples compile there', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const s = Session.create(tmp(t), 'gram'); t.after(() => s.close())
  for (const kind of ['shape', 'number', 'motion']) {
    const g = await s.grammar(kind)
    assert.ok(g.ok, JSON.stringify(g))
    assert.match(g.grammar, /^root ::= (v|f)\n/)
    for (const ex of g.examples) {
      const r = kind === 'motion' ? await s.compileMotion(ex) : await s.compileField(ex, kind === 'number' ? 'f' : 'v3', 'field')
      assert.ok(r.ok, `${kind}: ${ex} → ${JSON.stringify(r)}`)
    }
  }
  assert.equal((await s.grammar('sound')).ok, false)
})
