/**
 * Revision consistency of a world's contact observation (V2-IMPL-48): an edit changes the render hash and the contacts;
 * undo gives both back exactly (the same events, bit for bit).   node scripts/research/observe-revision.ts <still-life work dir>
 */
import { Session } from '../../src/host/session.ts'
const s = Session.open(process.argv[2]!)
const a = (await s.worldEvents('show', { kind: 'strike', limit: 1e9 }))!
console.log('A', s.store.current.head.revision, a.hash.slice(0, 12), a.total)
const h = s.store.current.head
const r = s.commit({ commandId: 'dbg2' + Date.now(), expectedRevision: h.revision, expectedHash: h.hash, origin: 'ai', label: 'bounce', ops: [{ op: 'setParam', node: 'marbles', param: 'bounce', value: 0.35 } as any] })
console.log('commit', r.ok, s.store.current.head.revision)
const b = (await s.worldEvents('show', { kind: 'strike', limit: 1e9 }))!
console.log('B', s.store.current.head.revision, b.hash.slice(0, 12), b.total, JSON.stringify(b.events) === JSON.stringify(a.events))
const u = s.undo('ai'); console.log('undo', u.ok, s.store.current.head.revision)
const c = (await s.worldEvents('show', { kind: 'strike', limit: 1e9 }))!
console.log('C', c.hash.slice(0, 12), c.total, 'same as A', JSON.stringify(c.events) === JSON.stringify(a.events), c.hash === a.hash)
s.close()
