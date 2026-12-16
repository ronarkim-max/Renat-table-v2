/**
 * A work from Act text (the same text a person types in the page's Act panel): `node scripts/act-to-work.ts piece.act
 * <folder>`. The folder becomes a new work holding the piece as its first revision (origin human), ready to open with
 * `npm start -- <folder>`. Prints any line the text could not make.
 */
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { lowerAct, lowerActReady } from '../src/core/act.ts'
import { Session } from '../src/host/session.ts'

const [file, dir] = process.argv.slice(2)
if (!file || !dir) { console.error('usage: node scripts/act-to-work.ts piece.act <folder>'); process.exit(2) }
const name = basename(dir), id = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'work'
const s = Session.create(dir, id, name)
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, readFileSync(file, 'utf8')))
if (!low.ok) { console.error(JSON.stringify(low.errors, null, 1)); s.close(); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: `act: ${basename(file)}`, ops: low.ops })
if (!r.ok) { console.error(JSON.stringify(r)); s.close(); process.exit(1) }
const rr = await s.render()
const failed = Object.entries(rr.nodes).filter(([, x]) => x.status !== 'ok' && x.status !== 'cached').map(([k, x]) => `${k}: ${x.error}`)
console.log(JSON.stringify({ work: dir, nodes: Object.keys(s.store.current.content.nodes).length, failed }))
s.close()
process.exit(failed.length ? 1 : 0)
