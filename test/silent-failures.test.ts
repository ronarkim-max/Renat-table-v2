/**
 * A failure is reported, never passed off as silence (2026-12-12 audit, after trial 22: Faust programs that could
 * not start gave zeros in Rust). The realtime plan, the TS graph, the Rust graph and the speaker render (audio,
 * export, loudness) all say which part is silent and why: a Faust program that does not compile, a batch part
 * that failed feeding a realtime input.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lowerAct } from '../src/core/act.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { RtGraph } from '../src/core/rtgraph.ts'
import { Session } from '../src/host/session.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { tmp } from './helpers.ts'

async function work(t: any, text: string) {
  const s = Session.create(tmp(t), 'silent'); t.after(() => s.close())
  const h = s.store.current.head
  const r = lowerAct(s.store.current.content, s.store.registry, text)
  assert.ok(r.ok, JSON.stringify(r))
  assert.ok(s.commit({ commandId: 'c', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'c', ops: r.ops }).ok)
  return s
}

test('a Faust program that does not compile: the plan, both graphs and the speaker render name it', async t => {
  const s = await work(t, `clock rate=200 duration=1 audio=48000
good = oscillator(freq=220, amp=0.2) @audio
bad = faust(code="process = os.osc(;")
spk = audio_out(gain=0.5)
good -> spk.left; bad.out1 -> spk.right`)
  const out = await s.render()
  assert.equal(out.nodes['bad']!.status, 'failed')
  const plan = buildRtPlan(s.store.current.content, s.store.registry, out, false)
  assert.match(JSON.stringify(plan.problems), /"node":"bad","message":"its Faust program does not compile: Faust: table:1 : ERROR : syntax error/)
  const g = new RtGraph(JSON.parse(JSON.stringify(plan)), 128)
  assert.ok(g.problems.some(p => p.node === 'bad'), JSON.stringify(g.problems))
  const a = await s.audio()
  assert.ok(a.problems.some(p => p.node === 'bad'), JSON.stringify(a.problems))
  assert.ok(a.left.some(x => x !== 0), 'the rest still sounds')
  const w = await s.exportWav()
  // The audition above survives. Delivery and measurement must name the failed part and refuse the partial mix.
  assert.ok(!w.ok && /bad/.test(w.message))
  await assert.rejects(() => s.loudness(), /bad/)
  if (!RustEngine.locate()) return t.skip('renat-engine not built')
  const eng = new RustEngine(RustEngine.locate()!); t.after(() => eng.close())
  const r = await eng.render(JSON.parse(JSON.stringify(plan)), 4800)
  assert.ok(r.problems.some(p => p.node === 'bad'), JSON.stringify(r.problems))
})

test('a batch part that failed, feeding a realtime input: the input is named as hearing nothing', async t => {
  const s = await work(t, `clock rate=200 duration=1 audio=48000
form = sweep_tube(segments=4, sides=3, radius=0.5, turns=1, height=0.2, tube=0.1, depth=0)
pile = points_motion(motion="vec3(0.0, 0.0, -9.8) +", solid="p.z + 1.0")
form -> pile.mesh
env = envelope(attack_s=0.001, decay_s=0.05, sustain=0, release_s=0.01)
pile.hits -> env.gate
tone = oscillator(freq=330, amp=0.3) @audio
vca = math(op=mul) @audio
envA = to_audio()
env -> envA; tone -> vca.a; envA -> vca.b
spk = audio_out(gain=0.5)
vca -> spk.left`)
  const out = await s.render()
  assert.equal(out.nodes['pile']!.status, 'failed', JSON.stringify(out.nodes['pile']))
  const plan = buildRtPlan(s.store.current.content, s.store.registry, out, false)
  assert.ok(plan.problems?.some(p => p.node === 'pile' && /failed: .* \(so env\.gate hears nothing\)$/.test(p.message)), JSON.stringify(plan.problems))
  const a = await s.audio()
  assert.ok(a.problems.some(p => p.node === 'pile'), JSON.stringify(a.problems))
})

test('a faust node left at its default program sounds (its default code is the one compiled)', async t => {
  const s = await work(t, `clock rate=200 duration=1 audio=48000\nf = faust()\nspk = audio_out(gain=0.5)\nf.out1 -> spk.left`)
  const out = await s.render()
  assert.equal(out.nodes['f']!.status, 'ok', out.nodes['f']!.error)
  const plan = buildRtPlan(s.store.current.content, s.store.registry, out, false)
  assert.equal(plan.problems, undefined, JSON.stringify(plan.problems))
  const a = await s.audio()
  assert.ok(a.left.some(x => x !== 0) && a.problems.length === 0, JSON.stringify(a.problems))
})
