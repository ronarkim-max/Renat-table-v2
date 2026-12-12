/**
 * Render a native Act work and one proposed edit in a new project. A study is a portable
 * observation of that project, never a second editable document or an automatic approval.
 *   node scripts/render-study.ts NEW_DIRECTORY BASE.act EDIT.act|- VIEW_ID [WIDTH HEIGHT]
 * The last file written, observation.json, is the only completion receipt. No network or GPU.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { lowerAct, lowerActReady } from '../src/core/act.ts'
import { measure } from '../src/core/loudness.ts'
import { referenceView } from '../src/host/reference-view.ts'
import { encodeWav } from '../src/core/wav.ts'
import type { Op } from '../src/core/types.ts'
import { Session } from '../src/host/session.ts'

const digest = (x: string | Uint8Array) => createHash('sha256').update(x).digest('hex')
const origin = 'tool:study'

async function apply(s: Session, text: string, label: string): Promise<Op[]> {
  const { head, content } = s.store.current
  const r = await lowerActReady(() => lowerAct(content, s.store.registry, text))
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  if (r.ops.length === 0) throw new Error('expected a real edit')
  const cmd = { origin, expectedHash: head.hash, expectedRevision: head.revision, commandId: label, label, ops: r.ops }
  const pv = s.store.preview(cmd)
  if (!pv.ok) throw new Error(pv.message)
  const bad = await s.badShapes(r.ops)
  if (bad.length) throw new Error(JSON.stringify(bad))
  const ack = s.commit(cmd)
  if (!ack.ok) throw new Error(ack.message)
  assert.deepEqual(s.store.current.content, pv.next, 'preview differed from commit')
  return r.ops
}

/** One observation path for the editor's native fields, probes and study media. */
export async function studyView(s: Session, view: string) {
  const { content, head } = s.store.current
  const fps = content.clock.frame_hz
  if (!fps || !Number.isSafeInteger(fps) || !Number.isSafeInteger(content.clock.duration_s * fps))
    throw new Error('expected a complete frame clock')
  const batch = await referenceView(s, view, head)
  return { ...batch, fps, frames: content.clock.duration_s * fps }
}

/** Stream one frame at a time. Rendering a previous project does not compile its Act against new primitives. */
export async function observeScreen(scene: Awaited<ReturnType<typeof studyView>>, width: number, height: number, sink?: (rgb: Uint8Array) => void) {
  const { frames, fps } = scene
  if (![width, height].every(n => Number.isSafeInteger(n) && n >= 32 && n <= 1920) ||
      frames * width * height > 500_000_000) throw new Error('invalid size or study exceeds offline frame budget')
  const pixels = createHash('sha256'), rgb = new Uint8Array(width * height * 3)
  let visibleFrames = 0
  for (let i = 0; i < frames; i++) {
    const { rgba } = await scene.frame(i / fps, { width, height })
    for (let j = 0, b = 0; j < rgba.length; j += 4) {
      rgb[b++] = rgba[j]!; rgb[b++] = rgba[j + 1]!; rgb[b++] = rgba[j + 2]!
    }
    if (rgb.some(x => x > 0)) visibleFrames++
    pixels.update(rgb)
    sink?.(rgb)
  }
  return { visibleFrames, hash: pixels.digest('hex') }
}

export async function renderStudy(dir: string, score: string, edit: string | null, view: string, width = 160, height = 160) {
  if (![width, height].every(n => Number.isSafeInteger(n) && n >= 32 && n <= 1920)) throw new Error('invalid study resolution')
  const started = performance.now()
  mkdirSync(dir)
  const save = (name: string, data: string | Uint8Array) => writeFileSync(join(dir, name), data, { flag: 'wx' })
  save('score.act', score)
  if (edit !== null) save('edit.act', edit)
  const project = join(dir, 'work')
  let s = Session.create(project, 'study-' + digest(score).slice(0, 16), 'Study')
  try {
    await apply(s, score, 'base')
    const base = s.store.current.head
    const change = edit === null ? [] : await apply(s, edit, 'candidate')
    const { head, content } = s.store.current
    if (change.length) assert.notEqual(head.hash, base.hash, 'candidate did not change the work')
    const { rate_hz: cr, duration_s: seconds, frame_hz: fps } = content.clock
    assert.ok(fps && Number.isSafeInteger(fps) && Number.isSafeInteger(seconds * fps) && Number.isSafeInteger(cr / fps), 'use full frames and integral control ticks per frame')
    const frames = seconds * fps
    if (frames * width * height > 500_000_000) throw new Error('study exceeds offline frame budget')
    const scene = await studyView(s, view)
    const art = await s.completeAudio()
    assert.equal(art.revisionHash, head.hash)
    const sr = art.rate
    const wave = encodeWav([art.left, art.right], sr, 16)
    const levels = measure(art.left, art.right, sr)
    let batchPeakError = 0
    assert.equal(art.left.length, scene.stamp.samples)
    assert.equal(art.right.length, scene.stamp.samples)
    assert.equal(sr, scene.stamp.audioRate)
    for (let start = 0; start < art.left.length; start += 65536) {
      const { left, right } = scene.stereo(start, Math.min(start + 65536, art.left.length))
      for (let i = 0; i < left.length; i++) {
        batchPeakError = Math.max(batchPeakError, Math.abs(left[i]! - art.left[start+i]!),
          Math.abs(right[i]! - art.right[start+i]!))
      }
    }
    assert.ok(Number.isFinite(batchPeakError), 'non-finite speaker output')
    const engine = s.lastAudioEngine.engine
    save('master.wav', wave.bytes)
    const wavHash = digest(wave.bytes)
    const soundMs = performance.now() - started
    const fd = openSync(join(dir, 'screen.rgb'), 'wx')
    let picture: Awaited<ReturnType<typeof observeScreen>>
    try {
      picture = await observeScreen(scene, width, height, rgb => writeFileSync(fd, rgb))
    } finally { closeSync(fd) }
    const rasterMs = performance.now() - started - soundMs
    s.close()
    s = Session.open(project)
    assert.equal(s.store.current.head.hash, head.hash, 'reopen')
    const replay = await s.exportWav({ bits: 16 })
    if (!replay.ok) throw new Error(replay.message)
    assert.equal(replay.revisionHash, head.hash)
    assert.equal(digest(replay.bytes), wavHash, 'reopened export changed')
    if (change.length) {
      assert.equal(s.undo(origin).ok, true)
      assert.equal(s.store.current.head.hash, base.hash)
      assert.equal(s.redo(origin).ok, true)
      assert.equal(s.store.current.head.hash, head.hash)
    }
    const receipt = {
      schema: 'renat.study/1', base, head, origin, change, nodes: Object.keys(content.nodes).length,
      media: { score: digest(score), edit: edit === null ? null : digest(edit), wav: wavHash, rgb: picture.hash },
      sound: { sr, channels: 2, bits: 16, engine, batchPeakError, clipped: wave.clipped, ...levels },
      screen: { view, width, height, frames, fps, format: 'rgb24', visibleFrames: picture.visibleFrames, camera: [.6, .5] },
      replay: { reopened: true, sameWav: true, undoRedo: change.length ? true : null },
      ms: { throughAudio: Math.round(soundMs), raster: Math.round(rasterMs), total: Math.round(performance.now() - started) },
    }
    save('observation.json', JSON.stringify(receipt, null, 2) + '\n')
    return receipt
  } finally { s.close() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [dest, base, delta, view, w, h] = process.argv.slice(2)
  if (!dest || !base || !delta || !view) throw new Error('expected NEW_DIRECTORY BASE.act EDIT.act|- VIEW_ID [WIDTH HEIGHT]')
  const result = await renderStudy(dest, readFileSync(base, 'utf8'), delta === '-' ? null : readFileSync(delta, 'utf8'), view,
    w ? Number(w) : undefined, h ? Number(h) : undefined)
  console.log(JSON.stringify(result))
}
