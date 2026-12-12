/**
 * Films of a work: the workspace draws each frame (its studio view, on its GPU) and sends it here; the host keeps
 * the frames in order, adds the work's sound (the same deterministic render as the WAV export) and, where ffmpeg
 * is installed, encodes an MP4. Everything goes into the work's folder under films/, named by the revision.
 * A film is tied to one revision: if the work changes before it is finished, finishing is refused (stale), so
 * a film never mixes two versions of a work.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Session } from './session.ts'

type Film = { id: string; dir: string; node: string; fps: number; width: number; height: number; frames: number; next: number; revision: number; hash: string; ext: string; at: string; t0: number; times: number[]; camera: { yaw: number; pitch: number } | null; blur: number; keepFrames: boolean }
const films = new Map<string, Film>()
const PNG = [0x89, 0x50, 0x4e, 0x47], JPEG = [0xff, 0xd8, 0xff]
const MAX_FRAMES = 36000

function ffmpeg(): string | null {
  const bin = process.env.RENAT_FFMPEG || 'ffmpeg'
  const r = spawnSync(bin, ['-version'], { stdio: 'ignore' })
  return r.status === 0 ? bin : null
}

export function startFilm(session: Session, o: { node?: unknown; fps?: unknown; width?: unknown; height?: unknown; revision?: unknown; hash?: unknown; camera?: unknown; blur?: unknown; keepFrames?: unknown }):
  { ok: true; id: string; frames: number; dir: string } | { ok: false; message: string } {
  const head = session.store.current.head, content = session.store.current.content
  if (o.revision !== head.revision || o.hash !== head.hash) return { ok: false, message: 'stale: the work changed; open it again' }
  const node = String(o.node ?? ''), fps = Number(o.fps), width = Number(o.width), height = Number(o.height)
  if (!content.nodes[node]) return { ok: false, message: `no node ${node}` }
  if (!Number.isInteger(fps) || fps < 1 || fps > 120) return { ok: false, message: 'fps: a whole number 1..120' }
  if (![width, height].every(v => Number.isInteger(v) && v >= 16 && v <= 4096 && v % 2 === 0)) return { ok: false, message: 'width and height: even whole numbers 16..4096' }
  const frames = Math.ceil(content.clock.duration_s * fps - 1e-9)
  if (frames > MAX_FRAMES) return { ok: false, message: `too many frames (${frames} > ${MAX_FRAMES})` }
  // the viewing angle the workspace filmed from (a view setting, not part of the work): kept so the film can be made again
  const c = o.camera as { yaw?: unknown; pitch?: unknown } | undefined
  const camera = c && Number.isFinite(Number(c.yaw)) && Number.isFinite(Number(c.pitch)) ? { yaw: Number(c.yaw), pitch: Number(c.pitch) } : null
  // motion blur: instants averaged per frame over a half-frame shutter (1 = none)
  const blur = o.blur === undefined ? 1 : Number(o.blur)
  if (!Number.isInteger(blur) || blur < 1 || blur > 32) return { ok: false, message: 'blur: a whole number 1..32 (instants per frame)' }
  const id = Math.random().toString(36).slice(2, 10)
  const name = (content.title || 'work').normalize('NFC').replace(/[^\p{L}\p{N} _.-]/gu, '_').trim() || 'work'
  const dir = join(session.store.dir, 'films', `${name}-${head.hash.slice(0, 8)}-${node}-${id}`)
  mkdirSync(dir, { recursive: true })
  films.set(id, { id, dir, node, fps, width, height, frames, next: 0, revision: head.revision, hash: head.hash, ext: '', at: new Date().toISOString(), t0: Date.now(), times: [], camera, blur, keepFrames: o.keepFrames === true })
  return { ok: true, id, frames, dir }
}

/**
 * How the frames came (not part of the film: it differs from run to run): seconds to the first frame, the time
 * between frames (median, 90th percentile, longest) and the frames that took longest, so a slow film can be read.
 */
function paceOf(times: number[]): { first_s: number; between_ms: { median: number; p90: number; max: number }; slowest: number[] } | null {
  if (!times.length) return null
  const d = times.slice(1).map((t, i) => t - times[i]!), s = [...d].sort((a, b) => a - b), q = (x: number) => s.length ? s[Math.min(s.length - 1, Math.floor(x * s.length))]! : 0
  const slowest = d.map((v, i) => [v, i + 1] as const).sort((a, b) => b[0] - a[0]).slice(0, 5).map(x => x[1])
  return { first_s: Math.round(times[0]! / 100) / 10, between_ms: { median: q(0.5), p90: q(0.9), max: s.length ? s[s.length - 1]! : 0 }, slowest }
}

/** Frames arrive in order (a missing or repeated frame is an error, not a silent gap). */
export function filmFrame(id: string, index: number, bytes: Uint8Array): { ok: true; next: number } | { ok: false; message: string } {
  const f = films.get(id)
  if (!f) return { ok: false, message: 'unknown film' }
  if (index !== f.next) return { ok: false, message: `expected frame ${f.next}, got ${index}` }
  const isPng = PNG.every((b, i) => bytes[i] === b), isJpeg = JPEG.every((b, i) => bytes[i] === b)
  if (!isPng && !isJpeg) return { ok: false, message: 'a frame must be a PNG or JPEG image' }
  const ext = isPng ? 'png' : 'jpg'
  if (f.ext && f.ext !== ext) return { ok: false, message: 'all frames must have the same format' }
  f.ext = ext
  writeFileSync(join(f.dir, `frame-${String(index).padStart(5, '0')}.${ext}`), bytes)
  f.times.push(Date.now() - f.t0)
  f.next++
  return { ok: true, next: f.next }
}

export async function finishFilm(session: Session, id: string):
  Promise<{ ok: true; id: string; dir: string; frames: number; mp4: boolean; seconds: number; framesKept: boolean; problems: { node: string; message: string }[]; encoder?: string } | { ok: false; message: string }> {
  const f = films.get(id)
  if (!f) return { ok: false, message: 'unknown film' }
  const head = session.store.current.head
  if (head.revision !== f.revision || head.hash !== f.hash) { films.delete(id); return { ok: false, message: 'stale: the work changed while filming; the frames are kept but not finished' } }
  if (f.next !== f.frames) return { ok: false, message: `${f.frames - f.next} frames missing` }
  films.delete(id)
  const wav = await session.exportWav({ hash: f.hash, bits: 32 })
  const problems = wav.ok ? wav.problems : [{ node: '-', message: `no sound: ${wav.message}` }]
  if (wav.ok) writeFileSync(join(f.dir, 'sound.wav'), wav.bytes)
  const seconds = f.frames / f.fps
  const bin = ffmpeg()
  let mp4 = false, encoder: string | undefined
  if (bin) {
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(f.fps), '-i', join(f.dir, `frame-%05d.${f.ext}`),
      ...(wav.ok ? ['-i', join(f.dir, 'sound.wav')] : []),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
      ...(wav.ok ? ['-c:a', 'aac', '-b:a', '320k', '-t', String(seconds)] : []), join(f.dir, 'film.mp4')]
    const r = spawnSync(bin, args, { encoding: 'utf8' })
    mp4 = r.status === 0
    encoder = mp4 ? 'ffmpeg libx264 crf 16 + aac 320k' : `ffmpeg failed: ${(r.stderr || '').slice(0, 400)}`
    if (!mp4) problems.push({ node: '-', message: encoder })
  }
  // the frames: kept when asked (an image sequence for post-production) or when there is no MP4 to stand for them;
  // otherwise removed once the MP4 has every frame (a minute of 1080p would leave gigabytes of PNG behind)
  let framesKept = true
  if (mp4 && !f.keepFrames && bin) {
    const probe = spawnSync(bin.replace(/ffmpeg(\.exe)?$/i, m => m.replace('ffmpeg', 'ffprobe')), ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', join(f.dir, 'film.mp4')], { encoding: 'utf8' })
    if (probe.status === 0 && Number(probe.stdout.trim()) === f.frames) {
      for (let i = 0; i < f.frames; i++) rmSync(join(f.dir, `frame-${String(i).padStart(5, '0')}.${f.ext}`), { force: true })
      framesKept = false
    } else problems.push({ node: '-', message: `frames kept: the MP4 could not be checked to hold all ${f.frames} frames` })
  }
  writeFileSync(join(f.dir, 'film.json'), JSON.stringify({
    work: session.store.current.content.title, revision: f.revision, hash: f.hash, node: f.node, fps: f.fps, width: f.width, height: f.height, camera: f.camera, blur: f.blur, shutter: f.blur > 1 ? '180 degrees' : null,
    frames: f.frames, seconds, frame_files: framesKept ? `frame-%05d.${f.ext}` : null, sound: wav.ok ? 'sound.wav' : null, mp4: mp4 ? 'film.mp4' : null, encoder: encoder ?? null,
    started: f.at, finished: new Date().toISOString(), pace: paceOf(f.times), problems
  }, null, 1))
  return { ok: true, id: basename(f.dir), dir: f.dir, frames: f.frames, mp4, seconds, framesKept, problems, ...(encoder ? { encoder } : {}) }
}

export function cancelFilm(id: string): { ok: true } {
  const f = films.get(id)
  if (f) { films.delete(id); rmSync(f.dir, { recursive: true, force: true }) }
  return { ok: true }
}

/** The films in the work's folder (newest first), as their records say; a film without a record is unfinished. */
export function listFilms(session: Session): { id: string; work: string; revision: number; hash: string; node: string; fps: number; width: number; height: number; frames: number; seconds: number; mp4: boolean; finished: string; current: boolean }[] {
  const root = join(session.store.dir, 'films')
  if (!existsSync(root)) return []
  const head = session.store.current.head
  const out = []
  for (const d of readdirSync(root)) {
    const f = join(root, d, 'film.json')
    if (!existsSync(f)) continue
    try {
      const m = JSON.parse(readFileSync(f, 'utf8'))
      out.push({ id: d, work: m.work, revision: m.revision, hash: m.hash, node: m.node, fps: m.fps, width: m.width, height: m.height, frames: m.frames, seconds: m.seconds, mp4: !!m.mp4, finished: m.finished, current: m.hash === head.hash })
    } catch { /* a damaged record: not listed */ }
  }
  return out.sort((a, b) => (a.finished < b.finished ? 1 : -1))
}

/** One file of a film (its MP4, sound or a frame), by the film's folder name; nothing outside that folder. */
export function filmFile(session: Session, id: string, name: string): { bytes: Uint8Array; type: string } | null {
  if (!/^[^/\\]+$/.test(id) || id === '.' || id === '..' || !/^(film\.mp4|sound\.wav|film\.json|frame-\d{5}\.(png|jpg))$/.test(name)) return null
  const p = join(session.store.dir, 'films', id, name)
  if (!existsSync(p)) return null
  const type = name.endsWith('.mp4') ? 'video/mp4' : name.endsWith('.wav') ? 'audio/wav' : name.endsWith('.json') ? 'application/json' : name.endsWith('.png') ? 'image/png' : 'image/jpeg'
  return { bytes: new Uint8Array(readFileSync(p)), type }
}
