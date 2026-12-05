/**
 * Local Table host: serves the workspace UI and the command/observation API that the UI, RENAT AI and
 * tools share. Binds to 127.0.0.1 only; every mutating call needs the per-session token (kept in
 * <work>/.table-session.json for local agents) and a localhost Host header (no DNS rebinding / CSRF).
 *
 *   node src/host/server.ts <workDir> [--port 4870] [--create <workId> [--title T]]
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Session } from './session.ts'
import type { RenderResult } from '../core/engine.ts'

const UI_DIR = fileURLToPath(new URL('../../dist/ui', import.meta.url))
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.map': 'application/json' }

/** Signals are sent decimated (min/max per bucket, ≤ maxPoints) plus exact stats; meshes as-is (capped). */
export function renderView(r: RenderResult, maxPoints = 1500) {
  const nodes: Record<string, unknown> = {}
  for (const [id, n] of Object.entries(r.nodes)) {
    const outputs: Record<string, unknown> = {}
    for (const [port, v] of Object.entries(n.outputs)) {
      if (v instanceof Float64Array) {
        let min = Infinity, max = -Infinity
        for (const x of v) { if (x < min) min = x; if (x > max) max = x }
        const buckets = Math.min(maxPoints, v.length)
        const lo: number[] = [], hi: number[] = []
        for (let b = 0; b < buckets; b++) {
          const a = Math.floor(b * v.length / buckets), z = Math.max(a + 1, Math.floor((b + 1) * v.length / buckets))
          let l = Infinity, h = -Infinity
          for (let i = a; i < z; i++) { const x = v[i]!; if (x < l) l = x; if (x > h) h = x }
          lo.push(l); hi.push(h)
        }
        outputs[port] = { kind: 'signal', length: v.length, min, max, lo, hi, last: v[v.length - 1] }
      } else if (v && typeof v === 'object' && 'vertices' in (v as object)) {
        const m = v as { vertices: number[][]; faces: number[][] }
        outputs[port] = m.vertices.length > 200_000 ? { kind: 'mesh', vertices: [], faces: [], truncated: m.vertices.length } : { kind: 'mesh', ...m }
      } else outputs[port] = { kind: 'value', value: v }
    }
    nodes[id] = { status: n.status, stale: n.stale, error: n.error, ms: Math.round(n.ms * 10) / 10, runtime: n.runtime, isolation: n.isolation, outputs }
  }
  return { hash: r.hash, clock: r.clock, order: r.order, ms: Math.round(r.ms * 10) / 10, nodes }
}

async function body(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > 8_000_000) throw Object.assign(new Error('body too large'), { status: 413 })
    chunks.push(c as Buffer)
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
}

export function startServer(session: Session, port = 4870, host = '127.0.0.1') {
  const token = randomBytes(18).toString('base64url')
  const clients = new Set<ServerResponse>()
  const send = (type: string, data: unknown) => { for (const c of clients) c.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`) }
  session.on('change', e => send('change', e))
  session.on('proposal', p => send('proposal', { ...p, manifest: undefined }))

  const server = createServer(async (req, res) => {
    const json = (status: number, data: unknown) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(data)) }
    try {
      const hostHdr = (req.headers.host ?? '').replace(/:\d+$/, '')
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(hostHdr)) return json(421, { error: 'host not allowed' })
      const url = new URL(req.url ?? '/', 'http://localhost')
      const p = url.pathname
      if (!p.startsWith('/api/')) {
        const file = p === '/' ? 'index.html' : p.slice(1)
        const full = resolve(UI_DIR, file)
        if (!full.startsWith(UI_DIR + sep) || !existsSync(full)) { res.writeHead(404); return res.end('not found') }
        let data: Buffer | string = readFileSync(full)
        if (file === 'index.html') data = data.toString('utf8').replace('__RENAT_TOKEN__', token)
        res.writeHead(200, { 'content-type': TYPES[extname(full)] ?? 'application/octet-stream', 'cache-control': 'no-store' })
        return res.end(data)
      }
      if (req.method !== 'GET' && req.headers['x-renat-token'] !== token) return json(403, { error: 'missing or wrong session token' })
      if (req.method === 'GET' && p === '/api/work') return json(200, session.view())
      if (req.method === 'GET' && p === '/api/render') return json(200, renderView(await session.render()))
      if (req.method === 'GET' && p === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
        res.write(': connected\n\n')
        clients.add(res)
        req.on('close', () => clients.delete(res))
        return
      }
      if (req.method === 'GET' && p === '/api/proposals') return json(200, [...session.proposals.values()].map(x => ({ ...x, manifest: undefined })))
      if (req.method === 'GET' && p.startsWith('/api/module/')) {
        const e = session.store.registry.get(p.split('/')[3] ?? '')
        if (!e) return json(404, { error: 'unknown module' })
        const files: Record<string, string> = {}
        if (e.kind === 'native') files[e.manifest.source.files[0]!.path] = e.source ?? ''
        else for (const f of e.manifest.source.files) files[f.path] = readFileSync(join(e.dir!, f.path), 'utf8')
        return json(200, { manifest: e.manifest, files })
      }
      if (req.method !== 'POST') return json(404, { error: 'not found' })
      const b = await body(req)
      if (p === '/api/commit') { const r = session.commit(b); return json(r.ok ? 200 : 409, r) }
      if (p === '/api/preview') return json(200, session.store.preview(b))
      if (p === '/api/undo') { const r = session.undo(b.origin ?? 'human'); return json(r.ok ? 200 : 409, r) }
      if (p === '/api/redo') { const r = session.redo(b.origin ?? 'human'); return json(r.ok ? 200 : 409, r) }
      if (p === '/api/capture') { const r = await session.captureState(b.node, Number(b.at_s), b.origin ?? 'human', b.expected); return json(r.ok ? 200 : 409, r) }
      if (p === '/api/proposals') { const r = await session.propose(b); return json(200, { ...r, manifest: undefined }) }
      const m = p.match(/^\/api\/proposals\/([\w-]+)\/(apply|reject)$/)
      if (m) {
        if (m[2] === 'reject') return json(200, { ok: session.reject(m[1]!) })
        const r = session.apply(m[1]!, b.by ?? 'human', b.expected, b.overrides ?? {})
        return json(r.ok ? 200 : 409, r)
      }
      if (p === '/api/intent') {
        const ai = process.env.RENAT_AI_URL
        if (!ai) return json(503, { ok: false, code: 'ai-offline', message: 'RENAT AI is not connected. The work stays fully editable by hand; set RENAT_AI_URL to connect.' })
        const r = await fetch(ai, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ intent: b.text, table: `http://${host}:${port}`, work: session.view().head }), signal: AbortSignal.timeout(15_000) })
        return json(r.status, await r.json().catch(() => ({ ok: false })))
      }
      return json(404, { error: 'not found' })
    } catch (e) {
      const err = e as Error & { status?: number }
      return json(err.status ?? 500, { error: err.message })
    }
  })
  server.listen(port, host)
  const info = join(session.store.dir, '.table-session.json')
  writeFileSync(info, JSON.stringify({ url: `http://${host}:${port}`, token, pid: process.pid }), { mode: 0o600 })
  server.on('close', () => rmSync(info, { force: true }))
  return { server, token, url: `http://${host}:${port}` }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const dir = resolve(args[0] ?? 'work')
  const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined }
  const session = opt('--create') ? Session.create(dir, opt('--create')!, opt('--title')) : Session.open(dir)
  const { url } = startServer(session, Number(opt('--port') ?? 4870))
  console.log(`Renat Table V2 — ${url}  (work: ${dir})`)
  const stop = () => { session.close(); process.exit(0) }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}
