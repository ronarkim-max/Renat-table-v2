import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderStudy } from '../scripts/render-study.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmp } from './helpers.ts'

const piece = 'clock rate=192 duration=0.25 audio=48000 frame=24\n' +
  'tone = oscillator(freq=220, amp=0.2)\nspk = audio_out()\ntone -> spk.left, spk.right\n' +
  'coil = sweep_tube(segments=32, sides=6)\n' +
  'show = mesh_view(scale=0.7, shape="p + vec3(0.0,0.0,0.5*p.x)")\ncoil.mesh -> show.mesh\n'

test('artist lighting reaches the observed surface, not the soundtrack or the stored original', async t => {
  const root = tmp(t)
  const base = await renderStudy(join(root, 'base'), piece, null, 'show', 96, 96)
  const one = await renderStudy(join(root, 'unlit'), piece, 'show.light = "vec3(0.0,0.0,0.0)"', 'show', 96, 96)
  const two = await renderStudy(join(root, 'rim'), piece, 'show.light = "n * (0.5 + 0.5 * cos(t * 12.0))"', 'show', 96, 96)
  assert.deepEqual(one.base, base.head)
  assert.deepEqual(two.base, base.head)
  assert.equal(base.media.wav, one.media.wav)
  assert.equal(base.media.wav, two.media.wav)
  assert.notEqual(base.media.rgb, one.media.rgb)
  assert.notEqual(one.media.rgb, two.media.rgb)
  const b = readFileSync(join(root, 'rim', 'screen.rgb')), stride = 96 * 96 * 3
  const sum = (i: number) => b.subarray(i * stride, (i + 1) * stride).reduce((a, x) => a + x, 0)
  assert.ok(sum(0) > sum(5) * 2)
  assert.equal(two.replay.undoRedo, true)
})
