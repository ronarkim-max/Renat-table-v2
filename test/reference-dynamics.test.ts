import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { lowerAct } from '../src/core/act.ts'
import { Session } from '../src/host/session.ts'
import { referenceView } from '../src/host/reference-view.ts'
import { renderStudy } from '../scripts/render-study.ts'
import { verifyStudy } from '../scripts/replay-study.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { tmp } from './helpers.ts'

const timed = `clock rate=192 duration=0.5 audio=48000 frame=24
a = oscillator(freq=277.183, amp=0.12) @audio
sp = audio_out()
a -> sp.left, sp.right
body = field_mesh(field="min(length(p + vec3(0.42, 0.0, 0.0))-0.38, length(p - vec3(0.42, 0.0, 0.0))-0.25-0.18*cos(t*9.4))", size=1.1, res=18)
eye = mesh_view(scale=0.8, hue=0.4)
body.mesh -> eye.mesh`
const noRust = process.env.RENAT_RUST === '0' || !RustEngine.locate()
const camera = { width: 144, height: 144 }

test('a changing implicit surface reaches observed frames, replay and the live field evaluator', { skip: noRust }, async t => {
  const d = join(tmp(t), 'timed')
  const r = await renderStudy(d, timed, null, 'eye', 144, 144)
  const rgb = readFileSync(join(d, 'screen.rgb')), stride = 144 * 144 * 3
  const frame = (i: number) => rgb.subarray(i * stride, (i + 1) * stride)
  assert.ok(!frame(0).equals(frame(6)), 'observed a static object from a changing surface')
  assert.equal((await verifyStudy(d)).rgb, r.media.rgb)
  const s = Session.open(join(d, 'work'))
  t.after(() => s.close())
  const at0 = await s.fieldMeshAt('body', 0), at6 = await s.fieldMeshAt('body', .25)
  assert.ok(at0.ok && at6.ok && at0.uses_time && at0.faces.length !== at6.faces.length)
  const batch = await referenceView(s, 'eye', s.store.current.head)
  const shot = await batch.frame(.25, camera)
  assert.deepEqual(Buffer.from(shot.rgba.filter((_, i) => i % 4 !== 3)), frame(6))
  const pending = batch.frame(.375, camera)
  const h = s.store.current.head
  const edit = lowerAct(s.store.current.content, s.store.registry, 'body.size = 1.3')
  assert.ok(edit.ok)
  assert.ok(s.commit({ origin: 'human', commandId: 'edit', expectedHash: h.hash, expectedRevision: h.revision, label: 'edit', ops: edit.ops }).ok)
  await assert.rejects(pending, /stale/)
})

test('a warm observation must not certify a recording that no longer matches its pin', async t => {
  const dir = tmp(t), s = Session.create(dir, 'asset')
  t.after(() => s.close())
  const data = Buffer.from(Float32Array.from({ length: 24000 }, (_, i) => Math.sin(i/16)*.41).buffer)
  const key = s.saveAsset(data).hash
  const text = `clock rate=120 duration=0.5 audio=48000 frame=24
tone = take(asset="` + key + `", rate_hz=48000) @audio
out = audio_out()
tone -> out.left, out.right
body = sweep_tube(segments=16)
eye = mesh_view()
body.mesh -> eye.mesh`
  const h = s.store.current.head
  const r = lowerAct(s.store.current.content, s.store.registry, text)
  assert.ok(r.ok)
  assert.ok(s.commit({ origin: 'human', commandId: 'new', expectedHash: h.hash, expectedRevision: h.revision, label: 'add', ops: r.ops }).ok)
  const head = s.store.current.head
  const v = await referenceView(s, 'eye', head)
  assert.ok(v.stereo().left.some(x => x !== 0))
  writeFileSync(join(dir, 'assets', key + '.f32'), Buffer.alloc(data.length))
  await assert.rejects(referenceView(s, 'eye', head), /asset|recording|take/)
  s.saveAsset(data)
  const recovered = await referenceView(s, 'eye', head)
  assert.deepEqual(recovered.stereo().left, v.stereo().left)
})
