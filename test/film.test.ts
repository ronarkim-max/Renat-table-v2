import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Session } from '../src/host/session.ts'
import { cancelFilm, filmFile, filmFrame, finishFilm, listFilms, startFilm } from '../src/host/film.ts'
import { encodePng } from '../src/host/png.ts'
import type { Op } from '../src/core/types.ts'

function work(dir: string) {
  const s = Session.create(dir, 'film', 'Film test')
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
    ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
  const edge = (k: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: k, from: { node: a, port: ap }, to: { node: b, port: bp } } })
  const ops: Op[] = [...['sweep_tube', 'mesh_view', 'oscillator', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
    { op: 'setClock', rate_hz: 100, duration_s: 0.5, audio_hz: 8000 } as Op,
    node('form', 'sweep_tube', {}), node('show', 'mesh_view', { render: 'studio' }), edge('e0', 'form', 'mesh', 'show', 'mesh'),
    node('tone', 'oscillator', { freq: 220, amp: 0.3 }, 'audio'), node('spk', 'audio_out', {}), edge('e1', 'tone', 'out', 'spk', 'left'), edge('e2', 'tone', 'out', 'spk', 'right')]
  const h = s.store.current.head
  const r = s.commit({ commandId: 'c0', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'film', ops }) as any
  assert.ok(r.ok, r.message)
  return s
}
const frame = (v: number) => encodePng(16, 16, new Uint8Array(16 * 16 * 4).fill(v))

test('film: frames in order, the work\'s sound, an MP4 where ffmpeg is; tied to one revision', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'film-'))
  try {
    const s = work(dir), head = s.store.current.head
    assert.equal(startFilm(s, { node: 'show', fps: 10, width: 16, height: 16, revision: head.revision - 1, hash: head.hash }).ok, false, 'an old revision is refused')
    assert.equal(startFilm(s, { node: 'show', fps: 10, width: 15, height: 16, revision: head.revision, hash: head.hash }).ok, false, 'odd sizes are refused (H.264)')
    assert.equal(startFilm(s, { node: 'show', fps: 10, width: 16, height: 16, revision: head.revision, hash: head.hash, blur: 0 }).ok, false, 'blur is 1..32 instants')
    const f = startFilm(s, { node: 'show', fps: 10, width: 16, height: 16, revision: head.revision, hash: head.hash, camera: { yaw: 0.25, pitch: 0.4 }, keepFrames: true })
    assert.ok(f.ok); if (!f.ok) return
    assert.equal(f.frames, 5)
    assert.equal(filmFrame(f.id, 1, frame(10)).ok, false, 'a frame out of order is an error, not a gap')
    assert.equal(filmFrame(f.id, 0, new Uint8Array([1, 2, 3, 4])).ok, false, 'not an image')
    for (let i = 0; i < 4; i++) assert.ok(filmFrame(f.id, i, frame(i * 40)).ok)
    const early = await finishFilm(s, f.id)
    assert.equal(early.ok, false, 'a missing frame is an error'); if (early.ok) return
    assert.match(early.message, /1 frames missing/)
    assert.ok(filmFrame(f.id, 4, frame(200)).ok)
    const done = await finishFilm(s, f.id)
    assert.ok(done.ok, done.ok ? '' : done.message); if (!done.ok) return
    const files = readdirSync(done.dir)
    assert.deepEqual(files.filter(x => x.startsWith('frame-')).length, 5)
    assert.ok(files.includes('sound.wav') && files.includes('film.json'))
    // the film's sound is the work's sound export of that revision, byte for byte (one render of the sound, not two)
    const wav = await s.exportWav({ hash: head.hash, bits: 32 })
    assert.ok(wav.ok)
    if (wav.ok) assert.deepEqual(new Uint8Array(readFileSync(join(done.dir, 'sound.wav'))), wav.bytes)
    const meta = JSON.parse(readFileSync(join(done.dir, 'film.json'), 'utf8'))
    assert.equal(meta.hash, head.hash); assert.equal(meta.frames, 5); assert.equal(meta.fps, 10)
    assert.deepEqual(meta.camera, { yaw: 0.25, pitch: 0.4 }, 'the angle it was filmed from, to make it again')
    assert.equal(meta.blur, 1)
    // listed with its revision, the current one; its files served, nothing outside its folder
    const list = listFilms(s)
    assert.equal(list.length, 1); assert.equal(list[0]!.id, done.id); assert.equal(list[0]!.current, true); assert.equal(list[0]!.frames, 5)
    assert.equal(filmFile(s, done.id, 'sound.wav')?.type, 'audio/wav')
    assert.equal(filmFile(s, done.id, '../film.json'), null)
    assert.equal(filmFile(s, '..', 'film.json'), null)
    assert.equal(filmFile(s, done.id, 'secret.txt'), null)
    const ff = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0
    assert.equal(done.mp4, ff, 'an MP4 exactly when ffmpeg is installed')
    if (ff) {
      assert.ok(existsSync(join(done.dir, 'film.mp4')))
      const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,nb_frames', '-of', 'json', join(done.dir, 'film.mp4')], { encoding: 'utf8' })
      if (probe.status === 0) {
        const st = JSON.parse(probe.stdout).streams as { codec_type: string; nb_frames?: string }[]
        assert.ok(st.some(x => x.codec_type === 'video' && Number(x.nb_frames) === 5), probe.stdout)
        assert.ok(st.some(x => x.codec_type === 'audio'), 'the sound is in the film')
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('film: without "keep frames" the frames go once the MP4 is checked to hold them all; with no MP4 they stay', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'film-'))
  try {
    const s = work(dir), head = s.store.current.head
    const f = startFilm(s, { node: 'show', fps: 10, width: 16, height: 16, revision: head.revision, hash: head.hash })
    assert.ok(f.ok); if (!f.ok) return
    for (let i = 0; i < 5; i++) assert.ok(filmFrame(f.id, i, frame(i * 30)).ok)
    const done = await finishFilm(s, f.id)
    assert.ok(done.ok); if (!done.ok) return
    const left = readdirSync(done.dir).filter(x => x.startsWith('frame-')).length
    const meta = JSON.parse(readFileSync(join(done.dir, 'film.json'), 'utf8'))
    if (done.mp4) {
      assert.equal(left, 0, 'the MP4 holds every frame: the PNG frames are not kept')
      assert.equal(done.framesKept, false); assert.equal(meta.frame_files, null)
      assert.equal(filmFile(s, done.id, 'frame-00000.png'), null)
      assert.ok(filmFile(s, done.id, 'film.mp4'))
    } else {
      assert.equal(left, 5, 'without an MP4 the frames are the film: kept')
      assert.equal(done.framesKept, true)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('film: a work changed while filming is not finished (no film of two versions); cancel removes the frames', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'film-'))
  try {
    const s = work(dir), head = s.store.current.head
    const f = startFilm(s, { node: 'show', fps: 10, width: 16, height: 16, revision: head.revision, hash: head.hash })
    assert.ok(f.ok); if (!f.ok) return
    for (let i = 0; i < 5; i++) filmFrame(f.id, i, frame(i))
    const h = s.store.current.head
    assert.ok((s.commit({ commandId: 'c1', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'edit', ops: [{ op: 'setParam', node: 'tone', param: 'freq', value: 330 } as Op] }) as any).ok)
    const r = await finishFilm(s, f.id)
    assert.equal(r.ok, false); if (r.ok) return
    assert.match(r.message, /stale/)
    const h2 = s.store.current.head
    const g = startFilm(s, { node: 'show', fps: 10, width: 16, height: 16, revision: h2.revision, hash: h2.hash })
    assert.ok(g.ok); if (!g.ok) return
    filmFrame(g.id, 0, frame(1))
    cancelFilm(g.id)
    assert.equal(existsSync(g.dir), false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
