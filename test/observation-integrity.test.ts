import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { lowerAct } from '../src/core/act.ts'
import { Session } from '../src/host/session.ts'
import { tmp } from './helpers.ts'

function edit(s: Session, text: string) {
  const { head, content } = s.store.current
  const r = lowerAct(content, s.store.registry, text)
  assert.ok(r.ok, JSON.stringify(r))
  const a = s.commit({ commandId: 'set-'+head.revision, origin: 'human', expectedRevision: head.revision,
    expectedHash: head.hash, label: 'expression', ops: r.ops })
  assert.ok(a.ok, JSON.stringify(a))
}

const sweep = { node: 'out', param: 'gain', values: [.12, .17], output: { node: 'out', port: 'out_left' } }
async function observe(s: Session) {
  const p = await s.probe('out', 'out_left')
  const q = await s.sweep(sweep, 'human')
  const z = await s.sensitivity(sweep)
  const count = q.ok ? q.sweep.candidates.filter(x => !!x.features).length : 0
  let loud
  try { loud = (await s.loudness()).integrated_lufs !== null } catch { loud = false }
  return { probe: p.ok, candidates: count, sensitivity: z.ok, loud }
}
const heard = { probe: true, candidates: 2, sensitivity: true, loud: true }
const absent = { probe: false, candidates: 0, sensitivity: false, loud: false }

test('a recording lost after measurement invalidates observations as well as the WAV', async t => {
  const dir = tmp(t), s = Session.create(dir, 'stored')
  t.after(() => s.close())
  const data = Buffer.from(Float32Array.from({ length: 24000 }, (_, i) => Math.sin(i/16) * .41).buffer)
  const key = s.saveAsset(data).hash
  edit(s, 'clock rate=120 duration=0.5 audio=48000\ntone = take(asset="' + key + '", rate_hz=48000) @audio\nout = audio_out()\ntone -> out.left, out.right')
  assert.deepEqual(await observe(s), heard)
  writeFileSync(join(dir, 'assets', key + '.f32'), Buffer.alloc(data.length))
  assert.deepEqual(await observe(s), absent)
  s.saveAsset(data)
  assert.deepEqual(await observe(s), heard)
})

test('a stale audition after a bad Faust edit is never evidence for a measurement', async t => {
  const s = Session.create(tmp(t), 'recent')
  t.after(() => s.close())
  edit(s, 'clock rate=120 duration=0.5 audio=48000\nosc = oscillator(freq=320)\ninstrument = faust(code="process = _ * 0.35;")\nout = audio_out()\nosc -> instrument.in1\ninstrument.out1 -> out.left, out.right')
  assert.deepEqual(await observe(s), heard)
  edit(s, 'instrument.code = "process = os.osc(;"')
  assert.deepEqual(await observe(s), absent)
  edit(s, 'instrument.code = "process = _ * 0.21;"')
  assert.deepEqual(await observe(s), heard)
})
