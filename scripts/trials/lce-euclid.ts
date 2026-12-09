/**
 * Creative trial 5 (a test case, not a product feature): a creative need met through LCE instead of a
 * native primitive. A Euclidean rhythm (k hits spread over n steps, rotated) is not in the primitives.
 * The script plays the part RENAT AI would: it writes a python module bundle with its own fixture and
 * proposes it (origin ai:…). Table validates it (shared tool, isolated fixture run); a person applies it;
 * it then drives a rim voice in the tempo piece from trial 4. Measures what that path costs and where it
 * limits creative use (python nodes run in batch; realtime plays their pre-rendered output).
 *   node scripts/trials/lce-euclid.ts <dir>
 */
import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Session } from '../../src/host/session.ts'
import { buildRtPlan } from '../../src/core/rtplan.ts'
import { RtGraph } from '../../src/core/rtgraph.ts'
import type { Op } from '../../src/core/types.ts'

const dir = process.argv[2] ?? 'trial-euclid'
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
// 1. trial 4's piece
rmSync(dir, { recursive: true, force: true })
execFileSync('node', [join(ROOT, 'scripts/trials/tempo-piece.ts'), dir], { stdio: 'ignore' })
const s = Session.open(dir)

// 2. the bundle an agent would send: source, manifest (sealed by Table's shared tool), its own fixture
const code = `"""Euclidean rhythm: k hits spread as evenly as possible over n steps, rotated; one step per rising clock edge."""
import numpy as np


class Euclid:
    def init(self, params, seed):
        self.p = dict(params)
        self.idx, self.prev = -1, 0.0
        return {"ready": True}

    def hit(self, i):
        k, n, r = int(self.p["pulses"]), max(1, int(self.p["steps"])), int(self.p["rotate"])
        j = (i + r) % n
        return (j * k) % n < k

    def step(self, inputs, n, rate_hz):
        clk = inputs.get("clock", np.zeros(n))
        gate, step = np.zeros(n), np.zeros(n)
        for i in range(n):
            c = clk[i]
            if c > 0.5 and self.prev <= 0.5:
                self.idx += 1
            self.prev = c
            if self.idx >= 0:
                step[i] = self.idx % max(1, int(self.p["steps"]))
                gate[i] = 1.0 if (c > 0.5 and self.hit(self.idx)) else 0.0
        return {"gate": gate, "step": step}

    def reset(self):
        self.idx, self.prev = -1, 0.0
        return {"reset": True}

    def snapshot(self):
        return {"idx": self.idx, "prev": self.prev}

    def restore(self, state):
        self.idx, self.prev = int(state["idx"]), float(state["prev"])
        return {"restored": True}
`
const sig = (id: string, direction: 'in' | 'out', extra = {}) => ({ id, direction, type: 'signal', unit: '1', time_domain: 'control', timestamp: 'sample-index', latency_s: 0, buffering: 'block', ...extra })
const clock16 = Array.from({ length: 16 }, (_, i) => (i % 2 === 0 ? 1 : 0))
const manifest = {
  lce: '01-draft.2',
  module: { id: 'ai.euclid', version: '0.1.0', hash: '0'.repeat(64), title: 'Euclidean rhythm' },
  source: { files: [{ path: 'module.py', sha256: '0'.repeat(64) }], entrypoint: 'module:Euclid', runtime: 'python3', abi: 'renat-module-py/0' },
  capabilities: ['signal.rhythm', 'signal.trigger'], project_revision: null,
  dependencies: { lock: [{ name: 'numpy', version: '>=1.26', platform: 'any', sha256: null, license: 'BSD-3-Clause' }] },
  rights: { license: 'LicenseRef-owner-pending', author: 'ai:trial-euclid', provenance: 'creative trial 5 (scripts/trials/lce-euclid.ts)', trust: 'ai-generated' },
  permissions: { network: false, filesystem: 'none', subprocess: false, devices: [] },
  resources: { cpu_s: 5, mem_mb: 512, wall_s: 3 }, side_effects: [],
  ports: [sig('clock', 'in', { optional: true }), sig('gate', 'out'), sig('step', 'out')],
  parameters: [
    { id: 'pulses', type: 'integer', default: 3, range: [0, 64], update: 'live', modulatable: false },
    { id: 'steps', type: 'integer', default: 8, range: [1, 64], update: 'live', modulatable: false },
    { id: 'rotate', type: 'integer', default: 0, range: [0, 63], update: 'live', modulatable: false },
  ],
  lifecycle: { supports: ['init', 'step', 'reset', 'snapshot', 'restore'], modes: ['batch'], deterministic: true, seed: 'unused', state_migration: 'reset' },
  tests: [{ id: 'fixture.json', kind: 'conformance' }], evidence: [],
}
const fixture = {
  id: 'ai.euclid', description: 'E(3,8) on eight clock pulses is the tresillo; resume equals uninterrupted.',
  cases: [
    { id: 'tresillo', params: {}, inputs: { clock: clock16 }, n: 16, rate_hz: 100, expect: { gate: [{ check: 'approx', value: [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0], atol: 0 }] } },
    { id: 'resume', ops: [{ op: 'init', params: { pulses: 5, steps: 8, rotate: 1 }, seed: 0 }, { op: 'step', inputs: { clock: clock16 }, n: 16, rate_hz: 100 },
      { op: 'reset' }, { op: 'step', inputs: { clock: clock16.slice(0, 10) }, n: 10, rate_hz: 100 }, { op: 'snapshot' }, { op: 'reset' }, { op: 'restore', from_op: 4 },
      { op: 'step', inputs: { clock: clock16.slice(10) }, n: 6, rate_hz: 100 }],
      expect: { '@resume_equals_uninterrupted': { a: 0, b: [1, 2], port: 'gate', atol: 0 } } },
  ],
}
// seal the manifest with the shared tool, as an agent's toolchain does
const tmpDir = join(dir, '..', `${dir.split('/').pop()}-bundle`)
rmSync(tmpDir, { recursive: true, force: true })
execFileSync('mkdir', ['-p', tmpDir])
const { writeFileSync, readFileSync } = await import('node:fs')
writeFileSync(join(tmpDir, 'module.py'), code); writeFileSync(join(tmpDir, 'module.json'), JSON.stringify(manifest, null, 1)); writeFileSync(join(tmpDir, 'fixture.json'), JSON.stringify(fixture, null, 1))
execFileSync('python3', ['-c', `import sys; sys.path.insert(0, ${JSON.stringify(join(ROOT, 'contracts/lce-01/tools'))}); import lce_conformance as c; c.seal(${JSON.stringify(tmpDir)})`])
const files = Object.fromEntries(['module.json', 'module.py', 'fixture.json'].map(n => [n, readFileSync(join(tmpDir, n), 'utf8')]))
rmSync(tmpDir, { recursive: true, force: true })

// 3. propose → validate (isolated) → a person applies, wired to the triplet grid
const t0 = performance.now()
const p = await s.propose({ intent: 'a Euclidean rhythm for a rim voice on the triplet grid', origin: 'ai:trial-euclid', files,
  suggest: { node: { id: 'euc', label: 'Euclid', params: { pulses: 5, steps: 12, rotate: 0 } }, connect: [{ from: { node: 'grid', port: 'out' }, to: { node: '$new', port: 'clock' } }] } })
const proposeMs = performance.now() - t0
if (p.status !== 'validated') throw new Error(`proposal not validated: ${p.error}`)
const h0 = s.store.current.head
const applied = s.apply(p.id, 'human', { revision: h0.revision, hash: h0.hash })
if (!applied.ok) throw new Error(JSON.stringify(applied))
// the rim voice: euclid gate → short envelope → band-passed noise → into the mixer's 4th input
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 5, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
const edge = (id: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
const h1 = s.store.current.head
const r1 = s.commit({ commandId: 'rim', expectedRevision: h1.revision, expectedHash: h1.hash, origin: 'human', label: 'rim voice', ops: [
  node('rEnv', 'envelope', { attack_s: 0.001, decay_s: 0.05, sustain: 0, release_s: 0.02 }), edge('r1', 'euc', 'gate', 'rEnv', 'gate'),
  node('rNoise', 'noise', { kind: 'white', amp: 0.5 }, 'audio'), node('rBp', 'filter', { type: 'bandpass', freq: 1800, q: 6 }, 'audio'), edge('r2', 'rNoise', 'out', 'rBp', 'in'),
  node('rAmpA', 'to_audio'), edge('r3', 'rEnv', 'out', 'rAmpA', 'in'), node('rVca', 'math', { op: 'mul' }, 'audio'), edge('r4', 'rBp', 'out', 'rVca', 'a'), edge('r5', 'rAmpA', 'out', 'rVca', 'b'),
  edge('r6', 'rVca', 'out', 'mix', 'in4'),
] })
if (!r1.ok) throw new Error(JSON.stringify(r1))
const t1 = performance.now()
const r = await s.render()
const renderMs = performance.now() - t1
const failed = Object.entries(r.nodes).filter(([, n]) => n.status !== 'ok' && n.status !== 'cached').map(([id, n]) => `${id}: ${n.status} ${n.error ?? ''}`)
const gate = r.nodes['euc']!.outputs['gate'] as Float64Array, grid = r.nodes['grid']!.outputs['out'] as Float64Array
const rises = (x: Float64Array) => { const t: number[] = []; for (let i = 0; i < x.length; i++) if (x[i]! > 0.5 && (i === 0 || x[i - 1]! <= 0.5)) t.push(i); return t }
const ticks = rises(grid), hits = new Set(rises(gate))
const pattern = ticks.slice(0, 24).map(t => (hits.has(t) ? 'x' : '.')).join('')
// realtime: the python node's output is pre-rendered into the plan (it does not run in the audio thread)
const plan = buildRtPlan(s.store.current.content, s.store.registry, r, true)
const inPlan = new Set(plan.nodes.map(n => n.id))
const ext = Object.values(s.store.current.content.nodes).filter(n => s.store.registry.get(n.module)?.kind === 'stored' && !inPlan.has(n.id)).map(n => n.id)
const g = new RtGraph(plan, 128), blk = [new Float32Array(128), new Float32Array(128)]
const t2 = performance.now()
for (let i = 0; i < 48000 * 6; i += 128) g.process(blk, 128)
const rtPct = ((performance.now() - t2) / 6000) * 100
// a person changes the pattern during playback: E(5,12) → E(7,12). For a python node that is a new batch render, then a new plan
const h2 = s.store.current.head
const t3 = performance.now()
s.commit({ commandId: 'pat', expectedRevision: h2.revision, expectedHash: h2.hash, origin: 'human', label: 'E(7,12)', ops: [{ op: 'setParam', node: 'euc', param: 'pulses', value: 7 }] })
// what the host's /api/realtime-plan does: render only what the audio thread cannot run (the python node and its upstream)
const rp = await s.renderForRealtime()
const plan2 = buildRtPlan(s.store.current.content, s.store.registry, rp, true)
const g2 = new RtGraph(plan2, 128); const carried = g2.adopt(g)
const editMs = performance.now() - t3
const t4 = performance.now()
const r2 = await s.render() // the full render (for the views), which the sound no longer waits for
const fullMs = performance.now() - t4
const hits2 = new Set(rises(r2.nodes['euc']!.outputs['gate'] as Float64Array))
console.log(JSON.stringify({
  proposal: { status: p.status, validate_and_isolated_fixture_ms: Math.round(proposeMs), evidence: { shared_tool: p.evidence.shared_tool, conformance: p.evidence.conformance?.passed, isolation: p.evidence.isolation } },
  applied_revision: s.store.current.head.revision, nodes: Object.keys(s.store.current.content.nodes).length,
  batch_render_ms: Math.round(renderMs), failed, pattern_E5_12_first_24_ticks: pattern,
  realtime: { plan_nodes: plan.nodes.length, python_nodes_fed_as_pre_rendered_input: ext, load_pct_48k: +rtPct.toFixed(1) },
  edit_pattern_during_playback: { new_pattern: ticks.slice(0, 24).map(t => (hits2.has(t) ? 'x' : '.')).join(''), commit_to_new_plan_ms: Math.round(editMs), batch_nodes_rendered_for_it: Object.keys(rp.nodes).length, full_render_after_ms: Math.round(fullMs), carried },
}, null, 1))
s.close()
