import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderStudy } from '../scripts/render-study.ts'
import { verifyStudy } from '../scripts/replay-study.ts'
import { Session } from '../src/host/session.ts'
import { tmp } from './helpers.ts'

const SCORE = `clock rate=192 duration=1 audio=48000 frame=24
reed = oscillator(freq=220, amp=0.3)
spk = audio_out()
reed -> spk.left, spk.right
turn = oscillator(freq=1, amp=0.1)
wire = sweep_tube(segments=48, sides=6)
show = mesh_view(scale=0.6)
turn -> show.scale
wire.mesh -> show.mesh
`

test('separate proposed works start from the same head and preserve the other medium', async t => {
  const root = tmp(t)
  const base = await renderStudy(join(root, 'a'), SCORE, null, 'show', 64, 64)
  const volume = await renderStudy(join(root, 'b'), SCORE, 'spk.gain = 0.25', 'show', 64, 64)
  const picture = await renderStudy(join(root, 'c'), SCORE, 'show.scale = 0.9', 'show', 64, 64)
  for (const variant of [volume, picture]) {
    assert.deepEqual(base.head, variant.base)
    assert.notEqual(variant.head.hash, variant.base.hash)
    assert.ok(variant.replay.sameWav && variant.replay.undoRedo)
    assert.ok(variant.sound.batchPeakError < 1e-6)
    assert.equal(variant.screen.visibleFrames, 24)
  }
  assert.notEqual(volume.media.wav, base.media.wav)
  assert.equal(volume.media.rgb, base.media.rgb)
  assert.notEqual(picture.media.rgb, base.media.rgb)
  assert.equal(picture.media.wav, base.media.wav)
  for (const [file, key] of [['screen.rgb', 'rgb'], ['master.wav', 'wav'], ['score.act', 'score']] as const) {
    assert.equal(createHash('sha256').update(readFileSync(join(root, 'a', file))).digest('hex'), base.media[key])
  }
  await assert.rejects(renderStudy(join(root, 'a'), SCORE, 'show.scale = 0.7', 'show'), /EEXIST/)
  const original = Session.open(join(root, 'a', 'work'))
  try { assert.deepEqual(original.store.current.head, base.head) } finally { original.close() }
})

test('absent output, unsupported view simulation and a no-op never get a completion receipt', async t => {
  const root = tmp(t)
  for (const [id, text, edit, view] of [
    ['picture', SCORE, null, 'missing'],
    ['speaker', SCORE.replace('spk = audio_out()\nreed -> spk.left, spk.right\n', ''), null, 'show'],
    ['empty', SCORE, '# just a comment', 'show'],
    ['broken', SCORE, 'reed.unknown = 42', 'show'],
    ['bad-light', SCORE, 'show.light = "vec3(1.0,"', 'show'],
    ['motion', SCORE.replace('scale=0.6', 'scale=0.6, motion="vec3(0.0, 0.0, -1.0)"'), null, 'show'],
  ] as const) {
    const dir = join(root, id)
    await assert.rejects(renderStudy(dir, text, edit, view, 64, 64))
    assert.equal(existsSync(join(dir, 'observation.json')), false, id)
  }
})

test('replay checks rendered pixels and undo in a private working copy', async t => {
  const dir = join(tmp(t), 'project')
  const receipt = await renderStudy(dir, SCORE, 'show.scale = 0.74', 'show', 64, 64)
  const journal = () => readFileSync(join(dir, 'work', 'journal.jsonl'))
  const before = journal()
  const report = await verifyStudy(dir)
  assert.equal(report.undoRedo, true)
  assert.equal(report.rgb, receipt.media.rgb)
  assert.deepEqual(journal(), before)
  receipt.media.rgb = '0'.repeat(64)
  writeFileSync(join(dir, 'observation.json'), JSON.stringify(receipt))
  await assert.rejects(verifyStudy(dir), /replayed pixels/)
  assert.deepEqual(journal(), before)
})
