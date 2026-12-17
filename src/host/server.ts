import { viewGuide } from '../ui/view-guide.ts'
import { toTableLaw } from '../core/renat-law.ts'
import { createHash } from 'node:crypto'
/**
 * Local Table host: serves the workspace UI and the command/observation API that the UI, RENAT AI and
 * tools share. Binds to 127.0.0.1 only; every mutating call needs the per-session token (kept in
 * <work>/.table-session.json for local agents) and a localhost Host header (no DNS rebinding / CSRF).
 *
 *   node src/host/server.ts <workDir> [--port 4870] [--create <workId> [--title T]]
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { chmodSync, createReadStream, existsSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { FragmentLibrary } from '../core/fragments.ts'
import { Session } from './session.ts'
import { motionSignals, type RenderResult } from '../core/engine.ts'
import { motionFlagsOfPin } from '../core/contract.ts'
import { buildRtPlan } from '../core/rtplan.ts'
import type { ParamValue } from '../core/types.ts'
import { actDigest, actGbnf, actScope, actSpec, lowerAct, lowerActReady, reconcileAct, renderAct } from '../core/act.ts'
import { ensureFaust } from '../core/kernels.ts'
/** the work's Faust programs compiled, so Act reads their controls by name */
async function faustReady(c: { nodes: Record<string, { module: string; params: Record<string, unknown> }>; modules: Record<string, { id: string }> }): Promise<void> {
  await Promise.all(Object.values(c.nodes).filter(n => c.modules[n.module]?.id === 'renat.prim.faust' && typeof n.params.code === 'string').map(n => ensureFaust(n.params.code as string)))
}
import { compileFaust } from './faust.ts'
import { cancelFilm, filmFile, filmFrame, finishFilm, listFilms, startFilm } from './film.ts'
import { applyOps } from '../core/document.ts'
import { planSignature } from './plansig.ts'
import type { RtPlan } from '../core/rtgraph.ts'
import { noteOf, pitchAt } from '../core/features.ts'

/** command ids the host makes for itself (store.ts adopt/revert, session.ts frag/tool/layout/capture/apply) */
export const RESERVED_COMMAND_ID = /^(adopt|revert|frag|tool|layout|capture|apply|version)-/
const UI_DIR = fileURLToPath(new URL('../../dist/ui', import.meta.url))
const VOICE_DIR = fileURLToPath(new URL('../../vendor/voice', import.meta.url))
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.map': 'application/json', '.tza': 'application/octet-stream', '.wasm': 'application/wasm', '.task': 'application/octet-stream' }

/** Signals are sent decimated (min/max per bucket, ≤ maxPoints) plus exact stats; meshes as-is (capped). */
export function renderView(r: RenderResult, maxPoints = 1500) { return renderViewSteps(r, maxPoints).next().value as ReturnType<typeof finishView> }
function finishView(r: RenderResult, nodes: Record<string, unknown>, meshes: unknown[]) {
  return { hash: r.hash, clock: r.clock, order: r.order, ms: Math.round(r.ms * 10) / 10, nodes, meshes }
}
/** A value with its bulk replaced by a description: typed arrays and arrays longer than 1024 become
 * {omitted: type, length}; `cut.n` counts what was replaced. */
function valueShape(v: unknown, cut: { n: number }, depth = 0): unknown {
  if (ArrayBuffer.isView(v)) { cut.n++; return { omitted: v.constructor.name, length: (v as unknown as { length?: number }).length ?? v.byteLength } }
  if (Array.isArray(v)) {
    if (v.length > 1024) { cut.n++; return { omitted: 'Array', length: v.length } }
    return depth > 8 ? v : v.map(x => valueShape(x, cut, depth + 1))
  }
  if (v && typeof v === 'object' && depth <= 8) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, valueShape(x, cut, depth + 1)]))
  return v
}
/** Builds the view node by node; yields `null` between nodes (so a caller can give the event loop a turn), then the view. */
function* renderViewSteps(r: RenderResult, maxPoints = 1500, pause = false): Generator<ReturnType<typeof finishView> | null> {
  const nodes: Record<string, unknown> = {}
  // a mesh passed through (mesh_view's `shown` is its input) is the same object: send it once
  const meshes: { vertices: number[][]; faces: number[][] }[] = [], meshIndex = new Map<object, number>()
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
        if (m.vertices.length > 200_000) outputs[port] = { kind: 'mesh', vertices: [], faces: [], truncated: m.vertices.length }
        else {
          let k = meshIndex.get(m)
          // (a world's parts: whose vertices and faces are whose, mesh_view 0.1.35)
          if (k === undefined) { k = meshes.length; meshes.push({ vertices: m.vertices, faces: m.faces, ...(Array.isArray((m as any).parts) ? { parts: (m as any).parts } : {}) }); meshIndex.set(m, k) }
          outputs[port] = { kind: 'mesh', ref: k }
        }
      } else {
        // a value is sent as it is, except bulk data (a world's sound buffers, long lists): its shape instead.
        // The page draws no value; an agent reads the data where it is meant to (probe, listen, look)
        const cut = { n: 0 }, shown = valueShape(v, cut)
        outputs[port] = cut.n ? { kind: 'value', value: shown, omitted: cut.n } : { kind: 'value', value: v }
      }
    }
    nodes[id] = { status: n.status, stale: n.stale, error: n.error, ms: Math.round(n.ms * 10) / 10, runtime: n.runtime, isolation: n.isolation, outputs }
    if (pause) yield null
  }
  yield finishView(r, nodes, meshes)
}

/** The serialized view of a render, built once per render (it is several MB for long works with meshes). */
const viewCache = new WeakMap<RenderResult, Promise<string>>()
export function renderViewJson(r: RenderResult): Promise<string> {
  let s = viewCache.get(r)
  if (!s) {
    s = (async () => {
      // a turn for the event loop between nodes: downsampling long audio outputs takes ~0.2 s for a 16 s work
      for (const step of renderViewSteps(r, 1500, true)) {
        if (step) return JSON.stringify(step)
        await new Promise<void>(res => setImmediate(res))
      }
      return '{}'
    })()
    viewCache.set(r, s)
  }
  return s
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

/**
 * Two principals, never inferred from what a client claims:
 *   human — the person at the workspace. Gets a session cookie (HttpOnly, SameSite=Strict) only by opening
 *           the one-time launch link printed by the host; POSTs must also carry `x-renat-human: 1`.
 *   agent — RENAT AI / tools, via the token in <work>/.table-session.json. Origins must be `ai:` or `tool:`;
 *           agents cannot apply or reject proposals, change protection or act as a human.
 * Every /api call (GET included, since a render runs module code) needs one of the two.
 */
export function startServer(session: Session, port = 4870, host = '127.0.0.1') {
  /** realtime plans served to the workspace, by id (the hash of the whole plan): a jump's state is computed for exactly that plan */
  const served = new Map<string, RtPlan>()
  const servePlan = (plan: RtPlan) => {
    const wire = { ...plan, externals: plan.externals.map(x => ({ ...x, data: Array.from(x.data) })) }
    const id = createHash('sha256').update(JSON.stringify(wire)).digest('hex').slice(0, 32)
    served.delete(id); served.set(id, plan)
    session.warmSeek(plan, id) // long pieces: jump checkpoints filled in the background (checkpoints kept are skipped)
    while (served.size > 6) served.delete(served.keys().next().value!)
    return { ...wire, sig: planSignature(plan), id }
  }

  const token = randomBytes(24).toString('base64url')
  // the launch link opens one browser once (a link in the terminal's scrollback or the browser's history does
  // not make another process "human"); a human session lapses after a day unused; a person can ask the open
  // page for a fresh link (another browser)
  const launchKey = randomBytes(24).toString('base64url')
  const launchKeys = new Set([launchKey])
  const humanSessions = new Map<string, number>()
  const SESSION_MS = 24 * 3600 * 1000
  const humanSession = (sid: string | undefined) => {
    const t = sid ? humanSessions.get(sid) : undefined
    if (t === undefined) return false
    if (Date.now() - t > SESSION_MS) { humanSessions.delete(sid!); return false }
    humanSessions.set(sid!, Date.now()); return true
  }
  const clients = new Set<ServerResponse>()
  const send = (type: string, data: unknown) => { for (const c of clients) c.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`) }
  let reaching: { stop: boolean } | null = null
  session.on('change', e => send('change', e))
  session.on('pad', e => send('pad', e))
  session.on('proposal', p => send('proposal', { ...p, manifest: undefined }))
  session.on('pending', p => send('pending', p))
  session.on('presence', p => send('presence', p))
  session.on('interrupt', p => send('interrupt', p))
  session.on('utterance', p => send('utterance', p))
  const cookieOf = (req: IncomingMessage) => /(?:^|;\s*)renat_h=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1]

  const server = createServer(async (req, res) => {
    const json = (status: number, data: unknown) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(data)) }
    const text = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end(body) }
    try {
      const hostHdr = (req.headers.host ?? '').replace(/:\d+$/, '')
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(hostHdr)) return json(421, { error: 'host not allowed' })
      const url = new URL(req.url ?? '/', 'http://localhost')
      const p = url.pathname
      const isHuman = humanSession(cookieOf(req))
      if (!p.startsWith('/api/')) {
        if (p === '/' || p === '/index.html') {
          const k = url.searchParams.get('k')
          if (k && launchKeys.has(k)) {
            launchKeys.delete(k)
            const sid = randomBytes(24).toString('base64url')
            humanSessions.set(sid, Date.now())
            // (the page's language choice survives the launch hop; nothing else in the query does)
            const lang = url.searchParams.get('lang'), to = lang === 'en' || lang === 'ko' ? `/?lang=${lang}` : '/'
            res.writeHead(303, { location: to, 'set-cookie': `renat_h=${sid}; HttpOnly; SameSite=Strict; Path=/`, 'cache-control': 'no-store' })
            return res.end()
          }
          if (!isHuman) { res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('Open the launch link printed by the Renat Table host.') }
        }
        const file = p === '/' ? 'index.html' : p.slice(1)
        // local voice (V2-IMPL-80): the pinned sherpa-onnx builds in vendor/voice (scripts/fetch-voice.ts), streamed
        // (the models are hundreds of MB) and cached — they never change under their name
        if (file.startsWith('voice/')) {
          const vf = resolve(VOICE_DIR, file.slice(6))
          if (!vf.startsWith(VOICE_DIR + sep) || !existsSync(vf)) { res.writeHead(404); return res.end('not found (run node scripts/fetch-voice.ts)') }
          res.writeHead(200, { 'content-type': TYPES[extname(vf)] ?? 'application/octet-stream', 'content-length': String(statSync(vf).size), 'cache-control': 'max-age=31536000, immutable', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' })
          createReadStream(vf).pipe(res); return
        }
        const full = resolve(UI_DIR, file)
        if (!full.startsWith(UI_DIR + sep) || !existsSync(full)) { res.writeHead(404); return res.end('not found') }
        // cross-origin isolation: lets the page share a buffer with the audio thread (live view taps); the page loads nothing from other origins
        res.writeHead(200, { 'content-type': TYPES[extname(full)] ?? 'application/octet-stream', 'cache-control': 'no-store', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' })
        return res.end(readFileSync(full))
      }
      const given = Buffer.from(String(req.headers['x-renat-token'] ?? '')), want = Buffer.from(token)
      const isAgent = given.length === want.length && timingSafeEqual(given, want)
      if (!isHuman && !isAgent) return json(401, { error: 'not authorised: open the launch link (human) or use the session token (agent)' })
      if (req.method === 'POST' && isHuman && !isAgent && req.headers['x-renat-human'] !== '1') return json(403, { error: 'missing x-renat-human header' })
      const principal: 'human' | 'agent' = isHuman && !isAgent ? 'human' : 'agent'
      /** origin for this request: humans are always "human"; agents must name themselves ai:/tool: */
      const originOf = (claimed: unknown): string => {
        if (principal === 'human') return 'human'
        if (typeof claimed === 'string' && /^(ai|tool):[\w().:@ -]{1,80}$/.test(claimed)) return claimed
        throw Object.assign(new Error('agents must send origin "ai:<name>" or "tool:<name>"'), { status: 403 })
      }
      // Tie compact observations to the revision actually rendered. Snapshot
      // before any await. Headers preserve the existing text/JSON bodies.
      if (req.method === 'GET' && (p === '/api/act' || p === '/api/probe' || p === '/api/render' || p === '/api/look' || p === '/api/listen' || p === '/api/loudness')) {
        const { head } = session.store.current
        res.setHeader('X-Renat-Revision', String(head.revision))
        res.setHeader('X-Renat-Hash', head.hash)
      }
      // where the start page is, when this host was opened from it (the page shows a way back to the works)
      if (req.method === 'GET' && p === '/api/home') return json(200, { url: process.env.RENAT_HOME_URL ?? null })
      if (req.method === 'GET' && p === '/api/work') { await faustReady(session.store.current.content); return json(200, session.view()) }
      if (req.method === 'GET' && p === '/api/about') return json(200, session.about())
      if (req.method === 'GET' && p === '/api/loudness') {
        // how loud the speaker output is, and the gain toward a target (default -16 LUFS); changes nothing
        const t = Number(url.searchParams.get('target') ?? -16)
        try { return json(200, await session.loudness(Number.isFinite(t) ? Math.max(-60, Math.min(0, t)) : -16)) }
        catch (e) { return json(409, { ok: false, code: 'render-failed', error: (e as Error).message }) }
      }
      // the films of this work (read by anyone with the session: the person and agents)
      if (req.method === 'GET' && p === '/api/films') return json(200, listFilms(session))
      const ff = req.method === 'GET' ? p.match(/^\/api\/films\/([^/]+)\/([^/]+)$/) : null
      if (ff) {
        const f = filmFile(session, decodeURIComponent(ff[1]!), ff[2]!)
        if (!f) return json(404, { error: 'no such film file' })
        res.writeHead(200, { 'content-type': f.type, 'cache-control': 'private, no-store', 'content-length': String(f.bytes.length) })
        return res.end(f.bytes)
      }
      // films: the workspace sends frames it drew (its studio view); the host writes them, the sound and an MP4
      // (where ffmpeg is installed) into the work folder's films/. Only the person at the workspace films.
      if (req.method === 'POST' && p.startsWith('/api/film')) {
        if (principal !== 'human') return json(403, { error: 'only the person at the workspace films' })
        if (p === '/api/film') { const r = startFilm(session, await body(req)); return json(r.ok ? 200 : 409, r) }
        const fm = p.match(/^\/api\/film\/(\w+)\/(frame\/(\d+)|finish|cancel)$/)
        if (!fm) return json(404, { error: 'unknown film route' })
        if (fm[2] === 'finish') { const r = await finishFilm(session, fm[1]!); return json(r.ok ? 200 : 409, r) }
        if (fm[2] === 'cancel') return json(200, cancelFilm(fm[1]!))
        const chunks: Buffer[] = []
        let size = 0
        for await (const c of req) { size += (c as Buffer).length; if (size > 64_000_000) return json(413, { ok: false, message: 'frame too large (64 MB)' }); chunks.push(c as Buffer) }
        const r = filmFrame(fm[1]!, Number(fm[3]), new Uint8Array(Buffer.concat(chunks)))
        return json(r.ok ? 200 : 409, r)
      }
      if (req.method === 'POST' && p === '/api/assets') {
        // a recorded take from a sensor (raw f32 LE). Only the person at the workspace records.
        if (principal !== 'human') return json(403, { error: 'only the person at the workspace records takes' })
        const chunks: Buffer[] = []
        let size = 0
        for await (const c of req) { size += (c as Buffer).length; if (size > 64_000_000) return json(413, { error: 'take too large (64 MB)' }); chunks.push(c as Buffer) }
        return json(200, session.saveAsset(Buffer.concat(chunks)))
      }
      if (req.method === 'GET' && p.startsWith('/api/assets/')) {
        const b = session.asset(p.slice('/api/assets/'.length))
        if (!b) return json(404, { error: 'no such take' })
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'private, max-age=31536000, immutable' })
        return res.end(b)
      }
      if (req.method === 'GET' && p === '/api/pitch') {
        // the pitch of one signal output around a time (autocorrelation): tuning a feedback loop by number
        const q = url.searchParams, r = await session.render()
        const v = r.nodes[q.get('node') ?? '']?.outputs[q.get('port') ?? '']
        if (!(v instanceof Float64Array)) return json(404, { error: 'no such signal output' })
        const c = session.store.current.content
        const rate = v.length / c.clock.duration_s
        const at = Math.max(0, Number(q.get('at') ?? 0)), len = Math.min(0.5, Math.max(0.02, Number(q.get('len') ?? 0.15)))
        const pr = pitchAt(v, rate, Math.round(at * rate), Math.round(len * rate))
        if (!pr) return json(200, { hz: null, reason: 'silent or too short' })
        return json(200, { hz: pr.hz, ...noteOf(pr.hz), clarity: pr.clarity, rate, at, len })
      }
      if (req.method === 'GET' && p === '/api/field-mesh') {
        // a field_mesh node's form at time t (a view drawing a field whose topology changes over the piece)
        const q = url.searchParams, r = await session.fieldMeshAt(q.get('node') ?? '', Math.max(0, Number(q.get('t') ?? 0)))
        return json(r.ok ? 200 : 422, r)
      }
      if (req.method === 'GET' && p === '/api/motion-signals') {
        // a view's s1..s4 per motion step, exactly as the engine's collisions step with (f32 LE, 4 per step):
        // the workspace's drawn motion then takes the same steps as the sound made from it
        const q = url.searchParams, r = await session.render(), out = r.nodes[q.get('node') ?? '']?.outputs
        if (!out) return json(404, { error: 'no such node' })
        const c = session.store.current.content, rate = c.clock.rate_hz, n = Math.round(c.clock.duration_s * rate)
        const nd = c.nodes[q.get('node') ?? ''], mod = nd ? c.modules[nd.module] : undefined
        const sig = motionSignals(out, n, rate, Math.max(1, Math.min(1000, Math.round(Number(q.get('hz') ?? 60)))), !!mod && motionFlagsOfPin(mod).moving)
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-render-hash': r.hash })
        return res.end(Buffer.from(sig.buffer, sig.byteOffset, sig.byteLength))
      }
      if (req.method === 'GET' && p === '/api/motion-poses') {
        // a view's rigid pieces per motion step (bodies: pieces): JSON head (hz, bodies, steps, owner, origin), then
        // after a newline the poses as f32 LE (7 per piece per step: x, y, z, qx, qy, qz, qw)
        const r = await session.motionPoses(url.searchParams.get('node') ?? '')
        if (!r) return json(404, { error: 'no rigid pieces in this view' })
        // (a field living on the form: the body is its state, 3 per vertex per frame, and the head its height and normals)
        const body = r.field ? r.field.state : r.poses
        const head = Buffer.from(JSON.stringify({ hz: r.hz, bodies: r.bodies, steps: r.steps, owner: r.owner, origin: r.origin, ...(r.field ? { field: { height: r.field.height, normals: Array.from(r.field.normals) } } : {}), ...(r.planes ? { planes: r.planes } : {}), ...(r.solid_poses ? { solid_poses: r.solid_poses } : {}), ...(r.solid_mesh ? { solid_mesh: r.solid_mesh } : {}), ...(r.floor ? { floor: r.floor } : {}) }) + '\n')
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-render-hash': r.hash, 'x-head-bytes': String(head.length) })
        return res.end(Buffer.concat([head, Buffer.from(body.buffer, body.byteOffset, body.byteLength)]))
      }
      if (req.method === 'GET' && p === '/api/world-events') {
        // a world's contacts, each as it happened (Session.worldEvents): ?node=&from=&to=&min_speed=&kind=&thing=&limit=
        const g = (k: string) => { const v = url.searchParams.get(k); return v === null || v === '' ? undefined : Number(v) }
        const kind = url.searchParams.get('kind')
        const r = await session.worldEvents(url.searchParams.get('node') ?? '', { from_s: g('from'), to_s: g('to'), min_speed: g('min_speed'), thing: g('thing'), limit: g('limit'), ...(kind === 'strike' || kind === 'slide' ? { kind } : {}) })
        if (!r) return json(404, { error: 'no world that moves as bodies in this view' })
        return json(200, r)
      }
      if (req.method === 'GET' && p === '/api/lane') {
        // one signal output in detail over a window of the piece (fractions from..to), for a zoomed lane
        const q = url.searchParams, r = await session.render()
        const v = r.nodes[q.get('node') ?? '']?.outputs[q.get('port') ?? '']
        if (!(v instanceof Float64Array)) return json(404, { error: 'no such signal output' })
        const from = Math.max(0, Math.min(1, Number(q.get('from') ?? 0))), to = Math.max(from, Math.min(1, Number(q.get('to') ?? 1)))
        const a = Math.floor(from * v.length), z = Math.max(a + 1, Math.ceil(to * v.length)), pts = Math.max(1, Math.min(4000, Number(q.get('points') ?? 1000), z - a))
        const lo: number[] = [], hi: number[] = []
        let min = Infinity, max = -Infinity
        for (let b = 0; b < pts; b++) {
          const i0 = a + Math.floor((b * (z - a)) / pts), i1 = Math.max(i0 + 1, a + Math.floor(((b + 1) * (z - a)) / pts))
          let l = Infinity, h = -Infinity
          for (let i = i0; i < i1; i++) { const x = v[i]!; if (x < l) l = x; if (x > h) h = x }
          lo.push(l); hi.push(h); if (l < min) min = l; if (h > max) max = h
        }
        return json(200, { kind: 'signal', length: z - a, min, max, lo, hi, last: v[z - 1], from: a / v.length, to: z / v.length, hash: r.hash })
      }
      if (req.method === 'GET' && p === '/api/render') { const t = await renderViewJson(await session.render()); res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return res.end(t) }
      // working together (V2-IMPL-76): what each side attends to, and the interruption fence agents must carry
      if (req.method === 'GET' && p === '/api/presence') return json(200, session.attention())
      if (req.method === 'GET' && p === '/api/context') { const q = url.searchParams; await faustReady(session.store.current.content); return json(200, await session.context({ ...(q.has('utterance') ? { utterance: Number(q.get('utterance')) } : {}), ...(q.has('depth') ? { depth: Math.max(0, Math.min(4, Number(q.get('depth')))) } : {}), ...(q.get('probes') === '0' ? { probes: false } : {}) })) }
      if (req.method === 'GET' && p === '/api/utterances') return json(200, { utterances: session.utterances(Number(url.searchParams.get('since') ?? 0) || 0), fence: session.fence })
      if (req.method === 'GET' && p === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
        res.write(': connected\n\n')
        clients.add(res)
        req.on('close', () => clients.delete(res))
        return
      }
      if (req.method === 'POST' && p === '/api/seek-state') {
        // a jump's start state for a plan this host served (by id), computed by the Rust engine on the host:
        // the workspace imports it into its worklet. Unknown plan or no Rust engine: 404/503, the workspace
        // computes it itself (its seek worker).
        const b = await body(req), plan = typeof b?.id === 'string' ? served.get(b.id) : undefined
        if (!plan) return json(404, { error: 'unknown plan' })
        const at = Number(b.at_s)
        if (!Number.isFinite(at) || at < 0) return json(400, { error: 'at_s' })
        const r = await session.seekState(plan, at, b.id)
        return r ? json(200, { ...r, engine: 'rust' }) : json(503, { error: 'no Rust engine' })
      }
      if (req.method === 'POST' && p === '/api/live-motion') {
        // the person's performance: the open page only (an agent's call would restart or read the person's live run)
        if (principal !== 'human') return json(403, { error: 'live motion is the person\'s performance at the open page' })
        // a view's motion moved live (a take marked live drives it): the steps from `from` with the signals the
        // workspace sends (4 per step), answered with the collisions and centre of those steps (Session.liveMotion).
        // Nothing is kept in the work: the live run lives in the engine while the person plays.
        const b = await body(req)
        if (typeof b?.node !== 'string' || !Number.isSafeInteger(b.from) || !Array.isArray(b.sig) || !b.sig.every((x: unknown) => typeof x === 'number' && Number.isFinite(x))) return json(400, { error: 'node, from (a step) and sig (4 numbers per step) required' })
        const r = await session.liveMotion(b.node, b.from, b.sig)
        return r ? json(200, r) : json(404, { error: 'no live motion for that node here (no Rust engine, no motion, or bad steps)' })
      }
      if (req.method === 'GET' && p === '/api/realtime-plan') {
        // only what the audio thread cannot run is rendered first: the sound follows an edit without waiting for a full render
        const r = await session.renderForRealtime()
        const plan = buildRtPlan(session.store.current.content, session.store.registry, r, true)
        return json(200, servePlan(plan))
      }
      if (req.method === 'GET' && p === '/api/field') {
        // a field expression (mesh_view shape) compiled by the Rust engine: WGSL for the GPU, or where it is wrong
        // name=colour: the WGSL function is called `colour` (mesh_view `colour`)
        // name=motion: a force field, compiled to its compute kernel
        // (with solid=… and bounce=…: the points collide with that solid; the kernel carries it)
        const q = url.searchParams, spacing = Math.max(0, Number(q.get('spacing') ?? 0))
        const r = q.get('name') === 'motion' ? await session.compileMotion(q.get('src') ?? '', q.get('solid') || spacing > 0 ? { src: q.get('solid') ?? '', bounce: Math.min(1, Math.max(0, Number(q.get('bounce') ?? 0.5))), moving: q.get('moving') === '1', friction: Math.min(1, Math.max(0, Number(q.get('friction') ?? 0))), spacing, rev: Math.max(0, Math.min(2, Math.trunc(Number(q.get('rev') ?? 0)) || 0)) } : undefined)
          : await session.compileField(q.get('src') ?? '', q.get('type') === 'f' ? 'f' : 'v3', q.get('name') === 'colour' ? 'colour' : q.get('name') === 'light' ? 'light' : q.get('name') === 'surface' ? 'surface' : q.get('name') === 'bump' ? 'bump' : /^field_p\d{1,2}$/.test(q.get('name') ?? '') ? q.get('name') as `field_p${number}` : 'field')
        return json(r.ok ? 200 : 422, r)
      }
      if (req.method === 'GET' && p === '/api/tools') return json(200, [...session.tools.values()])
      if (req.method === 'GET' && p === '/api/fragments') return json(200, session.library.list())
      const wavOut = (r: Awaited<ReturnType<typeof session.exportWav>>, name: string) => {
        if (!r.ok) return json(409, r)
        // the file name says which revision it is (a saved file has no headers); any language's letters are kept
        const base = `${(name.normalize('NFC').replace(/[^\p{L}\p{N} _.-]/gu, '_').trim() || 'work')}-${r.revisionHash.slice(0, 8)}`
        const ascii = base.replace(/[^A-Za-z0-9 _.-]/g, '_')
        res.writeHead(200, { 'content-type': 'audio/wav', 'cache-control': 'no-store', 'content-disposition': `attachment; filename="${ascii}.wav"; filename*=UTF-8''${encodeURIComponent(base)}.wav`, 'x-renat-clipped-samples': String(r.clipped), 'x-renat-revision': r.revisionHash, ...(r.problems.length ? { 'x-renat-problems': encodeURIComponent(JSON.stringify(r.problems)) } : {}) })
        res.end(r.bytes)
      }
      if (req.method === 'GET' && p === '/api/export.wav') {
        const q = url.searchParams, num = (k: string) => (q.has(k) ? Number(q.get(k)) : undefined)
        const bits = q.get('bits') === '16' ? 16 : 32
        return wavOut(await session.exportWav({ from_s: num('from'), to_s: num('to'), bits }), (session.store.current.content.title || 'work') + (q.has('from') || q.has('to') ? ` ${num('from') ?? 0}-${num('to') ?? session.store.current.content.clock.duration_s}s` : ''))
      }
      if (req.method === 'GET' && p === '/api/captures') return json(200, session.captures())
      if (req.method === 'GET' && p === '/api/sweeps') return json(200, session.sweeps())
      if (req.method === 'GET' && p === '/api/pad') return json(200, session.pad())
      const pp = req.method === 'GET' ? p.match(/^\/api\/pending\/([\w-]+)\/realtime-plan$/) : null
      if (pp) {
        // listen to a waiting candidate (chosen ops, ?ops=0,2); the work is not changed
        const sel = url.searchParams.get('ops')
        const r = await session.pendingForRealtime(pp[1]!, sel ? sel.split(',').map(Number).filter(Number.isInteger) : undefined)
        if (!r) return json(404, { error: 'unknown candidate' })
        if ('error' in r) return json(409, { code: 'invalid-op', message: r.error })
        const plan = buildRtPlan(r.content, session.store.registry, r.render, true)
        return json(200, servePlan(plan))
      }
      const pr = req.method === 'GET' ? p.match(/^\/api\/proposals\/([\w-]+)\/realtime-plan$/) : null
      if (pr) {
        // listen to a validated proposal before applying it (?params={"drive":4}); the work is not changed
        let params: Record<string, ParamValue> | undefined
        try { params = url.searchParams.has('params') ? JSON.parse(url.searchParams.get('params')!) : undefined } catch { return json(400, { error: 'params is not JSON' }) }
        const r = await session.proposalRealtimePlan(pr[1]!, params)
        if (!r) return json(404, { error: 'no validated proposal' })
        if ('error' in r) return json(409, { code: 'invalid-op', message: r.error })
        return json(200, servePlan(r))
      }
      const sc = req.method === 'GET' ? p.match(/^\/api\/sweeps\/([\w-]+)\/(\d+)\/realtime-plan$/) : null
      if (sc) {
        // listen to a sweep candidate (the work is not changed)
        const r = await session.sweepCandidateForRealtime(sc[1]!, Number(sc[2]))
        if (!r) return json(404, { error: 'unknown sweep candidate' })
        const plan = buildRtPlan(r.content, session.store.registry, r.render, true)
        return json(200, servePlan(plan))
      }
      // several reach results blended (V2-IMPL-129): ?ids=a,b&w=0.3,0.7 — ops and each goal measured, or a plan
      if (req.method === 'GET' && (p === '/api/reach-blend' || p === '/api/reach-blend-plan' || p === '/api/reach-blend-render')) {
        const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean), ws = (url.searchParams.get('w') ?? '').split(',').map(Number)
        if (!ids.length || ids.length > 4 || ws.length !== ids.length) return json(400, { ok: false, code: 'invalid-command', message: 'ids=a,b (up to 4) and w= one weight each' })
        const r = await session.reachBlend(ids.map((id, i) => ({ id, w: ws[i]! })), p === '/api/reach-blend')
        if (!r.ok) return json(r.code === 'not-found' ? 404 : 409, r)
        // the whole blended work rendered, as /api/render gives the work's own: the lanes can show the blend
        if (p === '/api/reach-blend-render') { const t = await renderViewJson(await session.renderOther(r.content)); res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return res.end(t) }
        if (p === '/api/reach-blend') return json(200, { ok: true, ops: r.ops, goals: r.goals })
        const rt = await session.contentForRealtime(r.content)
        return json(200, servePlan(buildRtPlan(rt.content, session.store.registry, rt.render, true)))
      }
      // a reach result part of the way (V2-IMPL-125): its ops and measure, or its realtime plan to listen to
      const rm = req.method === 'GET' ? p.match(/^\/api\/reach\/([\w-]+)\/(morph|morph-plan)$/) : null
      if (rm) {
        const t = Number(url.searchParams.get('t') ?? '1')
        const r = await session.reachMorph(rm[1]!, t, rm[2] === 'morph')
        if (!r.ok) return json(r.code === 'not-found' ? 404 : 409, r)
        if (rm[2] === 'morph') return json(200, { ok: true, t, ops: r.ops, measured: r.measured, distance: r.distance })
        const rt = await session.contentForRealtime(r.content)
        return json(200, servePlan(buildRtPlan(rt.content, session.store.registry, rt.render, true)))
      }
      const cw = req.method === 'GET' ? p.match(/^\/api\/captures\/([\w-]+)\.wav$/) : null
      if (cw) {
        const c = session.captures().find(x => x.id === cw[1])
        if (!c) return json(404, { error: 'unknown capture' })
        return wavOut(await session.exportWav({ hash: c.hash, from_s: c.from_s, to_s: c.to_s, bits: url.searchParams.get('bits') === '16' ? 16 : 32 }), c.label || c.id)
      }
      // the expression language as a typed grammar (GBNF) for constrained decoding: an AI writes only expressions
      // Table compiles (?kind=shape|number|motion). Read-only; agents may.
      // the work (or the part around some nodes) as Act text, and the lazy help
      if (req.method === 'GET' && p === '/api/act') { const q = url.searchParams, snapshot = session.store.current.content; await faustReady(snapshot); return text(200, renderAct(snapshot, session.store.registry, { ...(q.get('around') ? { around: q.get('around')!.split(',') } : {}), ...(q.has('depth') ? { depth: Math.max(0, Math.min(8, Number(q.get('depth')))) } : {}) })) }
      if (req.method === 'GET' && p === '/api/probe') {
        const q = url.searchParams, r = await session.probe(q.get('node') ?? '', q.get('port') ?? undefined, Number(q.get('segs') ?? 8))
        return q.get('format') === 'json' ? json(r.ok ? 200 : 409, r) : text(r.ok ? 200 : 409, r.ok ? r.line + '\n' : `${r.code}: ${r.message}\n`)
      }
      if (req.method === 'GET' && (p === '/api/look' || p === '/api/listen')) {
        // the sense itself (Session.sense): a picture of one output's waveform and spectrogram, or its samples as WAV
        const q = url.searchParams, num = (k: string) => {
          const a = q.getAll(k)
          if (!a.length) return undefined
          return a.length === 1 && a[0]!.trim() ? Number(a[0]) : NaN
        }
        if (p === '/api/look' && q.get('view') === 'motion') {
          // a moving form: its points at a few times, from the front and from above
          const m = await session.senseMotion(q.get('node') ?? '', num('from') ?? 0, num('to'), num('frames') ?? 6)
          if (!m.ok) return json(409, m)
          res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'x-renat-axes': encodeURIComponent(JSON.stringify({ node: q.get('node'), view: 'motion', times_s: m.times, points: m.points, rows: ['front x-z', 'above x-y'], colour: 'speed' })) })
          return res.end(Buffer.from(m.png))
        }
        const gain = num('gain_db') ?? 0
        const r = await session.sense(q.get('node') ?? '', q.get('port') ?? undefined, num('from') ?? 0, num('to'), undefined, gain)
        if (!r.ok) return json(409, r)
        const axes = JSON.stringify({ node: q.get('node'), port: r.port, from_s: r.from_s, to_s: r.to_s, rate: r.rate, peak: r.peak, spectrogram_hz: r.hi_hz ? [r.lo_hz, r.hi_hz] : null, frequency_axis: r.hi_hz ? 'log' : null, db_range: r.hi_hz ? 80 : null, top_dbfs: r.hi_hz ? -gain : null })
        const body = p === '/api/look' ? r.png : r.wav
        res.writeHead(200, { 'content-type': p === '/api/look' ? 'image/png' : 'audio/wav', 'cache-control': 'no-store', 'x-renat-axes': encodeURIComponent(axes) })
        return res.end(Buffer.from(body))
      }
      if (req.method === 'GET' && p === '/api/act/grammar') return text(200, actGbnf(session.store.registry))
      if (req.method === 'GET' && p === '/api/act/spec') return text(200, actSpec(session.store.registry, url.searchParams.get('module') ?? undefined))
      if (req.method === 'GET' && p === '/api/grammar') { const r = await session.grammar(url.searchParams.get('kind') ?? 'shape'); return json(r.ok ? 200 : 422, r) }
      if (req.method === 'GET' && p === '/api/library/tools') return json(200, session.library.tools())
      const fg = req.method === 'GET' ? p.match(/^\/api\/fragments\/([0-9a-f]{16})$/) : null
      if (fg) { const f = session.library.get(fg[1]!); return json(f ? 200 : 404, f ?? { error: 'unknown fragment' }) }
      if (req.method === 'GET' && p === '/api/versions') return json(200, session.store.versions())
      const vp = req.method === 'GET' ? p.match(/^\/api\/versions\/([\w-]+)\/realtime-plan$/) : null
      if (vp) {
        // listen to a saved version (the work is not changed)
        const r = await session.versionForRealtime(vp[1]!)
        if (!r) return json(404, { error: 'unknown version' })
        const plan = buildRtPlan(r.content, session.store.registry, r.render, true)
        return json(200, { ...plan, sig: planSignature(plan), version: r.version.id, externals: plan.externals.map(x => ({ ...x, data: Array.from(x.data) })) })
      }
      const vc = req.method === 'GET' ? p.match(/^\/api\/versions\/([\w-]+)\/compare$/) : null
      if (vc) { const r = await session.compareVersion(vc[1]!); return json(r.ok ? 200 : 404, r) }
      if (req.method === 'GET' && p === '/api/pending') return json(200, session.store.pending(url.searchParams.get('all') === '1'))
      if (req.method === 'GET' && p === '/api/capabilities/report') return json(200, session.capabilityReport())
      // what a module view's author needs to know: contract, rules, tokens, a skeleton (V2-IMPL-118)
      if (req.method === 'GET' && p === '/api/views/guide') return json(200, viewGuide())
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
      if (!b || typeof b !== 'object') return json(400, { error: 'JSON object expected' })
      const expected = (x: any) => {
        if (!x || !Number.isSafeInteger(x.revision) || typeof x.hash !== 'string') throw Object.assign(new Error('expected {revision, hash} required'), { status: 400 })
        return { revision: x.revision, hash: x.hash }
      }
      // the start page (src/host/home.ts) that started this host asks for a launch link with the secret it gave it,
      // each time the person opens this work from there; nothing else knows that secret
      if (p === '/api/home-launch') {
        const secret = process.env.RENAT_HOME_SECRET
        if (!secret || req.headers['x-renat-home'] !== secret) return json(403, { ok: false, code: 'forbidden' })
        const k = randomBytes(24).toString('base64url'); launchKeys.add(k)
        return json(200, { ok: true, launch: `/?k=${k}` })
      }
      // a fresh one-time launch link, for the person (open the work in another browser)
      if (p === '/api/launch') {
        if (principal !== 'human') return json(403, { ok: false, code: 'forbidden', message: 'only the person at the open page can make a launch link' })
        const k = randomBytes(24).toString('base64url'); launchKeys.add(k)
        return json(200, { ok: true, launch: `/?k=${k}` })
      }
      if (p === '/api/commit') {
        const origin = originOf(b.origin)
        // the host's own commands use these ids (adopting a candidate, reverting, a fragment, a tool...): a
        // client that took one first could block the human's later step with "command-id-reused"
        if (typeof b.commandId === 'string' && RESERVED_COMMAND_ID.test(b.commandId)) return json(400, { ok: false, code: 'invalid-command', message: `commandId may not start with ${b.commandId.split('-')[0]}- (the host's own commands use it)` })
        if (origin !== 'human' && Array.isArray(b.ops)) {
          const bad = await session.badShapes(b.ops)
          if (bad.length) return json(422, { ok: false, code: 'bad-shape', message: `shape does not compile: ${bad.map(x => `${x.node}${x.at !== undefined ? ` at ${x.at}` : ''}: ${x.error}`).join('; ')}`, shapes: bad })
        }
        const r = session.commit({ ...b, origin }); return json(r.ok ? 200 : 409, r)
      }
      if (p === '/api/faust/check') {
        // compile a Faust program (nothing changes): the compiler's message, or its inputs, outputs and controls
        try { const f = await compileFaust(String(b.code ?? '')); return json(200, { ok: true, inputs: f.meta.inputs, outputs: f.meta.outputs, controls: f.meta.controls, bytes: f.bytes.length }) }
        catch (e) { return json(200, { ok: false, message: (e as Error).message }) }
      }
      if (p === '/api/act') {
        // Act text (src/core/act.ts) → the ordinary typed commands → one commit under the same rules as /api/commit
        const origin = originOf(b.origin)
        if (typeof b.commandId === 'string' && RESERVED_COMMAND_ID.test(b.commandId)) return json(400, { ok: false, code: 'invalid-command', message: 'reserved commandId prefix' })
        const base = expected(b.expected)
        if (typeof b.text !== 'string') return json(400, { ok: false, code: 'invalid-command', message: 'Act text required' })
        const { content: before, head } = session.store.current
        const scope = b.replace && Array.isArray(b.around) && b.around.length
          ? actScope(before, b.around.map(String), Math.max(0, Math.min(8, Number(b.depth ?? 1)))) : undefined
        const low = await lowerActReady(() => b.replace ? reconcileAct(before, session.store.registry, b.text, scope) : lowerAct(before, session.store.registry, b.text))
        if (!low.ok) return json(422, { ok: false, code: 'act-error', errors: low.errors })
        const stale = base.hash !== head.hash || base.revision !== head.revision || head.revision !== session.store.current.head.revision
        // A no-op must not acknowledge someone else's edit and silently advance the caller's base.
        if (!low.ops.length) return stale
          ? json(409, { ok: false, code: 'stale', message: 'the work changed since the text was read', head: session.store.current.head })
          : json(200, { ok: true, head, digest: '' })
        const attempt = { expectedRevision: base.revision, expectedHash: base.hash, origin, ops: low.ops, ...(b.rebase === true ? { rebase: true } : {}), ...(Number.isFinite(Number(b.fence)) && b.fence !== undefined ? { fence: Number(b.fence) } : {}),
          ...(b.offer === true ? { offer: true, ...(typeof b.rationale === 'string' ? { rationale: b.rationale.slice(0, 400) } : {}) } : {}) }
        const pv = b.dry ? session.store.preview({ ...attempt, commandId: 'act-dry', label: 'act preview' }) : null
        if (pv && !pv.ok) return json(409, { ...pv, dry: true, preview: pv })
        if (origin !== 'human') {
          const bad = await session.badShapes(low.ops)
          if (bad.length) return json(422, { ok: false, code: 'bad-shape', message: `shape does not compile: ${bad.map(x => `${x.node}${x.at !== undefined ? ` at ${x.at}` : ''}: ${x.error}`).join('; ')}` })
        }
        // Preview the authorised snapshot once. Do not recompute each probe with a person's privileges.
        const measure = (content: typeof before) => Array.isArray(b.probe) ? Promise.all(b.probe.slice(0, 8).map(async (x: unknown) => {
          const [nd, pt] = String(x).split('.')
          const q = await session.probe(nd!, pt, 8, content)
          return q.ok ? q.line : nd + ': ' + q.message
        })) : undefined
        if (pv) {
          const probes = await measure(pv.next)
          return json(200, { ok: true, dry: true, ops: low.ops.length, digest: actDigest(before, pv.next), preview: pv, ...(probes ? { probes } : {}) })
        }
        // An empty replacement can delete the entire view. The editor also asks before discarding
        // protected or captured work. Confirmation is bound to the same expected head.
        if (b.replace && !stale && b.confirmChange !== true) {
          const affected = new Set<string>()
          const empty = !b.text.split('\n').some((line: string) => line.trim() && !line.trim().startsWith('#'))
          for (const op of low.ops) {
            if (op.op !== 'removeNode' && op.op !== 'replaceModule' && op.op !== 'setProtected') continue
            const id = op.op === 'removeNode' ? op.id : op.node
            const n = before.nodes[id]
            if (n && (empty || (origin === 'human' && (n.protected.length || n.pinned || n.state ||
                Object.keys(n.overrides ?? {}).length || Object.keys(n.regions ?? {}).length)))) affected.add(id)
          }
          if (affected.size) return json(409, { ok: false, code: 'confirm-change', empty, affected: [...affected], message: 'review the replacement before applying it' })
        }
        let wouldBe: string
        try { wouldBe = actDigest(before, applyOps(before, low.ops, session.store.registry, origin).next) } catch { wouldBe = '' }
        const label = 'act: ' + (wouldBe.slice(0, 80) || b.text.trim().split('\n')[0]!.slice(0, 60))
        const commandId = typeof b.commandId === 'string' ? b.commandId : `act-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
        const r = session.commit({ ...attempt, commandId, label })
        if (!r.ok) return json(409, r)
        if (r.reused) return json(200, { ok: true, head: r.head, reused: true, digest: '' })
        const after = session.store.current.content
        const probes = await measure(after)
        return json(200, { ok: true, head: r.head, digest: actDigest(before, after), ...(probes ? { probes } : {}) })
      }
      if (p === '/api/presence') {
        const pt = Array.isArray(b?.point) && b.point.length === 3 && b.point.every((x: unknown) => Number.isFinite(Number(x))) ? b.point.map(Number) as [number, number, number] : undefined
        const tm = Array.isArray(b?.time) && b.time.length === 2 && b.time.every((x: unknown) => Number.isFinite(Number(x))) ? b.time.map(Number) as [number, number] : undefined
        const doing = ['looking', 'thinking', 'trying', 'changing', 'listening', 'done'].includes(b?.doing) ? b.doing : undefined
        return json(200, session.attend(principal, { ...(Array.isArray(b?.nodes) ? { nodes: b.nodes } : {}), ...(typeof b?.view === 'string' ? { view: b.view } : {}), ...(pt ? { point: pt } : {}), ...(tm ? { time: tm } : {}), ...(typeof b?.say === 'string' ? { say: b.say } : {}), ...(doing ? { doing } : {}) }))
      }
      if (p === '/api/renat-law') {
        // a law in RENAT AI's own form (its JSON expression tree) → Act text for a law node in Table's language, wired
        // from `input` and into `into` (V2-IMPL-85). Nothing is changed: applying it is an /api/act like any edit
        const t = toTableLaw(b?.law)
        if (!t.ok) return json(422, { ok: false, code: 'law-error', message: t.message })
        const c = session.store.current.content
        let id = typeof b.id === 'string' && /^[a-z_][a-z0-9_]*$/.test(b.id) ? b.id : 'renat_law', q = 2
        while (c.nodes[id]) id = `${b.id ?? 'renat_law'}_${q++}`
        const act = [`${id} = law(law=${JSON.stringify(t.law)}) @control  # RENAT AI law (${t.states} states)`,
          ...(typeof b.input === 'string' ? [`${b.input} -> ${id}.s1`] : []), ...(typeof b.into === 'string' ? [`${id}.out -> ${b.into}`] : [])].join('\n')
        return json(200, { ok: true, id, law: t.law, act })
      }
      if (p === '/api/utterance') {
        // a line said (V2-IMPL-80): the person's recognised speech or typing; the agent's words (speak: the page says them)
        if (typeof b?.text !== 'string' || !b.text.trim()) return json(400, { ok: false, code: 'invalid-command', message: 'text required' })
        const pt = Array.isArray(b?.point) && b.point.length === 3 && b.point.every((x: unknown) => Number.isFinite(Number(x))) ? b.point.map(Number) as [number, number, number] : undefined
        return json(200, session.utter(principal, { text: b.text, ...(b.speak ? { speak: true } : {}), ...(typeof b.lang === 'string' ? { lang: b.lang } : {}), ...(Array.isArray(b.nodes) ? { nodes: b.nodes.map(String) } : {}), ...(typeof b.view === 'string' ? { view: b.view } : {}), ...(pt ? { point: pt } : {}), ...(b.heard && typeof b.heard === 'object' ? { heard: { seconds: Number(b.heard.seconds) || 0, ms: Number(b.heard.ms) || 0 } } : {}) }))
      }
      if (p === '/api/learn') {
        // a new rule from a demonstration (V2-IMPL-77): candidates and their Act text; applying is a separate commit
        if (typeof b?.target !== 'string') return json(400, { ok: false, code: 'invalid-command', message: 'target "node.port" required' })
        const r = await session.learnRule(b.target, { by: principal, ...(Array.isArray(b.inputs) ? { inputs: b.inputs.map(String) } : {}), ...(typeof b.into === 'string' ? { into: b.into } : {}) })
        return json(r.ok ? 200 : 422, r)
      }
      if (p === '/api/interrupt') {
        // the person stops the agent (a button, a word, a gesture): its in-flight commands are refused
        if (principal !== 'human') return json(403, { error: 'only the person interrupts' })
        return json(200, session.interrupt(typeof b?.reason === 'string' ? b.reason : ''))
      }
      if (p === '/api/preview') return json(200, session.store.preview({ ...b, origin: originOf(b.origin) }))
      if (p === '/api/sensitivity') {
        const r = await session.sensitivity({ node: String(b.node ?? ''), ...(b.output ? { output: b.output } : {}), ...(b.from_s !== undefined ? { from_s: Number(b.from_s) } : {}), ...(b.to_s !== undefined ? { to_s: Number(b.to_s) } : {}) })
        return json(r.ok ? 200 : 409, r)
      }
      if (p === '/api/sweep') {
        // explore one value: render candidates, change nothing (adopting one is a normal commit)
        const r = await session.sweep({ node: String(b.node ?? ''), param: String(b.param ?? ''), values: Array.isArray(b.values) ? b.values : [], ...(b.param2 ? { ...(b.node2 ? { node2: String(b.node2) } : {}), param2: String(b.param2), values2: Array.isArray(b.values2) ? b.values2 : [] } : {}), ...(b.output ? { output: b.output } : {}), ...(b.from_s !== undefined ? { from_s: Number(b.from_s) } : {}), ...(b.to_s !== undefined ? { to_s: Number(b.to_s) } : {}) }, originOf(b.origin))
        return json(r.ok ? 200 : 409, r)
      }
      if (p === '/api/reach') {
        // reach a drawn goal (V2-IMPL-121): one at a time per host; progress as `reach` events; nothing changes
        if (reaching) return json(409, { ok: false, code: 'busy', message: 'a reach is running; stop it first (POST /api/reach/stop)' })
        reaching = { stop: false }
        const job = reaching
        try {
          const r = await session.reach({ output: b.output ?? {}, feature: b.feature, goal: Array.isArray(b.goal) ? b.goal : [], ...(Array.isArray(b.params) ? { params: b.params } : {}),
            ...(b.over_time !== undefined ? { over_time: Number(b.over_time) } : {}), ...(b.budget !== undefined ? { budget: Number(b.budget) } : {}), ...(b.seed !== undefined ? { seed: Number(b.seed) } : {}), ...(b.goal_from && typeof b.goal_from === 'object' ? { goal_from: b.goal_from } : {}), ...(Array.isArray(b.also) ? { also: b.also } : {}), ...(b.contrived && typeof b.contrived === 'object' ? { contrived: { ...(Number.isFinite(Number(b.contrived.seed)) ? { seed: Number(b.contrived.seed) } : {}) } } : {}) },
            originOf(b.origin), st => send('reach', st), () => job.stop)
          return json(r.ok ? 200 : 409, r)
        } finally { reaching = null }
      }
      // a performance on the pad kept as the work's automation (V2-IMPL-137): POST {ids, path: [{t, w: [...]}]} → ops
      if (p === '/api/reach-blend-path') {
        const ids = Array.isArray(b.ids) ? b.ids.map(String).slice(0, 4) : [], path = Array.isArray(b.path) ? b.path.slice(0, 4000) : []
        if (!ids.length || path.length < 2) return json(400, { ok: false, code: 'invalid-command', message: 'ids and a path of at least 2 points [{t, w}]' })
        const r = await session.reachBlend(ids.map((id: string) => ({ id, w: 0 })), false, path)
        return json(r.ok ? 200 : (r.code === 'not-found' ? 404 : 409), r.ok ? { ok: true, ops: r.ops } : r)
      }
      // the shared intention pad (V2-IMPL-131): the person and agents put reach results on it; only the person applies
      if (p === '/api/pad') {
        const r = session.editPad({ ...(b.add ? { add: b.add } : {}), ...(b.move ? { move: b.move } : {}), ...(typeof b.remove === 'string' ? { remove: b.remove } : {}), ...(b.clear === true ? { clear: true } : {}) }, principal === 'human' ? 'human' : originOf(b.origin))
        return json(r.ok ? 200 : 409, r)
      }
      if (p === '/api/reach/stop') { if (reaching) reaching.stop = true; return json(200, { ok: true, running: !!reaching }) }
      if (p === '/api/undo' || p === '/api/redo') {
        const origin = originOf(b.origin)
        if (b.expected !== undefined) {
          const base = expected(b.expected), { head } = session.store.current
          if (base.revision !== head.revision || base.hash !== head.hash) return json(409, { ok: false, code: 'stale', message: 'work changed since the history was read', head })
        }
        const r = p === '/api/undo' ? session.undo(origin) : session.redo(origin)
        return json(r.ok ? 200 : 409, r)
      }
      if (p === '/api/capture') {
        if (typeof b.node !== 'string' || !Number.isFinite(Number(b.at_s))) return json(400, { error: 'node and at_s required' })
        const r = await session.captureState(b.node, Number(b.at_s), originOf(b.origin), expected(b.expected))
        return json(r.ok ? 200 : 409, r)
      }
      if (p === '/api/proposals') { const r = await session.propose({ ...b, origin: principal === 'human' ? 'human' : originOf(b.origin) }); return json(200, { ...r, manifest: undefined }) }
      // try a validated proposal in a copy of the work and measure it: an agent may (it changes nothing)
      const tr = p.match(/^\/api\/proposals\/([\w-]+)\/trial$/)
      if (tr) { const r = await session.trialProposal(tr[1]!, { params: b.params, connect: b.connect }); return json(r.ok ? 200 : 409, r) }
      const m = p.match(/^\/api\/proposals\/([\w-]+)\/(apply|reject)$/)
      if (m) {
        if (principal !== 'human') return json(403, { error: 'applying or rejecting a capability is a human decision' })
        if (m[2] === 'reject') return json(200, { ok: session.reject(m[1]!) })
        const r = session.apply(m[1]!, 'human', expected(b.expected), b.overrides ?? {})
        return json(r.ok ? 200 : 409, r)
      }
      if (p === '/api/tools') {
        if (!Number.isSafeInteger(b.from) || !Number.isSafeInteger(b.to)) return json(400, { error: 'from and to (history revisions) required' })
        const r = session.recordTool(b.from, b.to, String(b.name ?? ''), originOf(b.origin)); return json(r.ok ? 200 : 409, r)
      }
      if (p === '/api/layout') {
        const ids = Array.isArray(b.nodes) && b.nodes.every((x: unknown) => typeof x === 'string') ? b.nodes : undefined
        const r = session.autoLayout(ids, originOf(b.origin), expected(b.expected)); return json(r.ok ? 200 : 409, r)
      }
      if (p === '/api/captures') {
        const r = session.capture(Number(b.from_s), Number(b.to_s), String(b.label ?? ''), originOf(b.origin)); return json(r.ok ? 200 : 409, r)
      }
      if (p === '/api/fragments') {
        if (!Array.isArray(b.nodes) || !b.nodes.every((x: unknown) => typeof x === 'string')) return json(400, { error: 'nodes (ids) required' })
        const r = session.saveFragment(b.nodes, String(b.title ?? '')); return json(r.ok ? 200 : 409, r)
      }
      const fi = p.match(/^\/api\/fragments\/([0-9a-f]{16})\/insert$/)
      if (fi) {
        const at = { x: Number(b.at?.x ?? 0), y: Number(b.at?.y ?? 0) }
        if (!Number.isFinite(at.x) || !Number.isFinite(at.y)) return json(400, { error: 'at must be numbers' })
        const r = session.insertFragment(fi[1]!, at, b.bind ?? {}, originOf(b.origin), expected(b.expected)); return json(r.ok ? 200 : 409, r)
      }
      const lt = p.match(/^\/api\/library\/tools\/([0-9a-f]{16})\/import$/)
      if (lt) { const r = session.importTool(lt[1]!, principal === 'human' ? 'human' : 'agent'); return json(r.ok ? 200 : 409, r) }
      const tm = p.match(/^\/api\/tools\/([\w-]+)\/(register|run|share)$/)
      if (tm) {
        if (tm[2] === 'share') { const r = session.shareTool(tm[1]!, principal === 'human' ? 'human' : 'agent'); return json(r.ok ? 200 : 409, r) }
        if (tm[2] === 'register') { const r = session.registerTool(tm[1]!, principal === 'human' ? 'human' : 'agent'); return json(r.ok ? 200 : 409, r) }
        const r = session.runTool(tm[1]!, b.bind ?? {}, originOf(b.origin), expected(b.expected)); return json(r.ok ? 200 : 409, r)
      }
      if (p === '/api/versions') return json(200, session.store.saveVersion(String(b.label ?? ''), originOf(b.origin)))
      const vo = p.match(/^\/api\/versions\/([\w-]+)\/offer$/)
      if (vo) {
        const r = session.store.offerVersion(vo[1]!, originOf(b.origin))
        if (!r.ok && r.code === 'conflict-pending') session.emit('pending', { id: (r as any).pending })
        return json(!r.ok && r.code === 'conflict-pending' ? 200 : 409, r)
      }
      if (p === '/api/revert') {
        if (principal !== 'human') return json(403, { error: 'a selective revert is a human decision (an agent may undo its own last step)' })
        if (!Number.isSafeInteger(b.seq)) return json(400, { error: 'seq required' })
        const r = session.revertStep(b.seq, 'human', expected(b.expected), b.includeLater === true, Number.isSafeInteger(b.through) ? b.through : b.seq)
        return json(r.ok ? 200 : 409, r)
      }
      const pme = p.match(/^\/api\/pending\/([\w-]+)\/measure$/)
      if (pme) { const r = await session.measurePending(pme[1]!, Array.isArray(b.ops) ? b.ops.map(Number) : undefined, b.output); return json(r.ok ? 200 : 409, r) }
      const pm = p.match(/^\/api\/pending\/([\w-]+)\/(adopt|reject)$/)
      if (pm) {
        if (principal !== 'human') return json(403, { error: 'resolving a conflict-pending candidate is a human decision' })
        if (pm[2] === 'reject') { const r = session.rejectPending(pm[1]!, 'human'); return json(r.ok ? 200 : 409, r) }
        if (b.ops !== undefined && !Array.isArray(b.ops)) return json(400, { error: 'ops must be a list of op indices' })
        const r = session.adoptPending(pm[1]!, 'human', expected(b.expected), b.ops)
        return json(r.ok ? 200 : 409, r)
      }
      if (p === '/api/views/observe') {
        // the page reports how a module's view behaved in the person's hands; only the page does (V2-IMPL-118)
        if (principal !== 'human') return json(403, { error: 'only the page reports its views' })
        return json(200, session.observeView(b))
      }
      if (p === '/api/perf') {
        // a page's own performance measurement (#perf=): kept beside the work for the measuring script to read
        if (principal !== 'human') return json(403, { error: 'only the page measures itself' })
        writeFileSync(join(session.store.dir, 'perf.json'), JSON.stringify(b, null, 1))
        return json(200, { ok: true })
      }
      if (p === '/api/intent') {
        const ai = process.env.RENAT_AI_URL
        if (!ai) return json(503, { ok: false, code: 'ai-offline', message: 'RENAT AI가 연결되어 있지 않습니다. 작품은 그대로 직접 편집할 수 있습니다(연결하려면 호스트를 RENAT_AI_URL과 함께 시작).' })
        try {
          const r = await fetch(ai, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ intent: String(b.text ?? '').slice(0, 4000), table: `http://${host}:${port}`, work: session.view().head }), signal: AbortSignal.timeout(15_000) })
          return json(r.status, await r.json().catch(() => ({ ok: false, message: 'RENAT AI의 응답을 읽을 수 없습니다' })))
        } catch (e) {
          return json(502, { ok: false, code: 'ai-unreachable', message: `RENAT AI(${ai})에 연결할 수 없습니다: ${(e as Error).name === 'TimeoutError' ? '15초 안에 응답이 없음' : (e as Error).message}. 작품은 그대로 직접 편집할 수 있습니다.` })
        }
      }
      return json(404, { error: 'not found' })
    } catch (e) {
      const err = e as Error & { status?: number }
      return json(err.status ?? (e instanceof SyntaxError ? 400 : 500), { error: err.message })
    }
  })
  server.listen(port, host)
  const info = join(session.store.dir, '.table-session.json')
  const ready = new Promise<{ url: string; launch: string }>(r => server.once('listening', () => {
    const real = (server.address() as { port: number }).port
    const u = `http://${host}:${real}`
    writeFileSync(info, JSON.stringify({ url: u, token, pid: process.pid }), { mode: 0o600 })
    chmodSync(info, 0o600) // a stale file from an earlier run keeps its mode otherwise
    r({ url: u, launch: `${u}/?k=${launchKey}` })
  }))
  server.on('close', () => rmSync(info, { force: true }))
  return { server, token, launchKey, ready }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const dir = resolve(args[0] ?? 'work')
  const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined }
  // --recover: a person chose to open a damaged work at its last readable revision (see WorkStore.open)
  // a folder with no work in it becomes a new, empty work (named after the folder): starting is one command, no flags
  const fresh = !opt('--create') && !existsSync(join(dir, 'journal.jsonl')) && !existsSync(join(dir, 'work.json'))
  const name = dir.split(sep).pop() || 'work', id = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'work'
  const session = opt('--create') ? Session.create(dir, opt('--create')!, opt('--title'))
    : fresh ? Session.create(dir, id, name) : Session.open(dir, { recover: args.includes('--recover') })
  if (fresh) console.log(`new work "${name}" in ${dir}`)
  if (opt('--library')) session.library = new FragmentLibrary(resolve(opt('--library')!))
  const { ready } = startServer(session, Number(opt('--port') ?? 4870))
  ready.then(({ launch }) => console.log(`Renat Table V2 — open ${launch}  (work: ${dir})`))
  const stop = () => { session.close(); process.exit(0) }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}
