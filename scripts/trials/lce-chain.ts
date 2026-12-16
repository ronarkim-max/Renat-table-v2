/**
 * LCE end to end with open source Table has never seen (V2-IMPL-93, physics → sound → a second world). The need:
 * "a necklace of beads hangs from a point I can pull; when the beads hit the floor they ring, and the shaking pushes
 * the pebbles of my other world". Table's own worlds (Jolt) have rigid and soft things but no jointed chains.
 * The intelligence (search: PyPI pymunk 7.4.0, MIT, Chipmunk2D; the adapter; the panels) is the development
 * session's, not RENAT AI's. Table: resolve, isolate, validate against the original, preview, apply, run, edit,
 * save, reopen without AI.
 *   node scripts/trials/lce-chain.ts <dir>
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { resolveDeps } from '../../src/host/deps.ts'
import { Session } from '../../src/host/session.ts'

const dir = process.argv[2] ?? 'trial-lce-chain'
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const T: Record<string, number> = {}
const t0 = performance.now(), mark = (k: string) => { T[k] = +((performance.now() - t0) / 1000).toFixed(2) }
rmSync(dir, { recursive: true, force: true })
const RATE = 100, DUR = 8
// 1. the work as it is: a slow pull (an oscillator the person could replace by a hand), a struck voice, and a world
//    of pebbles on a slate whose force law reads s1 (Two Hands' world)
const tree = (xs: string[]): string => xs.length === 1 ? xs[0]! : `min(${tree(xs.slice(0, xs.length >> 1))}, ${tree(xs.slice(xs.length >> 1))})`
const PEBBLES = tree(Array.from({ length: 12 }, (_, i) => `length(p - vec3(${(0.3 * Math.cos(i * 2.4) * Math.sqrt(i / 12)).toFixed(3)}, ${(0.3 * Math.sin(i * 2.4) * Math.sqrt(i / 12)).toFixed(3)}, 0.03)) - 0.025`))
const PUSH = 'normalize(vec3(p.x, p.y + 0.0001, 0.0)) * 6.0 * s1 * step(0.0, p.z - 0.005) + vec3(0.0, 0.0, -9.8) - 0.6 * v'
const BELL = `import("stdfaust.lib");
g = hslider("hit",0,0,50,0.001);
trig = g > 0.00001;
process = no.noise * en.ar(0.0005, 0.012, trig) * min(1, 4 * sqrt(g)) : pm.marimbaModel(900, 2) * 0.6;`
const s = Session.create(dir, 'lce-chain', 'Necklace')
{ const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, `title "Necklace"
clock rate=${RATE} duration=${DUR} audio=48000
pull = oscillator(freq=0.35, amp=0.6, offset=0) @control
bell = faust(code=${JSON.stringify(BELL)})
spk = audio_out(gain=0.8)
bell.out1 -> spk.left; bell.out1 -> spk.right
slabm = field_mesh(field="max(max(abs(p.x) - 0.5, abs(p.y) - 0.5), abs(p.z + 0.02) - 0.02)", size=0.6, res=32)
pebm = field_mesh(field=${JSON.stringify(PEBBLES)}, size=0.4, res=80)
pebs = mesh_view(motion=${JSON.stringify(PUSH)}, bodies=pieces, bounce=0.35, friction=0.4, sound="stone")
pebm -> pebs.mesh
show = mesh_view(sound="slate", motion_hz=${RATE})
slabm -> show.mesh
pebs.thing -> show.with1`))
  if (!low.ok) throw new Error(JSON.stringify(low.errors))
  const h = s.store.current.head
  if (!s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'necklace work', ops: low.ops }).ok) throw new Error('piece')
}
mark('work_ready')

// 2. the adapter: a pymunk space — a chain of beads on pin joints hanging from an anchor the input pulls sideways,
//    a floor; outputs: the strike strength when a bead newly touches the floor, the chain's kinetic energy, its height
const LOCK = [{ name: 'numpy', version: '>=1.26', platform: 'any', sha256: null, license: 'BSD-3-Clause' },
  { name: 'pymunk', version: '==7.4.0', platform: 'any', sha256: null, license: 'MIT' }]
const code = `"""A necklace: pymunk (Chipmunk2D, MIT) beads on pin joints from an anchor the input pulls; the physics is the
library's own. Adapter for RENAT Table (Module Protocol)."""
import sys
if "/deps" not in sys.path:
    sys.path.insert(0, "/deps")
import numpy as np
import pymunk


class Chain:
    def build(self):
        p = self.p
        self.space = pymunk.Space()
        self.space.gravity = (0.0, -float(p["gravity"]))
        self.space.damping = 1.0 - float(p["air"])
        floor = pymunk.Segment(self.space.static_body, (-20, 0), (20, 0), 0.02)
        floor.elasticity, floor.friction = float(p["bounce"]), 0.6
        self.space.add(floor)
        self.anchor = pymunk.Body(body_type=pymunk.Body.KINEMATIC)
        self.anchor.position = (0.0, float(p["height"]))
        self.space.add(self.anchor)
        n, gap, m = int(p["beads"]), float(p["gap"]), float(p["mass"])
        self.beads, prev = [], self.anchor
        for i in range(n):
            b = pymunk.Body(m, pymunk.moment_for_circle(m, 0, 0.04))
            b.position = (0.0 + 0.02 * i, float(p["height"]) - gap * (i + 1))
            c = pymunk.Circle(b, 0.04)
            c.elasticity, c.friction = float(p["bounce"]), 0.6
            j = pymunk.PinJoint(prev, b)
            self.space.add(b, c, j)
            self.beads.append(b)
            prev = b
        self.touch = [False] * n

    def init(self, params, seed):
        self.p = dict(params)
        self.build()
        return {"ready": True}

    def step(self, inputs, n, rate_hz):
        pull = np.asarray(inputs.get("pull", np.zeros(n)), dtype=float)
        hit, energy, height = np.zeros(n), np.zeros(n), np.zeros(n)
        dt = 1.0 / rate_hz
        for k in range(n):
            x = float(pull[k]) * float(self.p["reach"])
            self.anchor.velocity = ((x - self.anchor.position.x) / dt, 0.0)
            for s in range(4):
                self.space.step(dt / 4)
            for i, b in enumerate(self.beads):
                acc = [0.0]
                b.each_arbiter(lambda a: acc.__setitem__(0, acc[0] + abs(a.total_impulse)))
                now = acc[0] > 1e-6
                if now and not self.touch[i]:
                    hit[k] += acc[0]
                self.touch[i] = now
            energy[k] = sum(0.5 * b.mass * (b.velocity.x ** 2 + b.velocity.y ** 2) for b in self.beads)
            height[k] = float(np.mean([b.position.y for b in self.beads]))
        return {"hit": hit, "energy": energy, "height": height}

    def reset(self):
        self.build()
        return {"reset": True}
`
const port = (id: string, direction: 'in' | 'out', extra = {}) => ({ id, direction, type: 'signal', unit: '1', time_domain: 'control', timestamp: 'sample-index', latency_s: 0, buffering: 'block', ...extra })
const num = (id: string, d: number, lo: number, hi: number, unit?: string) => ({ id, type: 'number', default: d, range: [lo, hi], update: 'rebuild', modulatable: false, ...(unit ? { unit } : {}) })
const manifest = {
  lce: '01-draft.2',
  module: { id: 'ext.pymunk.chain', version: '0.1.0', hash: '0'.repeat(64), title: 'Necklace (pymunk)' },
  source: { files: [{ path: 'module.py', sha256: '0'.repeat(64) }, { path: 'surface.json', sha256: '0'.repeat(64) }], entrypoint: 'module:Chain', runtime: 'python3', abi: 'renat-module-py/0' },
  capabilities: ['physics.chain', 'signal.trigger'], project_revision: null,
  dependencies: { lock: LOCK },
  rights: { license: 'MIT', author: 'adapter: development session; physics: pymunk / Chipmunk2D authors (MIT)', provenance: 'PyPI pymunk 7.4.0; scripts/trials/lce-chain.ts', trust: 'third-party' },
  permissions: { network: false, filesystem: 'none', subprocess: false, devices: [] },
  resources: { cpu_s: 30, mem_mb: 512, wall_s: 30 }, side_effects: [],
  ports: [port('pull', 'in', { optional: true }), port('hit', 'out'), port('energy', 'out'), port('height', 'out')],
  parameters: [{ id: 'beads', type: 'integer', default: 12, range: [2, 40], update: 'rebuild', modulatable: false }, num('gap', 0.09, 0.02, 0.5, 'm'), num('mass', 0.05, 0.005, 2, 'kg'),
    num('height', 1.1, 0.2, 3, 'm'), num('reach', 0.6, 0, 2, 'm'), num('gravity', 9.8, 0, 30, 'm/s2'), num('bounce', 0.5, 0, 0.95), num('air', 0.02, 0, 0.5)],
  lifecycle: { supports: ['init', 'step', 'reset'], modes: ['batch'], deterministic: true, seed: 'unused', state_migration: 'reset' },
  tests: [{ id: 'fixture.json', kind: 'conformance' }], evidence: [],
}
const surface = { catalog: 'renat.panels/0.1', panels: [
  { kind: 'xy', title: '중력과 튕김', x: { param: 'bounce' }, y: { param: 'gravity' } },
  { kind: 'macro', title: '가는 실 → 무거운 쇠사슬', bind: [{ param: 'mass', from: 0.01, to: 0.6 }, { param: 'gap', from: 0.06, to: 0.12 }, { param: 'air', from: 0.08, to: 0.005 }, { param: 'bounce', from: 0.7, to: 0.2 }] },
] }

const deps = await resolveDeps(manifest as any)
if (!deps.ok) throw new Error(JSON.stringify(deps))
mark('dependencies_ready')
// the original's own answer: the same space stepped by the library directly, height of the chain after 2 s
const N = 200
const pullIn = Array.from({ length: N }, (_, i) => 0.6 * Math.sin(2 * Math.PI * 0.35 * i / RATE))
const orig = JSON.parse(execFileSync('python3', ['-I', '-c', `import sys, json; sys.path.insert(0, ${JSON.stringify(deps.dir)}); sys.path.insert(0, '.')
exec(${JSON.stringify(code.replace('if "/deps" not in sys.path:\n    sys.path.insert(0, "/deps")\n', ''))})
c = Chain(); c.init({"beads": 12, "gap": 0.09, "mass": 0.05, "height": 1.1, "reach": 0.6, "gravity": 9.8, "bounce": 0.5, "air": 0.02}, 0)
o = c.step({"pull": ${JSON.stringify(pullIn)}}, ${N}, ${RATE})
print(json.dumps({k: [float(v) for v in o[k]] for k in o}))`], { encoding: 'utf8' }))
const fixture = {
  id: 'ext.pymunk.chain', description: 'The module in the sandbox gives the same chain as the library run directly (height, energy, strikes).',
  cases: [{ id: 'swing', params: {}, inputs: { pull: pullIn }, n: N, rate_hz: RATE, expect: { height: [{ check: 'approx', value: orig.height, atol: 1e-9 }], energy: [{ check: 'approx', value: orig.energy, atol: 1e-9 }], hit: [{ check: 'approx', value: orig.hit, atol: 1e-9 }] } }],
}
const tmpDir = join(dir, '..', `${dir.split('/').pop()}-bundle`)
rmSync(tmpDir, { recursive: true, force: true }); mkdirSync(tmpDir, { recursive: true })
writeFileSync(join(tmpDir, 'module.py'), code); writeFileSync(join(tmpDir, 'module.json'), JSON.stringify(manifest, null, 1)); writeFileSync(join(tmpDir, 'fixture.json'), JSON.stringify(fixture)); writeFileSync(join(tmpDir, 'surface.json'), JSON.stringify(surface, null, 1))
execFileSync('python3', ['-c', `import sys; sys.path.insert(0, ${JSON.stringify(join(ROOT, 'contracts/lce-01/tools'))}); import lce_conformance as c; c.seal(${JSON.stringify(tmpDir)})`])
const files = Object.fromEntries(['module.json', 'module.py', 'fixture.json', 'surface.json'].map(n => [n, readFileSync(join(tmpDir, n), 'utf8')]))
rmSync(tmpDir, { recursive: true, force: true })

const p = await s.propose({ intent: 'a necklace hanging from a point I pull; beads ring when they hit the floor; the shaking pushes my pebbles', origin: 'ai:dev-session', files,
  suggest: { node: { id: 'chain', label: 'Necklace', params: {} }, connect: [{ from: { node: 'pull', port: 'out' }, to: { node: '$new', port: 'pull' } }] } })
mark('validated')
if (p.status !== 'validated') { console.log(JSON.stringify({ T, status: p.status, error: p.error }, null, 1)); process.exit(1) }
const trial = await s.trialProposal(p.id, { connect: true }) as any
mark('first_preview')
let h = s.store.current.head
const ap = s.apply(p.id, 'human', { revision: h.revision, hash: h.hash })
if (!ap.ok) throw new Error(JSON.stringify(ap))
h = s.store.current.head
const wire = s.commit({ commandId: 'wire', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'strikes ring, shaking pushes the pebbles',
  ops: [{ op: 'connect', edge: { id: 'c1', from: { node: 'chain', port: 'hit' }, to: { node: 'bell', port: 'k1' } } }, { op: 'connect', edge: { id: 'c2', from: { node: 'chain', port: 'energy' }, to: { node: 'show', port: 's1' } } }] as any })
if (!wire.ok) throw new Error(JSON.stringify(wire))
const measure = async () => {
  const r = await s.render()
  const failed = Object.entries(r.nodes).filter(([, x]) => x.status !== 'ok' && x.status !== 'cached').map(([id, x]) => `${id}: ${x.error}`)
  const hit = r.nodes['chain']?.outputs['hit'] as Float64Array, en = r.nodes['chain']?.outputs['energy'] as Float64Array
  const spk = r.nodes['spk']?.outputs['out_left'] as Float64Array, pebHits = r.nodes['show']?.outputs['hits'] as Float64Array | undefined
  let strikes = 0; for (const v of hit) if (v > 0) strikes++
  let peak = 0, rms = 0; for (const v of spk) { peak = Math.max(peak, Math.abs(v)); rms += v * v }
  return { failed, bead_strikes: strikes, max_energy_J: +Math.max(...en).toFixed(4), sound_peak: +peak.toFixed(4), sound_rms: +Math.sqrt(rms / spk.length).toFixed(5),
    pebble_strikes: pebHits ? Array.from(pebHits).reduce((a, b) => a + b, 0) : null }
}
const m1 = await measure()
mark('usable_in_work')
// the control: the same work with the chain's shaking not reaching the pebbles (only the landing remains)
h = s.store.current.head
s.commit({ commandId: 'nopush', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'unplug the push', ops: [{ op: 'disconnect', id: 'c2' }] as any })
const control = await measure()
h = s.store.current.head
s.commit({ commandId: 'push', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'plug the push back', ops: [{ op: 'connect', edge: { id: 'c2', from: { node: 'chain', port: 'energy' }, to: { node: 'show', port: 's1' } } }] as any })
// a person turns the meaning handle to "heavy iron chain" (mass, spacing, air, bounce together, one step)
h = s.store.current.head
s.commit({ commandId: 'heavy', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: '무거운 쇠사슬', ops: [
  { op: 'setParam', node: 'chain', param: 'mass', value: 0.6 }, { op: 'setParam', node: 'chain', param: 'gap', value: 0.12 }, { op: 'setParam', node: 'chain', param: 'air', value: 0.005 }, { op: 'setParam', node: 'chain', param: 'bounce', value: 0.2 }] })
const m2 = await measure()
const headBefore = s.store.current.head.hash
s.close()
const s2 = Session.open(dir)
const r3 = await s2.render()
const again = r3.nodes['chain']?.outputs['energy'] as Float64Array
const reopened = { same_head: s2.store.current.head.hash === headBefore, same_max_energy: +Math.max(...again).toFixed(4) === m2.max_energy_J, panels: (s2.view().surfaces['chain']?.panels ?? []).map(x => x.title) }
s2.close()
mark('reopened')
console.log(JSON.stringify({
  intelligence: 'development session (search, choice, adapter, panels); Table: resolve, isolate, validate, preview, apply, run, edit, save, reopen',
  times_s: T, dependencies: { packages: deps.packages, megabytes: +(deps.bytes / 1e6).toFixed(1), cached: deps.cached },
  validated: { isolation: p.evidence.isolation, validate_ms: p.evidence.validate_ms }, preview: trial ? { ok: trial.ok, error: trial.error ?? null } : null,
  light_chain: m1, light_chain_push_unplugged: control, heavy_chain: m2, reopened,
}, null, 1))
