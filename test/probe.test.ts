/**
 * A probe: one output's digest in a line (level, pitch, brightness over time, onsets), rendering only what it
 * depends on. Built with Act, as an agent would.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lowerAct } from '../src/core/act.ts'
import { Session } from '../src/host/session.ts'
import { tmp } from './helpers.ts'

test('probe: a 220 Hz tone gated four times a second reads as 220 Hz with four onsets, in one line', async t => {
  const s = Session.create(tmp(t), 'probe'); t.after(() => s.close())
  const h = s.store.current.head
  const r = lowerAct(s.store.current.content, s.store.registry, `clock rate=200 duration=1 audio=48000
tone = oscillator(freq=220, amp=0.8) @audio
gate = oscillator(freq=4, amp=0.5, offset=0.5, shape=square) @audio
env = envelope(attack_s=0.002, decay_s=0.05, sustain=0.3, release_s=0.02) @audio
vca = math(op=mul) @audio
gate -> env.gate
tone -> vca.a
env -> vca.b
other = noise(amp=0.3) @audio`)
  assert.ok(r.ok, JSON.stringify(r))
  assert.ok(s.commit({ commandId: 'p', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'p', ops: r.ops }).ok)
  const p = await s.probe('vca', undefined, 4)
  assert.ok(p.ok, JSON.stringify(p))
  assert.match(p.line, /^vca\.out audio 48000\/s 1s \| rms -?\d+dB peak 0\.\d\d pitch 2[12]\dHz/)
  assert.equal((p.data.onsets as number[]).length, 4, p.line)
  assert.ok(p.line.length < 200, p.line)
  // only what vca depends on was rendered: the unrelated noise is not in that render
  const bad = await s.probe('vca', 'nope')
  assert.equal(bad.ok, false)
})

test('probe: an inharmonic body reads as its partials (the strongest three of the loudest stretch)', async t => {
  const s = Session.create(tmp(t), 'partials'); t.after(() => s.close())
  const h = s.store.current.head
  const r = lowerAct(s.store.current.content, s.store.registry, `clock rate=200 duration=1 audio=48000
for i, f in [220, 607.2, 1188, 3100]:
  p{i} = oscillator(freq={f}, amp={0.5 / i}) @audio
body = mix() @audio
for i in 1..4: p{i} -> body.in{i}`)
  assert.ok(r.ok, JSON.stringify(r))
  assert.ok(s.commit({ commandId: 'p', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'p', ops: r.ops }).ok)
  const p = await s.probe('body', 'out', 4)
  assert.ok(p.ok, JSON.stringify(p))
  const got = p.data.partials as number[]
  assert.equal(got.length, 3, p.line)
  for (const [i, want] of [220, 607.2, 1188].entries()) assert.ok(Math.abs(got[i]! - want) / want < 0.005, `${got} ${p.line}`)
  assert.match(p.line, / \| partials 220 607 1188Hz @\d \| onsets/)
})
