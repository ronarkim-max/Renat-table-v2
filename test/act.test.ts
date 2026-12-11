/**
 * Act: a few lines of text lowered to the ordinary commands and committed as one revision. The same structure
 * reads back as Act text (round trip), a part of it can be viewed alone, errors name the line and apply
 * nothing, and an agent's Act meets the person's protection exactly like its typed commands do.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { actDigest, actSpec, lowerAct, renderAct } from '../src/core/act.ts'
import { applyOps } from '../src/core/document.ts'
import { Session } from '../src/host/session.ts'
import { tmp } from './helpers.ts'

const PIECE = `title "Act sketch"
clock rate=200 duration=1 audio=48000
spk = audio_out(gain=0.4)
lp.out -> spk.left, spk.right      # written before lp exists: the order of lines does not matter
osc = oscillator(freq=110, amp=0.6, shape=saw)
lfo = oscillator(freq=0.5, amp=1)
lp = filter(freq=800)
osc -> lp.in
lfo.out -> lp.cutoff_mod
`

test('a piece in a few Act lines: one revision, audio where it must be, it renders and sounds', async t => {
  const s = Session.create(tmp(t), 'act1'); t.after(() => s.close())
  const h = s.store.current.head
  const r = lowerAct(s.store.current.content, s.store.registry, PIECE)
  assert.ok(r.ok, JSON.stringify(r))
  const c0 = s.store.current.content
  const cr = s.commit({ commandId: 'a1', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act', ops: r.ops })
  assert.ok(cr.ok, JSON.stringify(cr))
  assert.equal(s.store.current.head.revision, h.revision + 1, 'one undo step')
  const c = s.store.current.content
  assert.equal(c.title, 'Act sketch')
  // the oscillator and the filter feed the speaker: audio rate; the LFO feeds only a modulation input of
  // the (now audio) filter, so it runs at audio rate too (joined through lp); nothing was written by hand
  assert.equal(c.nodes.osc!.domain, 'audio'); assert.equal(c.nodes.lp!.domain, 'audio')
  assert.deepEqual([c.nodes.osc!.params.freq, c.nodes.osc!.params.amp, c.nodes.osc!.params.shape], [110, 0.6, 'saw'])
  assert.equal(Object.keys(c.edges).length, 4)
  const digest = actDigest(c0, c)
  for (const w of ['+osc', '+lp', '+spk', '+lp.out->spk.left', 'title "Act sketch"']) assert.ok(digest.includes(w), digest)
  const out = await s.render()
  for (const [id, n] of Object.entries(out.nodes)) assert.equal(n.status, 'ok', `${id}: ${n.error}`)
  const L = out.nodes.spk!.outputs.out_left as Float64Array
  assert.ok(L.some(x => Math.abs(x) > 0.05), 'it sounds')
  assert.ok(s.undo().ok)
  assert.equal(Object.keys(s.store.current.content.nodes).length, 0)
})

test('round trip: the work written as Act rebuilds the same graph; a part of it can be viewed alone', async t => {
  const s = Session.create(tmp(t), 'act2'); t.after(() => s.close())
  let h = s.store.current.head
  const r = lowerAct(s.store.current.content, s.store.registry, PIECE)
  assert.ok(r.ok)
  assert.ok(s.commit({ commandId: 'a', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act', ops: r.ops }).ok)
  const c = s.store.current.content
  const text = renderAct(c, s.store.registry)
  assert.ok(text.length < 400, text)
  const s2 = Session.create(tmp(t), 'act2b'); t.after(() => s2.close())
  const r2 = lowerAct(s2.store.current.content, s2.store.registry, text)
  assert.ok(r2.ok, JSON.stringify(r2) + '\n' + text)
  const c2 = applyOps(s2.store.current.content, r2.ops, s2.store.registry, 'human').next
  for (const [id, n] of Object.entries(c.nodes)) {
    assert.deepEqual(c2.nodes[id]!.params, n.params, id)
    assert.equal(c2.nodes[id]!.domain, n.domain, id)
    assert.equal(c2.nodes[id]!.module, n.module, id)
  }
  const ek = (x: typeof c) => Object.values(x.edges).map(e => `${e.from.node}.${e.from.port}>${e.to.node}.${e.to.port}`).sort()
  assert.deepEqual(ek(c2), ek(c))
  assert.equal(renderAct(c2, s2.store.registry), text, 'and it writes back the same text')
  // the part around the LFO: it and the filter, the rest only counted
  const part = renderAct(c, s.store.registry, { around: ['lfo'], depth: 1 })
  assert.match(part, /^lfo = oscillator/m); assert.match(part, /^lp = filter/m)
  assert.doesNotMatch(part, /^osc =/m)
  assert.match(part, /# \d+ more connection/)
  h = s.store.current.head
  void h
})

test('errors name the line and nothing applies; selectors never guess', async t => {
  const s = Session.create(tmp(t), 'act3'); t.after(() => s.close())
  const reg = s.store.registry
  const bad = lowerAct(s.store.current.content, reg, 'a = oscillator(freq=220)\nb = oscillator(fre=3)\na.out -> nowhere.in')
  assert.equal(bad.ok, false)
  if (!bad.ok) {
    assert.deepEqual(bad.errors.map(e => e.line), [2, 3])
    assert.match(bad.errors[0]!.message, /no value fre \(it has freq/)
  }
  const h = s.store.current.head
  const two = lowerAct(s.store.current.content, reg, 'a = oscillator()\nb = oscillator()')
  assert.ok(two.ok)
  assert.ok(s.commit({ commandId: 'x', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'two', ops: two.ok ? two.ops : [] }).ok)
  const amb = lowerAct(s.store.current.content, reg, '[oscillator].freq = 3')
  assert.ok(!amb.ok && /matches 2 nodes: a, b/.test(amb.errors[0]!.message))
  const port = lowerAct(s.store.current.content, reg, 'spk = audio_out()\na -> spk')
  assert.ok(!port.ok && /which input\? spk.left, spk.right/.test(port.errors[0]!.message), JSON.stringify(port))
  const lab = lowerAct(s.store.current.content, reg, '"a".amp = 0.25')
  assert.ok(lab.ok)
})

test('an agent writing Act meets the protection like any command: a waiting candidate, the work unchanged', async t => {
  const s = Session.create(tmp(t), 'act4'); t.after(() => s.close())
  let h = s.store.current.head
  const r = lowerAct(s.store.current.content, s.store.registry, 'osc = oscillator(freq=220)\nprotect osc.freq')
  assert.ok(r.ok)
  assert.ok(s.commit({ commandId: 'p', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'p', ops: r.ops }).ok)
  assert.deepEqual(s.store.current.content.nodes.osc!.protected, ['freq'])
  h = s.store.current.head
  const ai = lowerAct(s.store.current.content, s.store.registry, 'osc.freq = 440')
  assert.ok(ai.ok)
  const cr = s.commit({ commandId: 'ai', expectedRevision: h.revision, expectedHash: h.hash, origin: 'ai:test', label: 'act', ops: ai.ok ? ai.ops : [] })
  assert.equal(cr.ok, false)
  assert.equal((cr as any).code, 'conflict-pending')
  assert.equal(s.store.current.content.nodes.osc!.params.freq, 220)
})

test('the lazy help is short: statements and names, details per module', () => {
  const s = Session.create(tmp({ after() {} } as any), 'act5')
  try {
    const top = actSpec(s.store.registry)
    assert.ok(top.length < 1200, String(top.length))
    assert.match(top, /oscillator/)
    const osc = actSpec(s.store.registry, 'oscillator')
    assert.match(osc, /^in: freq_mod\[Hz\]\? phase_mod\?/m)
    assert.match(osc, /shape="sine" \{sine\|triangle\|saw\|square\}/)
  } finally { s.close() }
})
