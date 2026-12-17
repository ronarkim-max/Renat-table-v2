/**
 * The start page (V2-IMPL-115): what a person sees first, before any work. It lists the works in one folder (the
 * six examples, then the person's own, newest first), makes a new one, and opens any of them in a click. Nobody has
 * to know which script makes what, or which folder to pass.
 *
 *   node src/host/home.ts [works-folder] [--port N]      (start-table.cmd with no argument runs this)
 *
 * Each work still runs in its own host (src/host/server.ts), started here on first open and kept while this runs:
 * one work's session, journal and audio never share a process with another's, exactly as when started alone. This
 * page holds no work state; it starts, finds and stops hosts. It listens on this machine only, and its API answers
 * only the browser that came in through its one-time launch link (the same scheme as the work host).
 */
import { createServer, type IncomingMessage } from 'node:http'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeGallery } from '../../scripts/make-gallery.ts'

const ROOT = resolve(fileURLToPath(import.meta.url), '../../..')
const EXAMPLES = '예제'

export interface WorkEntry { folder: string; rel: string; path: string; title: string; example: boolean; kind?: { ko: string; en: string }; about?: { ko: string; en: string }; nodes: number; changed: number; open: boolean }

function isWork(dir: string) { return existsSync(join(dir, 'journal.jsonl')) || existsSync(join(dir, 'work.json')) }

function describe(dir: string): { title: string; nodes: number; changed: number } {
  let title = dir.split(sep).pop() ?? '', nodes = 0
  try {
    // work.json points at the current snapshot (by hash); the snapshot has the title and the nodes
    const head = JSON.parse(readFileSync(join(dir, 'work.json'), 'utf8'))
    const snap = JSON.parse(readFileSync(join(dir, 'snapshots', `${String(head.hash).replace(/[^0-9a-f]/g, '')}.json`), 'utf8'))
    title = snap.title ?? title
    nodes = Object.keys(snap.nodes ?? {}).length
  } catch { /* a work kept only as a journal: its folder name */ }
  const changed = Math.max(...['journal.jsonl', 'work.json'].map(f => { try { return statSync(join(dir, f)).mtimeMs } catch { return 0 } }))
  return { title, nodes, changed }
}

export function listWorks(root: string, open: Set<string>): WorkEntry[] {
  const out: WorkEntry[] = []
  const ex = join(root, EXAMPLES)
  let meta: { folder: string; kind: WorkEntry['kind']; about: WorkEntry['about'] }[] = []
  try { meta = JSON.parse(readFileSync(join(ex, 'gallery.json'), 'utf8')) } catch { /* no examples yet */ }
  for (const m of meta) {
    const path = join(ex, m.folder)
    if (isWork(path)) out.push({ folder: m.folder, rel: `${EXAMPLES}/${m.folder}`, path, example: true, kind: m.kind, about: m.about, open: open.has(path), ...describe(path) })
  }
  const mine: WorkEntry[] = []
  for (const f of existsSync(root) ? readdirSync(root) : []) {
    const path = join(root, f)
    if (f === EXAMPLES || f.startsWith('.') || !statSync(path).isDirectory() || !isWork(path)) continue
    mine.push({ folder: f, rel: f, path, example: false, open: open.has(path), ...describe(path) })
  }
  return [...out, ...mine.sort((a, b) => b.changed - a.changed)]
}

/** Examples the gallery lists that are not made yet (a slow one is made after the page is up). */
export function examplesMaking(root: string): { folder: string; kind?: WorkEntry['kind'] }[] {
  const ex = join(root, EXAMPLES)
  let meta: { folder: string; kind: WorkEntry['kind'] }[] = []
  try { meta = JSON.parse(readFileSync(join(ex, 'gallery.json'), 'utf8')) } catch { return [] }
  return meta.filter(m => !isWork(join(ex, m.folder))).map(m => ({ folder: m.folder, kind: m.kind }))
}

/** A folder name a person typed, made safe: no separators, no dots in front, not empty, at most 80 characters. */
export function safeFolder(name: string): string | null {
  // (no separators or control characters; no leading dots or spaces, which would hide it or climb out)
  const n = name.normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/^[.\s]+/, '').slice(0, 80).replace(/[.\s]+$/, '')
  // (Windows: no trailing dot or space, and not a device name such as CON or NUL)
  return n && n !== EXAMPLES && !/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n) ? n : null
}

interface Running { proc: ChildProcess; url: string; token: string }

export function startHome(root: string, port = 4869, host = '127.0.0.1') {
  mkdirSync(root, { recursive: true })
  const secret = randomBytes(24).toString('base64url')
  const launchKey = randomBytes(24).toString('base64url')
  const sessions = new Set<string>()
  const running = new Map<string, Running>()
  let base = ''

  const cookieOf = (req: IncomingMessage) => /(?:^|;\s*)renat_home=([^;]+)/.exec(req.headers.cookie ?? '')?.[1] ?? ''
  const isPerson = (req: IncomingMessage) => { const c = Buffer.from(cookieOf(req)); return [...sessions].some(s => { const b = Buffer.from(s); return b.length === c.length && timingSafeEqual(b, c) }) }

  /** The work's host, started if it is not running; resolves with its base url and agent token. */
  function hostFor(dir: string): Promise<Running> {
    const r = running.get(dir)
    if (r && r.proc.exitCode === null) return Promise.resolve(r)
    return new Promise((ok, fail) => {
      const proc = spawn(process.execPath, [join(ROOT, 'src/host/server.ts'), dir, '--port', '0'], { cwd: ROOT, env: { ...process.env, RENAT_HOME_SECRET: secret, RENAT_HOME_URL: `${base}/` }, stdio: ['ignore', 'pipe', 'pipe'] })
      let out = '', err = ''
      const t = setTimeout(() => { fail(new Error('작품을 여는 데 60초 넘게 걸렸습니다')); }, 60_000)
      proc.stdout!.on('data', d => {
        out += d
        const m = /open (http:\/\/[^/\s]+)\/\?k=/.exec(out)
        if (m) {
          clearTimeout(t)
          let token = ''
          try { token = JSON.parse(readFileSync(join(dir, '.table-session.json'), 'utf8')).token } catch { /* read below */ }
          const run = { proc, url: m[1]!, token }
          running.set(dir, run); ok(run)
        }
      })
      proc.stderr!.on('data', d => { err = (err + d).slice(-4000) })
      proc.on('exit', code => { running.delete(dir); clearTimeout(t); if (!out.includes('open http')) fail(new Error(`작품 호스트가 멈췄습니다 (${code}): ${err.trim().split('\n').pop() ?? ''}`)) })
    })
  }

  async function launchOf(dir: string): Promise<string> {
    const r = await hostFor(dir)
    const res = await fetch(`${r.url}/api/home-launch`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-renat-token': r.token, 'x-renat-home': secret }, body: '{}' })
    const j = await res.json() as { ok: boolean; launch?: string }
    if (!j.ok || !j.launch) throw new Error('작품 호스트가 여는 링크를 주지 않았습니다')
    return r.url + j.launch
  }

  /** a folder under root, never outside it */
  const inside = (p: string) => { const full = resolve(root, p); return full.startsWith(resolve(root) + sep) ? full : null }

  const server = createServer(async (req, res) => {
    const json = (status: number, data: unknown) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(data)) }
    try {
      const hostHdr = (req.headers.host ?? '').replace(/:\d+$/, '')
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(hostHdr)) return json(421, { error: 'host not allowed' })
      const url = new URL(req.url ?? '/', 'http://localhost'), p = url.pathname
      if (p === '/' && url.searchParams.get('k') === launchKey) {
        const sid = randomBytes(24).toString('base64url'); sessions.add(sid)
        res.writeHead(303, { location: '/', 'set-cookie': `renat_home=${sid}; HttpOnly; SameSite=Strict; Path=/`, 'cache-control': 'no-store' })
        return res.end()
      }
      if (!isPerson(req)) { res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('Open the link printed by the RENAT start page.') }
      if (req.method === 'GET' && (p === '/' || p === '/home.html')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        return res.end(readFileSync(join(ROOT, 'dist/ui/home.html')))
      }
      if (req.method === 'GET' && /^\/(tokens\.css|home\.js|fonts\/[\w-]+(\/[\w-]+)*\.(css|woff2|txt))$/.test(p) && !p.includes('..')) {
        const f = join(ROOT, 'dist/ui', p.slice(1))
        if (!existsSync(f)) return json(404, { error: 'not found' })
        const type = p.endsWith('.css') ? 'text/css' : p.endsWith('.js') ? 'text/javascript' : p.endsWith('.woff2') ? 'font/woff2' : 'text/plain'
        res.writeHead(200, { 'content-type': type, 'cache-control': p.startsWith('/fonts/') ? 'max-age=31536000' : 'no-store' })
        return res.end(readFileSync(f))
      }
      if (req.method === 'GET' && p === '/api/works') return json(200, { root, works: listWorks(root, new Set(running.keys())), making: examplesMaking(root) })
      if (req.method === 'POST' && (p === '/api/open' || p === '/api/new')) {
        if (req.headers['x-renat-human'] !== '1') return json(403, { error: 'missing x-renat-human header' })
        let body = ''
        for await (const c of req) { body += c; if (body.length > 4096) return json(413, { error: 'too large' }) }
        const b = JSON.parse(body || '{}')
        let dir: string | null
        if (p === '/api/new') {
          const name = safeFolder(String(b.name ?? ''))
          if (!name) return json(400, { ok: false, message: '작품 이름을 적어 주세요' })
          dir = inside(name)
          if (!dir) return json(400, { ok: false, message: '쓸 수 없는 이름입니다' })
          if (existsSync(dir)) return json(409, { ok: false, message: '같은 이름의 작품이 이미 있습니다' })
        } else {
          dir = typeof b.rel === 'string' ? inside(b.rel) : null
          if (!dir || !isWork(dir)) return json(404, { ok: false, message: '그 작품을 찾을 수 없습니다' })
        }
        return json(200, { ok: true, launch: await launchOf(dir) })
      }
      return json(404, { error: 'not found' })
    } catch (e) {
      return json(500, { ok: false, message: (e as Error).message })
    }
  })
  const stopAll = () => { for (const r of running.values()) r.proc.kill() }   // only the hosts this page started
  server.on('close', stopAll)
  server.listen(port, host)
  const ready = new Promise<{ url: string; launch: string }>(r => server.once('listening', () => {
    base = `http://${host}:${(server.address() as { port: number }).port}`
    r({ url: base, launch: `${base}/?k=${launchKey}` })
  }))
  return { server, ready, stopAll, running }
}

/** Where works live when no folder is given: RENAT_WORKS, else Documents\RENAT Works (Windows), else ~/RENAT Works. */
export function defaultRoot(): string {
  if (process.env.RENAT_WORKS) return resolve(process.env.RENAT_WORKS)
  const docs = join(homedir(), 'Documents')
  return join(process.platform === 'win32' || existsSync(docs) ? docs : homedir(), 'RENAT Works')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined }
  const root = args[0] && !args[0].startsWith('--') ? resolve(args[0]) : defaultRoot()
  mkdirSync(root, { recursive: true })
  const g = await makeGallery(join(root, EXAMPLES), { slow: false })
  if (g.made.length) console.log(`examples made: ${g.made.join(', ')}`)
  const { ready, stopAll } = startHome(root, Number(opt('--port') ?? 4869))
  ready.then(({ launch }) => {
    console.log(`RENAT — open ${launch}  (works: ${root})`)
    // the slow examples are made after the page is up (they appear when ready; the page asks again)
    makeGallery(join(root, EXAMPLES)).then(s => { if (s.made.length) console.log(`examples made: ${s.made.join(', ')}`) }).catch(e => console.error(`example not made: ${(e as Error).message}`))
  })
  const stop = () => { stopAll(); process.exit(0) }
  // closing the console window is SIGHUP on Windows: the hosts this page started go with it
  process.on('SIGINT', stop); process.on('SIGTERM', stop); process.on('SIGHUP', stop); process.on('exit', stopAll)
}
