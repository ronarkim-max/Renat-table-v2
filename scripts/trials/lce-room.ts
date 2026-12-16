/**
 * LCE end to end with open source Table has never seen (V2-IMPL-91, sound). The need: "this click should sound as if
 * struck in a real room whose size and walls I can change". Table has reverbs and resonators but no room
 * acoustics. Recombining primitives cannot place a source and a listener in a box with absorbing walls.
 *
 * What plays the AI here: this script, written by the development session. It is not RENAT AI's intelligence. The
 * search, the choice and the adapter were done by the session; Table's part is everything after.
 *   search    PyPI: pyroomacoustics (image-source room impulse responses), MIT, wheels for this Python
 *   download  Table resolves the module's dependency lock at proposal time: wheels only, licences read from each
 *             package (scipy BSD), content-addressed folder, mounted read-only at /deps in the sandbox
 *   adapter   a Module-Protocol class: audio in → the room's impulse response (computed by the library) → audio
 *             out, block by block with an overlap tail (state: snapshot/restore)
 *   checks    the fixture compares an impulse through the module with the library's own RIR (match with the
 *             original); Table validates it isolated, a person previews and applies; the work plays it; a person
 *             edits the walls; the work is closed and reopened with no AI and renders the same
 *   node scripts/trials/lce-room.ts <dir>
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { resolveDeps } from '../../src/host/deps.ts'
import { Session } from '../../src/host/session.ts'
import { buildRtPlan } from '../../src/core/rtplan.ts'

const dir = process.argv[2] ?? 'trial-lce-room'
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const T: Record<string, number> = {}
const t0 = performance.now(), mark = (k: string) => { T[k] = +((performance.now() - t0) / 1000).toFixed(2) }
rmSync(dir, { recursive: true, force: true })

// 1. the work as it is: a resonant click, straight to the speaker
const s = Session.create(dir, 'lce-room', 'Room')
const CLICK = `import("stdfaust.lib");
process = ba.pulsen(1, 24000) : fi.resonbp(900, 6, 1) * 0.8;`
{ const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, `title "Room"
clock rate=100 duration=4 audio=48000
src = faust(code=${JSON.stringify(CLICK)})
spk = audio_out(gain=0.8)
src.out1 -> spk.left; src.out1 -> spk.right`))
  if (!low.ok) throw new Error(JSON.stringify(low.errors))
  const h = s.store.current.head
  if (!s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'click', ops: low.ops }).ok) throw new Error('piece')
}
const before = await s.render()
const dry = before.nodes['spk']!.outputs['out_left'] as Float64Array
mark('work_ready')

// 2. the adapter the session wrote after reading the library's API (ShoeBox, Material, compute_rir)
const LOCK = [{ name: 'numpy', version: '>=1.26', platform: 'any', sha256: null, license: 'BSD-3-Clause' },
  { name: 'pyroomacoustics', version: '==0.11.0', platform: 'any', sha256: null, license: 'MIT' }]
const code = `"""A room around a sound: pyroomacoustics' image-source impulse response of a shoebox room (MIT), applied to the
input block by block. Adapter for RENAT Table (Module Protocol); the acoustics are the library's own."""
import sys
if "/deps" not in sys.path:
    sys.path.insert(0, "/deps")
import numpy as np
import pyroomacoustics as pra
from scipy.signal import oaconvolve


def room_rir(p, fs):
    dim = [max(1.0, float(p["width"])), max(1.0, float(p["depth"])), max(1.0, float(p["height"]))]
    room = pra.ShoeBox(dim, fs=int(fs), materials=pra.Material(min(0.99, max(0.01, float(p["absorption"])))), max_order=int(p["order"]))
    at = lambda fx, fy, z: [0.05 * dim[0] + 0.9 * dim[0] * min(1.0, max(0.0, fx)), 0.05 * dim[1] + 0.9 * dim[1] * min(1.0, max(0.0, fy)), z]
    room.add_source(at(float(p["src_x"]), float(p["src_y"]), 1.5))
    room.add_microphone(at(float(p["mic_x"]), float(p["mic_y"]), 1.6))
    room.compute_rir()
    return np.asarray(room.rir[0][0], dtype=float)


class Room:
    def init(self, params, seed):
        self.p = dict(params)
        self.rir, self.fs, self.tail, self.pos = None, None, np.zeros(0), 0
        return {"ready": True}

    def step(self, inputs, n, rate_hz):
        if self.rir is None or self.fs != rate_hz:
            self.fs = rate_hz
            self.rir = room_rir(self.p, rate_hz)
        x = np.asarray(inputs.get("in", np.zeros(n)), dtype=float)
        y = oaconvolve(x, self.rir)
        if len(self.tail):
            m = min(len(self.tail), len(y))
            y[:m] += self.tail[:m]
            if len(self.tail) > len(y):
                y = np.concatenate([y, self.tail[len(y):]])
        self.tail = y[n:].copy()
        w = float(self.p["wet"])
        # the response itself, from the start (for a realtime convolution node to play: Python computes, it plays)
        ir = np.zeros(n)
        if self.pos < len(self.rir):
            m = min(n, len(self.rir) - self.pos)
            ir[:m] = self.rir[self.pos:self.pos + m]
        self.pos += n
        return {"out": (1.0 - w) * x + w * y[:n], "ir": ir}

    def reset(self):
        self.tail, self.pos = np.zeros(0), 0
        return {"reset": True}

    def snapshot(self):
        return {"tail": self.tail.tolist(), "pos": self.pos}

    def restore(self, state):
        self.tail, self.pos = np.asarray(state["tail"], dtype=float), int(state["pos"])
        return {"restored": True}
`
const port = (id: string, direction: 'in' | 'out', extra = {}) => ({ id, direction, type: 'signal', unit: '1', time_domain: 'audio', timestamp: 'sample-index', latency_s: 0, buffering: 'block', ...extra })
const num = (id: string, d: number, lo: number, hi: number, unit?: string) => ({ id, type: 'number', default: d, range: [lo, hi], update: 'rebuild', modulatable: false, ...(unit ? { unit } : {}) })
const manifest = {
  lce: '01-draft.2',
  module: { id: 'ext.pyroomacoustics.room', version: '0.1.0', hash: '0'.repeat(64), title: 'Room (pyroomacoustics)' },
  source: { files: [{ path: 'module.py', sha256: '0'.repeat(64) }, { path: 'surface.json', sha256: '0'.repeat(64) }, { path: 'decay.html', sha256: '0'.repeat(64) }], entrypoint: 'module:Room', runtime: 'python3', abi: 'renat-module-py/0' },
  capabilities: ['audio.space', 'audio.reverb'], project_revision: null,
  dependencies: { lock: LOCK },
  rights: { license: 'MIT', author: 'adapter: development session; acoustics: pyroomacoustics authors (MIT)', provenance: 'PyPI pyroomacoustics 0.11.0; scripts/trials/lce-room.ts', trust: 'third-party' },
  permissions: { network: false, filesystem: 'none', subprocess: false, devices: [] },
  resources: { cpu_s: 30, mem_mb: 1024, wall_s: 30 }, side_effects: [],
  ports: [port('in', 'in', { optional: true }), port('out', 'out'), port('ir', 'out')],
  parameters: [num('width', 6, 1, 40, 'm'), num('depth', 4, 1, 40, 'm'), num('height', 3, 1, 20, 'm'), num('absorption', 0.3, 0.01, 0.99),
    num('src_x', 0.3, 0, 1), num('src_y', 0.3, 0, 1), num('mic_x', 0.7, 0, 1), num('mic_y', 0.6, 0, 1),
    { id: 'order', type: 'integer', default: 12, range: [0, 40], update: 'rebuild', modulatable: false }, num('wet', 1, 0, 1)],
  lifecycle: { supports: ['init', 'step', 'reset', 'snapshot', 'restore'], modes: ['batch'], deterministic: true, seed: 'unused', state_migration: 'reset' },
  tests: [{ id: 'fixture.json', kind: 'conformance' }], evidence: [],
}

// 3. download (Table's resolver: the same one proposals use) and the original's own answer for the fixture
const deps = await resolveDeps(manifest as any)
if (!deps.ok) throw new Error(JSON.stringify(deps))
mark('dependencies_ready')
const N = 4096
const orig = JSON.parse(execFileSync('python3', ['-I', '-c', `import sys, json; sys.path.insert(0, ${JSON.stringify(deps.dir)})
import pyroomacoustics as pra
r = pra.ShoeBox([6, 4, 3], fs=48000, materials=pra.Material(0.3), max_order=12)
r.add_source([0.3 + 5.4 * 0.3, 0.2 + 3.6 * 0.3, 1.5]); r.add_microphone([0.3 + 5.4 * 0.7, 0.2 + 3.6 * 0.6, 1.6]); r.compute_rir()
h = r.rir[0][0]; print(json.dumps({"rir": [float(v) for v in h[:${N}]], "rt60": float(pra.experimental.measure_rt60(h, fs=48000))}))`], { encoding: 'utf8' }))
const impulse = Array.from({ length: N }, (_, i) => (i === 0 ? 1 : 0))
const fixture = {
  id: 'ext.pyroomacoustics.room', description: 'An impulse through the module is the library\'s own room impulse response (same room, same positions).',
  cases: [{ id: 'rir', params: {}, inputs: { in: impulse }, n: N, rate_hz: 48000, expect: { out: [{ check: 'approx', value: orig.rir, atol: 1e-9 }] } }],
}
// the interface the session invented for this purpose: a floor plan (room size, where the sound and the ear are)
// and one handle for "bare → furnished" (walls soften, reflections shorten, the room gets a little smaller)
const surface = { catalog: 'renat.panels/0.1', panels: [
  { kind: 'plane', title: '방 평면', width: { param: 'width' }, depth: { param: 'depth' },
    points: [{ label: '소리', x: { param: 'src_x' }, y: { param: 'src_y' } }, { label: '귀', x: { param: 'mic_x' }, y: { param: 'mic_y' } }] },
  { kind: 'macro', title: '빈 방 → 가구 찬 방', bind: [{ param: 'absorption', from: 0.1, to: 0.7 }, { param: 'order', from: 24, to: 6 }, { param: 'width', from: 8, to: 6 }] },
  { kind: 'widget', title: '잔향 곡선 (끌어서 벽을 바꿈)', file: 'decay.html', binds: ['absorption'] },
] }
// a control no catalog has: the room's decay drawn as a curve; dragging the curve down makes the walls softer
const DECAY = `<!doctype html><style>body{margin:0;font:11px sans-serif;color:#cfd;background:transparent}canvas{width:100%;height:170px;touch-action:none;cursor:ns-resize}</style>
<canvas id=c width=480 height=340></canvas><div id=t></div>
<script>
const c = document.getElementById('c'), g = c.getContext('2d'); let a = 0.3, lo = 0.01, hi = 0.99
function draw() { g.clearRect(0, 0, 480, 340); g.strokeStyle = '#7fd'; g.lineWidth = 3; g.beginPath()
  for (let x = 0; x <= 480; x += 4) { const t = x / 480 * 1.2, y = 20 + 300 * (1 - Math.exp(-t * 6.9 / Math.max(0.05, 0.16 * 60 / (-60 * Math.log(1 - a)) ))); x ? g.lineTo(x, y) : g.moveTo(x, y) }
  g.stroke(); document.getElementById('t').textContent = '흡음 ' + a.toFixed(2) + ' — 아래로 끌면 부드러운 벽' }
addEventListener('message', e => { const p = e.data && e.data.params && e.data.params.absorption; if (p) { a = p.value; lo = p.min; hi = p.max; draw() } })
let down = false
c.onpointerdown = e => { down = true; c.setPointerCapture(e.pointerId); parent.postMessage({ type: 'gesture', active: true }, '*') }
c.onpointermove = e => { if (!down) return; const r = c.getBoundingClientRect(); a = Math.min(hi, Math.max(lo, (e.clientY - r.top) / r.height)); draw() }
c.onpointerup = () => { if (!down) return; down = false; parent.postMessage({ type: 'gesture', active: false }, '*'); parent.postMessage({ type: 'set', values: { absorption: a } }, '*') }
parent.postMessage({ type: 'ready' }, '*'); draw()
</script>`
const tmpDir = join(dir, '..', `${dir.split('/').pop()}-bundle`)
rmSync(tmpDir, { recursive: true, force: true }); mkdirSync(tmpDir, { recursive: true })
writeFileSync(join(tmpDir, 'module.py'), code); writeFileSync(join(tmpDir, 'module.json'), JSON.stringify(manifest, null, 1)); writeFileSync(join(tmpDir, 'fixture.json'), JSON.stringify(fixture)); writeFileSync(join(tmpDir, 'surface.json'), JSON.stringify(surface, null, 1)); writeFileSync(join(tmpDir, 'decay.html'), DECAY)
execFileSync('python3', ['-c', `import sys; sys.path.insert(0, ${JSON.stringify(join(ROOT, 'contracts/lce-01/tools'))}); import lce_conformance as c; c.seal(${JSON.stringify(tmpDir)})`])
const files = Object.fromEntries(['module.json', 'module.py', 'fixture.json', 'surface.json', 'decay.html'].map(n => [n, readFileSync(join(tmpDir, n), 'utf8')]))
rmSync(tmpDir, { recursive: true, force: true })

// 4. propose: Table validates it isolated (its fixture against the original), then a preview in a copy of the work
const p = await s.propose({ intent: 'the click as if struck in a room whose size and walls I can change', origin: 'ai:dev-session', files,
  suggest: { node: { id: 'room', label: 'Room', params: {} }, connect: [{ from: { node: 'src', port: 'out1' }, to: { node: '$new', port: 'in' } }] } })
mark('validated')
if (p.status !== 'validated') { console.log(JSON.stringify({ T, status: p.status, error: p.error, evidence: p.evidence }, null, 1)); process.exit(1) }
const trial = await s.trialProposal(p.id, { connect: true }) as any
mark('first_preview')
// 5. a person applies it and puts it between the click and the speaker
let h = s.store.current.head
const ap = s.apply(p.id, 'human', { revision: h.revision, hash: h.hash })
if (!ap.ok) throw new Error(JSON.stringify(ap))
h = s.store.current.head
const edges = Object.values(s.store.current.content.edges).filter((e: any) => e.from.node === 'src' && e.to.node === 'spk').map((e: any) => e.id)
const rew = s.commit({ commandId: 'route', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'click through the room',
  ops: [...edges.map(id => ({ op: 'disconnect', id })), { op: 'connect', edge: { id: 'rl', from: { node: 'room', port: 'out' }, to: { node: 'spk', port: 'left' } } },
    { op: 'connect', edge: { id: 'rr', from: { node: 'room', port: 'out' }, to: { node: 'spk', port: 'right' } } }] as any })
if (!rew.ok) throw new Error(JSON.stringify(rew))
const r1 = await s.render()
mark('usable_in_work')
const panels = s.view().surfaces['room']?.panels ?? []
const wet1 = r1.nodes['spk']!.outputs['out_left'] as Float64Array
// how long the room rings after the first click: energy-decay time to −30 dB, ×2 (a T30 estimate of RT60)
const rt = (y: ArrayLike<number>, from: number, len: number) => { const e: number[] = []; let acc = 0
  for (let i = from + len - 1; i >= from; i--) { acc += y[i]! ** 2; e.unshift(acc) }
  const db = e.map(v => 10 * Math.log10(v / e[0]! + 1e-30)), a = db.findIndex(v => v < -5), b = db.findIndex(v => v < -35)
  return a < 0 || b < 0 ? null : +((b - a) / 48000 * 2).toFixed(3) }
const rtWork = rt(wet1, 0, 24000)
// 6. a person edits the walls (absorption 0.3 → 0.8): the room dries
h = s.store.current.head
s.commit({ commandId: 'walls', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'softer walls', ops: [{ op: 'setParam', node: 'room', param: 'absorption', value: 0.8 }] })
const r2 = await s.render()
const rtSoft = rt(r2.nodes['spk']!.outputs['out_left'] as Float64Array, 0, 24000)
// the realtime path: the module computes the response, a native convolution node plays it in the audio thread
const outBatch = r2.nodes['spk']!.outputs['out_left'] as Float64Array
h = s.store.current.head
const rtc = s.commit({ commandId: 'rt', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'play the room in the audio thread',
  ops: [{ op: 'pinModule', pin: s.store.registry.pinOf(s.store.registry.native('renat.prim.convolve').manifest.module.hash) }, { op: 'addNode', node: { id: 'conv', module: s.store.registry.native('renat.prim.convolve').manifest.module.hash, label: 'conv', params: { length_s: 1, mix: 1, gain: 1 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'disconnect', id: 'rl' }, { op: 'disconnect', id: 'rr' },
    { op: 'connect', edge: { id: 'k1', from: { node: 'src', port: 'out1' }, to: { node: 'conv', port: 'in' } } }, { op: 'connect', edge: { id: 'k2', from: { node: 'room', port: 'ir' }, to: { node: 'conv', port: 'ir' } } },
    { op: 'connect', edge: { id: 'k3', from: { node: 'conv', port: 'out' }, to: { node: 'spk', port: 'left' } } }] as any })
if (!rtc.ok) throw new Error(JSON.stringify(rtc))
const r4 = await s.render()
const outRt = r4.nodes['spk']!.outputs['out_left'] as Float64Array
// same sound as the module's own convolution, 128 samples later (the declared latency), up to the response length
let rtWorst = 0, rtPeak = 0
for (let i = 0; i + 128 < outRt.length && i < 48000 * 3; i++) { rtWorst = Math.max(rtWorst, Math.abs(outRt[i + 128]! - outBatch[i]!)); rtPeak = Math.max(rtPeak, Math.abs(outBatch[i]!)) }
const realtime = { worst_difference: +rtWorst.toExponential(2), relative: +(rtWorst / (rtPeak || 1)).toExponential(2), in_audio_thread_plan: buildRtPlan(s.store.current.content, s.store.registry, r4, true).nodes.some((q: any) => q.id === 'conv') }
const headBefore = s.store.current.head.hash
const sum = (a: ArrayLike<number>) => { let t = 0; for (let i = 0; i < a.length; i++) t += Math.abs(a[i]!); return +t.toFixed(6) }
const out2 = sum(outRt)
s.close()
// 7. no AI anywhere: reopen the folder and render — the module, its dependencies and the person's edit are there
const s2 = Session.open(dir)
const r3 = await s2.render()
const out3 = sum(r3.nodes['spk']!.outputs['out_left'] as Float64Array)
const reopened = { same_head: s2.store.current.head.hash === headBefore, same_sound: out3 === out2, absorption: s2.store.current.content.nodes['room']?.params['absorption'] }
s2.close()
mark('reopened')
console.log(JSON.stringify({
  intelligence: 'development session (search, choice, adapter); Table: resolve, isolate, validate, preview, apply, run, edit, save, reopen',
  times_s: T, dependencies: { packages: deps.packages, megabytes: +(deps.bytes / 1e6).toFixed(1), cached: deps.cached },
  validated: { conformance: p.evidence.conformance ? 'passed' : null, isolation: p.evidence.isolation, validate_ms: p.evidence.validate_ms },
  preview: trial ? { ok: trial.ok, error: trial.error ?? null, node_outputs: trial.outputs ? Object.keys(trial.outputs) : null, speaker_lufs_now: trial.speaker?.now?.integrated_lufs ?? null, speaker_lufs_with_room: trial.speaker?.with_proposal?.integrated_lufs ?? null, speaker_silent_blocks: [trial.speaker?.now?.silent_blocks, trial.speaker?.with_proposal?.silent_blocks] } : null,
  original_rt60_s: +orig.rt60.toFixed(3), work_rt60_s: rtWork, after_softer_walls_rt60_s: rtSoft, dry_peak: Math.max(...Array.from(dry.slice(0, 2000)).map(Math.abs)).toFixed(3),
  realtime, reopened, panels: panels.map(p => ({ kind: p.kind, title: p.title })),
}, null, 1))
