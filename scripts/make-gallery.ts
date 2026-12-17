/**
 * The example works, ready to open: `node scripts/make-gallery.ts <folder>` makes one work per piece under <folder>
 * (a work already there is left as it is: the person may have changed it). The start page (src/host/home.ts) calls
 * this for "RENAT Works/예제" on its first run, so nobody has to know which script makes what.
 *
 *   Pulse Lattice, Lumen Drift, Struck Pile, Murmur  ← scripts/pieces/*.act, as a person would type them
 *   Listening Glass                                    ← its .act, with a sample audience (a soft tone each second)
 *                                                        kept as the take the microphone replaces when live
 *   Shown Material                                     ← scripts/trials/shown-material.ts (the law is learned from a
 *                                                        shown motion; ~6 s)
 *   Shaped by Goals                                    ← scripts/trials/shaped-by-goals.ts (three reached goals on the
 *                                                        intention pad; ~25 s on 2 cores)
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { lowerAct, lowerActReady } from '../src/core/act.ts'
import { Session } from '../src/host/session.ts'

const ROOT = resolve(fileURLToPath(import.meta.url), '../..')
export interface GalleryPiece { folder: string; title: string; kind: { ko: string; en: string }; about: { ko: string; en: string }; act?: string; trial?: string; slow?: boolean }
export const GALLERY: GalleryPiece[] = JSON.parse(readFileSync(join(ROOT, 'scripts/pieces/gallery.json'), 'utf8'))

/** A sample audience: a soft 880 Hz tone of 80 ms every second, 12 s at 48 kHz (raw f32, as a recorded take). */
function audience(): Buffer {
  const sr = 48000, n = 12 * sr, a = new Float32Array(n)
  for (let s = 0; s < 12; s++) for (let i = 0; i < 0.08 * sr; i++) {
    const t = i / sr, env = Math.sin(Math.PI * t / 0.08) ** 2
    a[s * sr + 2400 + i] = 0.25 * env * Math.sin(2 * Math.PI * 880 * t)
  }
  return Buffer.from(a.buffer)
}

async function fromAct(dir: string, p: GalleryPiece) {
  const id = p.folder.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'work'
  const s = Session.create(dir, id, p.title)
  try {
    let text = readFileSync(join(ROOT, 'scripts/pieces', p.act!), 'utf8')
    if (text.includes('{AUDIENCE}')) text = text.replace('{AUDIENCE}', s.saveAsset(audience()).hash)
    const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, text))
    if (!low.ok) throw new Error(`${p.title}: ${JSON.stringify(low.errors)}`)
    const h = s.store.current.head
    const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: `act: ${p.act}`, ops: low.ops })
    if (!r.ok) throw new Error(`${p.title}: ${JSON.stringify(r)}`)
  } finally { s.close() }
}

/** Make the works that are missing under `root`; returns what it made and what was already there. */
export async function makeGallery(root: string, opts: { slow?: boolean } = {}): Promise<{ made: string[]; kept: string[] }> {
  const made: string[] = [], kept: string[] = []
  for (const p of GALLERY) {
    // slow pieces (a real search inside) can be left for later: `slow: false` skips them
    if (p.slow && opts.slow === false) continue
    const dir = join(root, p.folder)
    if (existsSync(join(dir, 'journal.jsonl')) || existsSync(join(dir, 'work.json'))) { kept.push(p.folder); continue }
    if (p.act) await fromAct(dir, p)
    else {
      // made beside, then moved into place: the start page never lists a work while it is being made
      const tmp = `${dir}.making-${process.pid}`
      // (a child process, awaited without blocking: the start page keeps answering while a slow one is made)
      const r = await new Promise<{ status: number | null; out: string }>(ok => {
        const c = spawn(process.execPath, [join(ROOT, p.trial!), tmp], { cwd: ROOT })
        let out = ''; c.stdout.on('data', d => { out += d }); c.stderr.on('data', d => { out += d })
        c.on('close', status => ok({ status, out })); c.on('error', e => ok({ status: 1, out: String(e) }))
      })
      if (r.status !== 0) throw new Error(`${p.title}: ${r.out}`.slice(0, 2000))
      renameSync(tmp, dir)
    }
    made.push(p.folder)
  }
  writeFileSync(join(root, 'gallery.json'), JSON.stringify(GALLERY.map(({ folder, title, kind, about }) => ({ folder, title, kind, about })), null, 1))
  return { made, kept }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv[2]
  if (!root) { console.error('usage: node scripts/make-gallery.ts <folder>'); process.exit(2) }
  console.log(JSON.stringify(await makeGallery(resolve(root))))
}
