/**
 * LCE end to end with open source Table has never seen (V2-IMPL-97, artificial life → sound → a second world). The
 * need: "a flock that I can calm into one body or scatter; its togetherness is the sound's brightness, and when it
 * crowds it pushes my pebbles". Table has no agents. The intelligence (search: PyPI Mesa 3.5.4, Apache-2.0,
 * agent-based modelling; the boids adapter on Mesa's ContinuousSpace; the panels) is the development session's.
 *   node scripts/trials/lce-flock.ts <dir>
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { resolveDeps } from '../../src/host/deps.ts'
import { Session } from '../../src/host/session.ts'

const dir = process.argv[2] ?? 'trial-lce-flock'
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const T: Record<string, number> = {}
const t0 = performance.now(), mark = (k: string) => { T[k] = +((performance.now() - t0) / 1000).toFixed(2) }
rmSync(dir, { recursive: true, force: true })
const RATE = 30, DUR = 8
const tree = (xs: string[]): string => xs.length === 1 ? xs[0]! : `min(${tree(xs.slice(0, xs.length >> 1))}, ${tree(xs.slice(xs.length >> 1))})`
const PEBBLES = tree(Array.from({ length: 12 }, (_, i) => `length(p - vec3(${(0.3 * Math.cos(i * 2.4) * Math.sqrt(i / 12)).toFixed(3)}, ${(0.3 * Math.sin(i * 2.4) * Math.sqrt(i / 12)).toFixed(3)}, 0.03)) - 0.025`))
const PUSH = 'normalize(vec3(p.x, p.y + 0.0001, 0.0)) * 2.0 * s1 * step(0.0, p.z - 0.005) + vec3(0.0, 0.0, -9.8) - 0.6 * v'
const DRONE = `import("stdfaust.lib");
b = hslider("bright",0.3,0,1,0.0001) : si.smooth(0.995);
process = (os.sawtooth(110) + os.sawtooth(110 * 1.003) * 0.7) : fi.resonlp(150 + 4000 * b * b, 1.5, 1) * (0.05 + 0.2 * b);`
const s = Session.create(dir, 'lce-flock', 'Flock')
const PIECE = `title "Flock"
clock rate=${RATE} duration=${DUR} audio=48000
wind = oscillator(freq=0.15, amp=0.02, offset=0) @control
drone = faust(code=${JSON.stringify(DRONE)})
spk = audio_out(gain=0.8)
drone.out1 -> spk.left; drone.out1 -> spk.right
slabm = field_mesh(field="max(max(abs(p.x) - 0.5, abs(p.y) - 0.5), abs(p.z + 0.02) - 0.02)", size=0.6, res=32)
pebm = field_mesh(field=${JSON.stringify(PEBBLES)}, size=0.4, res=80)
pebs = mesh_view(motion=${JSON.stringify(PUSH)}, bodies=pieces, bounce=0.35, friction=0.4, sound="stone")
pebm -> pebs.mesh
show = mesh_view(sound="slate", motion_hz=${RATE})
slabm -> show.mesh
pebs.thing -> show.with1`
if (process.env.PIECE_OUT) writeFileSync(process.env.PIECE_OUT, PIECE)
{ const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
  if (!low.ok) throw new Error(JSON.stringify(low.errors))
  const h = s.store.current.head
  if (!s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'flock work', ops: low.ops }).ok) throw new Error('piece')
}
mark('work_ready')
const LOCK = [{ name: 'numpy', version: '>=1.26', platform: 'any', sha256: null, license: 'BSD-3-Clause' }, { name: 'mesa', version: '==3.5.4', platform: 'any', sha256: null, license: 'Apache-2.0' }]
const code = `"""A flock (boids) on Mesa's agents and continuous space (Apache-2.0). Adapter for RENAT Table (Module Protocol)."""
import sys
if "/deps" not in sys.path:
    sys.path.insert(0, "/deps")
import numpy as np
import mesa
from mesa.space import ContinuousSpace


class Bird(mesa.Agent):
    def __init__(self, model, v):
        super().__init__(model)
        self.v = np.array(v, dtype=float)

    def step(self):
        m = self.model
        nb = m.space.get_neighbors(self.pos, m.radius, include_center=False)
        if nb:
            c = np.mean([n.pos for n in nb], 0) - np.array(self.pos)
            a = np.mean([n.v for n in nb], 0)
            self.v += m.cohesion * c + m.alignment * (a - self.v)
        self.v += m.wind
        sp = np.linalg.norm(self.v)
        self.v = self.v / max(sp, 1e-9) * m.speed
        m.space.move_agent(self, tuple((np.array(self.pos) + self.v) % m.size))


class World(mesa.Model):
    def __init__(self, p, seed):
        super().__init__(rng=int(seed))
        self.size, self.radius, self.cohesion, self.alignment, self.speed = 10.0, float(p["radius"]), float(p["cohesion"]), float(p["alignment"]), float(p["speed"])
        self.wind = np.zeros(2)
        self.space = ContinuousSpace(self.size, self.size, True)
        for i in range(int(p["birds"])):
            b = Bird(self, [self.random.uniform(-1, 1), self.random.uniform(-1, 1)])
            self.space.place_agent(b, (self.random.uniform(0, self.size), self.random.uniform(0, self.size)))

    def step(self):
        self.agents.shuffle_do("step")


class Flock:
    def init(self, params, seed):
        self.p, self.seed = dict(params), int(params["seed"])
        self.w = World(self.p, self.seed)
        return {"ready": True}

    def step(self, inputs, n, rate_hz):
        wind = np.asarray(inputs.get("wind", np.zeros(n)), dtype=float)
        al, cr = np.zeros(n), np.zeros(n)
        for k in range(n):
            self.w.wind = np.array([float(wind[k]), 0.0])
            self.w.step()
            v = np.array([b.v for b in self.w.agents])
            al[k] = float(np.linalg.norm(v.mean(0)) / max(self.w.speed, 1e-9))
            cr[k] = float(np.mean([len(self.w.space.get_neighbors(b.pos, self.w.radius, include_center=False)) for b in self.w.agents]))
        return {"together": al, "crowd": cr}

    def reset(self):
        self.w = World(self.p, self.seed)
        return {"reset": True}
`
const port = (id: string, direction: 'in' | 'out', extra = {}) => ({ id, direction, type: 'signal', unit: '1', time_domain: 'control', timestamp: 'sample-index', latency_s: 0, buffering: 'block', ...extra })
const num = (id: string, d: number, lo: number, hi: number, unit?: string) => ({ id, type: 'number', default: d, range: [lo, hi], update: 'rebuild', modulatable: false, ...(unit ? { unit } : {}) })
const manifest = {
  lce: '01-draft.2',
  module: { id: 'ext.mesa.flock', version: '0.1.0', hash: '0'.repeat(64), title: 'Flock (Mesa)' },
  source: { files: [{ path: 'module.py', sha256: '0'.repeat(64) }, { path: 'surface.json', sha256: '0'.repeat(64) }, { path: 'murmur.html', sha256: '0'.repeat(64) }], entrypoint: 'module:Flock', runtime: 'python3', abi: 'renat-module-py/0' },
  capabilities: ['alife.agents', 'signal.generate'], project_revision: null, dependencies: { lock: LOCK },
  rights: { license: 'Apache-2.0', author: 'adapter: development session; agents: Mesa authors (Apache-2.0)', provenance: 'PyPI Mesa 3.5.4; scripts/trials/lce-flock.ts', trust: 'third-party' },
  permissions: { network: false, filesystem: 'none', subprocess: false, devices: [] },
  resources: { cpu_s: 60, mem_mb: 1024, wall_s: 60 }, side_effects: [],
  ports: [port('wind', 'in', { optional: true }), port('together', 'out'), port('crowd', 'out')],
  parameters: [{ id: 'birds', type: 'integer', default: 40, range: [2, 200], update: 'rebuild', modulatable: false }, { id: 'seed', type: 'integer', default: 1, range: [0, 1000000], update: 'rebuild', modulatable: false },
    num('radius', 1.5, 0.2, 5), num('cohesion', 0.02, 0, 0.2), num('alignment', 0.08, 0, 0.5), num('speed', 0.1, 0.01, 0.5)],
  lifecycle: { supports: ['init', 'step', 'reset'], modes: ['batch'], deterministic: true, seed: 'unused', state_migration: 'reset' },
  tests: [{ id: 'fixture.json', kind: 'conformance' }], evidence: [],
}
const surface = { catalog: 'renat.panels/0.1', panels: [
  { kind: 'macro', title: '흩어진 무리 → 한 몸처럼', bind: [{ param: 'alignment', from: 0.0, to: 0.3 }, { param: 'cohesion', from: 0.0, to: 0.05 }, { param: 'radius', from: 0.6, to: 2.5 }] },
  { kind: 'xy', title: '빠르기와 시야', x: { param: 'speed' }, y: { param: 'radius' } },
  { kind: 'widget', title: '무리의 시간 (위로 끌면 한 몸처럼)', file: 'murmur.html', binds: ['alignment'], reads: ['together', 'crowd'] }] }
// a view no catalog has, drawn from the flock's own outputs: togetherness over time as a ribbon whose width is the
// crowding; dragging up asks for a more aligned flock (the page only asks; Table decides and records it)
const MURMUR = `<!doctype html><style>body{margin:0;font:11px sans-serif;color:#dcf;background:transparent}canvas{width:100%;height:150px;touch-action:none;cursor:ns-resize}</style>
<canvas id=c width=480 height=300></canvas><div id=t>무리를 기다리는 중</div>
<script>
const c = document.getElementById('c'), g = c.getContext('2d'); let al = 0.08, lo = 0, hi = 0.5, tg = null, cr = null, dur = 0
const at = (o, i, n) => { if (!o) return 0; const k = Math.min(o.lo.length - 1, Math.floor(i / n * o.lo.length)); return (o.lo[k] + o.hi[k]) / 2 }
function draw() { g.clearRect(0, 0, 480, 300)
  const y = 290 - 280 * (al - lo) / (hi - lo); g.strokeStyle = '#a7f'; g.setLineDash([6, 6]); g.beginPath(); g.moveTo(0, y); g.lineTo(480, y); g.stroke(); g.setLineDash([])
  if (tg) { const cmax = cr ? Math.max(1, cr.max) : 1
    for (let x = 0; x < 480; x += 3) { const v = at(tg, x, 480), w = 2 + 26 * at(cr, x, 480) / cmax; g.fillStyle = 'hsla(' + (260 - 140 * v) + ',80%,65%,0.8)'; g.fillRect(x, 290 - 280 * v - w / 2, 3, w) }
    document.getElementById('t').textContent = '뭉침 ' + tg.last.toFixed(2) + ' · 붐빔 ' + (cr ? cr.last.toFixed(1) : '-') + ' · 정렬 ' + al.toFixed(2) + ' (' + dur + ' s)' } }
addEventListener('message', e => { const d = e.data || {}
  if (d.type === 'state' && d.params && d.params.alignment) { al = d.params.alignment.value; lo = d.params.alignment.min; hi = d.params.alignment.max }
  if (d.type === 'outputs' && d.outputs) { tg = d.outputs.together; cr = d.outputs.crowd; dur = d.duration_s }
  draw() })
let down = false
c.onpointerdown = e => { down = true; c.setPointerCapture(e.pointerId); parent.postMessage({ type: 'gesture', active: true }, '*') }
c.onpointermove = e => { if (!down) return; const r = c.getBoundingClientRect(); al = Math.min(hi, Math.max(lo, lo + (hi - lo) * (1 - (e.clientY - r.top) / r.height))); draw() }
c.onpointerup = () => { if (!down) return; down = false; parent.postMessage({ type: 'gesture', active: false }, '*'); parent.postMessage({ type: 'set', values: { alignment: al } }, '*') }
parent.postMessage({ type: 'ready' }, '*'); draw()
</script>`
const deps = await resolveDeps(manifest as any)
if (!deps.ok) throw new Error(JSON.stringify(deps))
mark('dependencies_ready')
const N = 60
const windIn = Array.from({ length: N }, (_, i) => 0.02 * Math.sin(2 * Math.PI * 0.15 * i / RATE))
const orig = JSON.parse(execFileSync('python3', ['-I', '-c', `import sys, json; sys.path.insert(0, ${JSON.stringify(deps.dir)})
exec(${JSON.stringify(code.replace('if "/deps" not in sys.path:\n    sys.path.insert(0, "/deps")\n', ''))})
f = Flock(); f.init({"birds": 40, "seed": 1, "radius": 1.5, "cohesion": 0.02, "alignment": 0.08, "speed": 0.1}, 0)
o = f.step({"wind": ${JSON.stringify(windIn)}}, ${N}, ${RATE})
print(json.dumps({k: [float(v) for v in o[k]] for k in o}))`], { encoding: 'utf8' }))
const fixture = { id: 'ext.mesa.flock', description: 'The flock in the sandbox is the flock Mesa runs directly (same seed, same wind).',
  cases: [{ id: 'wind', params: {}, inputs: { wind: windIn }, n: N, rate_hz: RATE, expect: { together: [{ check: 'approx', value: orig.together, atol: 1e-9 }], crowd: [{ check: 'approx', value: orig.crowd, atol: 1e-9 }] } }] }
const tmpDir = join(dir, '..', `${dir.split('/').pop()}-bundle`)
rmSync(tmpDir, { recursive: true, force: true }); mkdirSync(tmpDir, { recursive: true })
writeFileSync(join(tmpDir, 'module.py'), code); writeFileSync(join(tmpDir, 'module.json'), JSON.stringify(manifest, null, 1)); writeFileSync(join(tmpDir, 'fixture.json'), JSON.stringify(fixture)); writeFileSync(join(tmpDir, 'surface.json'), JSON.stringify(surface, null, 1)); writeFileSync(join(tmpDir, 'murmur.html'), MURMUR)
execFileSync('python3', ['-c', `import sys; sys.path.insert(0, ${JSON.stringify(join(ROOT, 'contracts/lce-01/tools'))}); import lce_conformance as c; c.seal(${JSON.stringify(tmpDir)})`])
const files = Object.fromEntries(['module.json', 'module.py', 'fixture.json', 'surface.json', 'murmur.html'].map(n => [n, readFileSync(join(tmpDir, n), 'utf8')]))
rmSync(tmpDir, { recursive: true, force: true })
// the bundle alone (for scripts/verify-make-hybrid-ui.py, where an agent proposes it to a work made in the page)
if (process.env.BUNDLE_OUT) { writeFileSync(process.env.BUNDLE_OUT, JSON.stringify({ files, deps_dir: deps.dir })); process.exit(0) }
const p = await s.propose({ intent: 'a flock I can calm into one body or scatter; its togetherness is the brightness; crowding pushes my pebbles', origin: 'ai:dev-session', files,
  suggest: { node: { id: 'flock', label: 'Flock', params: {} }, connect: [{ from: { node: 'wind', port: 'out' }, to: { node: '$new', port: 'wind' } }] } })
mark('validated')
if (p.status !== 'validated') { console.log(JSON.stringify({ T, status: p.status, error: p.error }, null, 1)); process.exit(1) }
const trial = await s.trialProposal(p.id, { connect: true }) as any
mark('first_preview')
let h = s.store.current.head
const ap = s.apply(p.id, 'human', { revision: h.revision, hash: h.hash })
if (!ap.ok) throw new Error(JSON.stringify(ap))
h = s.store.current.head
const wire = s.commit({ commandId: 'wire', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'togetherness is brightness, crowding pushes',
  ops: [{ op: 'connect', edge: { id: 'f1', from: { node: 'flock', port: 'together' }, to: { node: 'drone', port: 'k1' } } }, { op: 'connect', edge: { id: 'f2', from: { node: 'flock', port: 'crowd' }, to: { node: 'show', port: 's1' } } }] as any })
if (!wire.ok) throw new Error(JSON.stringify(wire))
const measure = async () => {
  const r = await s.render()
  const failed = Object.entries(r.nodes).filter(([, x]) => x.status !== 'ok' && x.status !== 'cached').map(([id, x]) => `${id}: ${x.error}`)
  const tg = r.nodes['flock']?.outputs['together'] as Float64Array, cr = r.nodes['flock']?.outputs['crowd'] as Float64Array
  const spk = r.nodes['spk']?.outputs['out_left'] as Float64Array, ph = r.nodes['show']?.outputs['hits'] as Float64Array | undefined
  const late = (a: Float64Array) => +(Array.from(a.slice(Math.floor(a.length * 0.75))).reduce((x, y) => x + y, 0) / Math.ceil(a.length * 0.25)).toFixed(3)
  let e = 0; for (let i = Math.floor(spk.length * 0.75); i < spk.length; i++) e += spk[i]! ** 2
  return { failed, together_last_quarter: late(tg), crowd_last_quarter: late(cr), sound_rms_last_quarter: +Math.sqrt(e / (spk.length * 0.25)).toFixed(4), pebble_strikes: ph ? Array.from(ph).reduce((a, b) => a + b, 0) : null }
}
const m1 = await measure()
mark('usable_in_work')
// the person moves the meaning handle to "one body" (alignment, cohesion, radius together), then to "scattered"
const handle = async (t: number) => {
  h = s.store.current.head
  s.commit({ commandId: `h${t}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: `한 몸처럼 ${t * 100}%`, ops: [
    { op: 'setParam', node: 'flock', param: 'alignment', value: 0.3 * t }, { op: 'setParam', node: 'flock', param: 'cohesion', value: 0.05 * t }, { op: 'setParam', node: 'flock', param: 'radius', value: 0.6 + 1.9 * t }] })
  return measure()
}
const one = await handle(1), scattered = await handle(0)
const headBefore = s.store.current.head.hash
s.close()
const s2 = Session.open(dir)
const r3 = await s2.render()
const tg3 = r3.nodes['flock']?.outputs['together'] as Float64Array
const reopened = { same_head: s2.store.current.head.hash === headBefore, same_flock: +(Array.from(tg3.slice(Math.floor(tg3.length * 0.75))).reduce((x, y) => x + y, 0) / Math.ceil(tg3.length * 0.25)).toFixed(3) === scattered.together_last_quarter, panels: (s2.view().surfaces['flock']?.panels ?? []).map(x => x.title) }
s2.close()
mark('reopened')
console.log(JSON.stringify({ intelligence: 'development session (search, choice, adapter, panels); Table: resolve, isolate, validate, preview, apply, run, edit, save, reopen',
  times_s: T, dependencies: { packages: deps.packages.map(x => `${x.name} ${x.version} (${x.license})`), megabytes: +(deps.bytes / 1e6).toFixed(1) },
  validated: { isolation: p.evidence.isolation, validate_ms: p.evidence.validate_ms }, preview: trial ? { ok: trial.ok, error: trial.error ?? null } : null,
  default_flock: m1, one_body: one, scattered, reopened }, null, 1))
