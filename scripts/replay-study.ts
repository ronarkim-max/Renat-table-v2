/**
 * Verify the editable work against its observed image and audio hashes, without
 * updating, migrating, or repairing the source. For trusted, locally produced
 * render-study directories only. A raw screen dump is not needed for replay.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Session } from '../src/host/session.ts'
import { observeScreen, studyView, type renderStudy } from './render-study.ts'

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
type Receipt = Awaited<ReturnType<typeof renderStudy>>

export async function verifyStudy(dir: string) {
  const rec: Receipt = JSON.parse(readFileSync(join(dir, 'observation.json'), 'utf8'))
  assert.equal(rec.schema, 'renat.study/1')
  assert.equal(rec.origin, 'tool:study')
  assert.equal(hash(readFileSync(join(dir, 'score.act'))), rec.media.score, 'score')
  assert.equal(rec.change.length ? hash(readFileSync(join(dir, 'edit.act'))) : null, rec.media.edit, 'edit')
  assert.equal(hash(readFileSync(join(dir, 'master.wav'))), rec.media.wav, 'master')
  const scratch = mkdtempSync(join(tmpdir(), 'replay-study-'))
  let s: Session | undefined
  try {
    const project = join(scratch, 'work')
    cpSync(join(dir, 'work'), project, { recursive: true, errorOnExist: true, force: false })
    s = Session.open(project)
    const { head } = s.store.current
    for (const k of ['branch', 'workId', 'hash'] as const) assert.equal(head[k], rec.head[k], k)
    const wav = await s.exportWav({ bits: 16 })
    if (!wav.ok) throw new Error(wav.message)
    assert.equal(wav.revisionHash, head.hash)
    assert.equal(hash(wav.bytes), rec.media.wav, 'replayed WAV')
    const scene = studyView(s, await s.render(), rec.screen.view)
    assert.equal(scene.frames, rec.screen.frames)
    assert.equal(scene.fps, rec.screen.fps)
    const out = await observeScreen(scene, rec.screen.width, rec.screen.height)
    assert.equal(out.hash, rec.media.rgb, 'replayed pixels')
    assert.equal(out.visibleFrames, rec.screen.visibleFrames)
    if (rec.change.length) {
      assert.ok(s.undo(rec.origin).ok)
      assert.equal(s.store.current.head.hash, rec.base.hash)
      assert.ok(s.redo(rec.origin).ok)
      assert.equal(s.store.current.head.hash, rec.head.hash)
    }
    return { head: head.hash, rgb: out.hash, wav: rec.media.wav, frames: scene.frames,
      undoRedo: rec.change.length ? true : null }
  } finally {
    s?.close()
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length < 3) throw new Error('expected study directories')
  for (const dir of process.argv.slice(2)) console.log(JSON.stringify(await verifyStudy(dir)))
}
