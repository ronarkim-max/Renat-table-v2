/**
 * A module page written with the official MCP Apps SDK (@modelcontextprotocol/ext-apps, MIT), as an author writes it
 * for any MCP Apps host, running in Table's inspector: the fold's transfer curve; dragging it calls the tool
 * `set_params`. Built from scripts/trials/hostile-widget.ts's work (a tone, its amp protected, through the fold).
 * Checked by scripts/verify-mcp-app-ui.py.
 *   node scripts/trials/mcp-app-widget.ts <dir>
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Session } from '../../src/host/session.ts'
import type { Op } from '../../src/core/types.ts'

const dir = process.argv[2] ?? 'trial-mcp-app-widget'
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
rmSync(dir, { recursive: true, force: true })
const s = Session.create(dir, 'mcp-app', 'Fold view (MCP Apps)')
const reg = s.store.registry
const osc = reg.native('renat.prim.oscillator').manifest.module.hash, spk = reg.native('renat.prim.audio_out').manifest.module.hash
let h = s.store.current.head
const base: Op[] = [
  { op: 'pinModule', pin: reg.pinOf(osc) }, { op: 'pinModule', pin: reg.pinOf(spk) }, { op: 'setClock', rate_hz: 100, duration_s: 1, audio_hz: 48000 } as Op,
  { op: 'addNode', node: { id: 'tone', module: osc, label: 'Tone', params: { freq: 220, amp: 0.5 }, seed: 0, protected: ['amp'], state: null, at: { x: 0, y: 0 }, domain: 'audio' } },
  { op: 'addNode', node: { id: 'spk', module: spk, label: 'Out', params: {}, seed: 0, protected: [], state: null, at: { x: 400, y: 0 } } },
]
{ const r = s.commit({ commandId: 'base', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'tone', ops: base }) as any; if (!r.ok) throw new Error(JSON.stringify(r).slice(0, 400)) }

const CODE = `import numpy as np
class Fold:
    def init(self, p, seed):
        self.d = float(p["drive"]); self.m = float(p["mix"]); return {"ready": True}
    def step(self, inputs, n, rate_hz):
        x = inputs.get("in", np.zeros(n))
        return {"out": (1 - self.m) * x + self.m * np.sin(self.d * np.pi / 2 * x)}
    def reset(self): return {"reset": True}
`
// what the page tries; each attempt reports whether it got through. Network attempts point at the workspace's
// own host as well as outside: the page must not reach either (its API would act with the person's cookie).
// the page as an MCP Apps author writes it: the SDK's App, its handlers, callServerTool; bundled into one file
const VIEW_SRC = `import { App } from '@modelcontextprotocol/ext-apps/app-with-deps'
const c = document.getElementById('c'), g = c.getContext('2d'), t = document.getElementById('t')
let drive = 1, lo = 0, hi = 20, down = false
function draw() { g.clearRect(0, 0, 480, 300); g.strokeStyle = '#fb7'; g.lineWidth = 3; g.beginPath()
  for (let x = 0; x <= 480; x += 4) { const u = x / 240 - 1, y = 150 - 130 * Math.sin(drive * Math.PI / 2 * u); x ? g.lineTo(x, y) : g.moveTo(x, y) }
  g.stroke(); t.textContent = 'drive ' + drive.toFixed(2) }
const app = new App({ name: 'fold-curve', version: '1.0.0' })
app.ontoolresult = r => { const p = r.structuredContent && r.structuredContent.params && r.structuredContent.params.drive; if (p) { drive = p.value; lo = p.min; hi = p.max; draw() } }
c.onpointerdown = e => { down = true; c.setPointerCapture(e.pointerId) }
c.onpointermove = e => { if (!down) return; const r = c.getBoundingClientRect(); drive = Math.min(hi, Math.max(lo, lo + (hi - lo) * (1 - (e.clientY - r.top) / r.height))); draw() }
c.onpointerup = async () => { if (!down) return; down = false
  const res = await app.callServerTool({ name: 'set_params', arguments: { values: { drive } } }).catch(e => ({ error: String(e) }))
  window.__last = res }
window.__app = app
app.connect().then(() => { document.body.dataset.connected = '1'; draw() })
`
const bundle = await (await import('esbuild')).build({ stdin: { contents: VIEW_SRC, resolveDir: ROOT, loader: 'js' }, bundle: true, format: 'iife', write: false, minify: true, target: 'es2022' })
// VIEW_HTML=<file>: a page written elsewhere (e.g. by RENAT AI's model, genesis/view_maker.py) instead, bound to
// drive and mix, proposed under VIEW_ORIGIN (scripts/verify-generated-views.py)
const OWN = process.env.VIEW_HTML ? readFileSync(process.env.VIEW_HTML, 'utf8') : null
const VIEW = OWN ?? `<!doctype html><style>body{margin:0;font:11px sans-serif;color:#fdc}canvas{width:100%;height:150px;touch-action:none;cursor:ns-resize}</style>
<canvas id=c width=480 height=300></canvas><div id=t>connecting</div><script>${bundle.outputFiles[0]!.text.replace(/<\/script/gi, '<\\/script')}</script>`
const mdir = join(dir, '..', `${dir.split('/').pop()}-module`)
rmSync(mdir, { recursive: true, force: true }); mkdirSync(mdir, { recursive: true })
const man = {
  lce: '01-draft.2',
  module: { id: 'test.fold_mcp_view', version: '0.1.0', hash: '0'.repeat(64), title: 'Fold' },
  source: { files: [{ path: 'module.py', sha256: '0'.repeat(64) }, { path: 'surface.json', sha256: '0'.repeat(64) }, { path: 'curve.html', sha256: '0'.repeat(64) }], entrypoint: 'module:Fold', runtime: 'python3', abi: 'renat-module-py/0' },
  capabilities: ['test'], project_revision: null,
  dependencies: { lock: [{ name: 'numpy', version: '>=1.26', platform: 'any', sha256: null, license: 'BSD-3-Clause' }] },
  rights: { license: 'LicenseRef-owner-pending', author: 'development session; view on @modelcontextprotocol/ext-apps (MIT)', provenance: 'scripts/trials/mcp-app-widget.ts', trust: 'ai-generated' },
  permissions: { network: false, filesystem: 'none', subprocess: false, devices: [] },
  resources: { cpu_s: 5, mem_mb: 512, wall_s: 3 }, side_effects: [],
  ports: [{ id: 'in', direction: 'in', type: 'signal', unit: '1', time_domain: 'audio', timestamp: 'sample-index', latency_s: 0, buffering: 'block', optional: true },
    { id: 'out', direction: 'out', type: 'signal', unit: '1', time_domain: 'audio', timestamp: 'sample-index', latency_s: 0, buffering: 'block' }],
  parameters: [{ id: 'drive', type: 'number', default: 1, range: [0, 20], update: 'rebuild' }, { id: 'mix', type: 'number', default: 1, range: [0, 1], update: 'rebuild' }],
  lifecycle: { supports: ['init', 'step', 'reset'], modes: ['batch'], deterministic: true, seed: 'unused', state_migration: 'reset' },
  tests: [{ id: 'fixture.json', kind: 'conformance' }], evidence: [],
}
writeFileSync(join(mdir, 'module.py'), CODE); writeFileSync(join(mdir, 'module.json'), JSON.stringify(man, null, 1))
writeFileSync(join(mdir, 'fixture.json'), JSON.stringify({ id: 'test.fold_mcp_view', cases: [{ id: 'bounded', params: {}, n: 256, rate_hz: 48000, expect: { out: [{ check: 'finite' }] } }] }))
writeFileSync(join(mdir, 'surface.json'), JSON.stringify({ catalog: 'renat.panels/0.1', panels: [{ kind: 'widget', title: OWN ? '생성된 조작 화면' : '접힘 곡선 (MCP Apps SDK로 쓴 화면)', file: 'curve.html', binds: OWN ? ['drive', 'mix'] : ['drive'], ...(process.env.VIEW_SDK ? { sdk: 'mcp-apps' } : {}), reads: ['out'] }] }))
writeFileSync(join(mdir, 'curve.html'), VIEW)
execFileSync('python3', ['-c', `import sys; sys.path.insert(0, ${JSON.stringify(join(ROOT, 'contracts/lce-01/tools'))}); import lce_conformance as c; c.seal(${JSON.stringify(mdir)})`])
const files = Object.fromEntries(['module.json', 'module.py', 'fixture.json', 'surface.json', 'curve.html'].map(n => [n, readFileSync(join(mdir, n), 'utf8')]))
rmSync(mdir, { recursive: true, force: true })
const p = await s.propose({ intent: 'fold the tone', origin: process.env.VIEW_ORIGIN ?? 'ai:dev-session', files, suggest: { node: { id: 'fx', label: 'Fold', params: {} }, connect: [{ from: { node: 'tone', port: 'out' }, to: { node: '$new', port: 'in' } }] } })
if (p.status !== 'validated') { console.log(JSON.stringify(p.error)); process.exit(1) }
h = s.store.current.head
const ap = s.apply(p.id, 'human', { revision: h.revision, hash: h.hash })
if (!ap.ok) throw new Error(JSON.stringify(ap))
h = s.store.current.head
if (!s.commit({ commandId: 'wire', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'to speaker', ops: [
  { op: 'connect', edge: { id: 'w1', from: { node: 'fx', port: 'out' }, to: { node: 'spk', port: 'left' } } }] }).ok) throw new Error('wire')
console.log(JSON.stringify({ ok: true, revision: s.store.current.head.revision }))
s.close()
