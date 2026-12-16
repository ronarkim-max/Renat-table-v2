/**
 * LCE end to end with open source Table has never seen (V2-IMPL-94, geometry → light). The need: "carve this tube out
 * of the slab, exactly, as a clean solid, then light it as glass". Table's field language can min/max distance
 * fields, but cannot do exact polyhedral booleans between meshes that other nodes made (a swept tube, a sheet).
 * The development session did the intelligence (search: PyPI manifold3d 4.0.0, Apache-2.0, robust mesh booleans; the
 * adapter; the panel). Also tried first: cellpylib (cellular automata) — refused, it has no wheel (only source, whose
 * build would run its code here).
 *   node scripts/trials/lce-carve.ts <dir>
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { resolveDeps } from '../../src/host/deps.ts'
import { Session } from '../../src/host/session.ts'

const dir = process.argv[2] ?? 'trial-lce-carve'
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const T: Record<string, number> = {}
const t0 = performance.now(), mark = (k: string) => { T[k] = +((performance.now() - t0) / 1000).toFixed(2) }
rmSync(dir, { recursive: true, force: true })
const s = Session.create(dir, 'lce-carve', 'Carved glass')
{ const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, `title "Carved glass"
clock rate=60 duration=4 audio=48000
slab = field_mesh(field="max(max(abs(p.x) - 0.35, abs(p.y) - 0.35), abs(p.z) - 0.12)", size=0.5, res=40)
tube = field_mesh(field="length(vec3(length(vec3(p.x, p.y, 0.0)) - 0.22, p.z, 0.0)) - 0.07", size=0.5, res=48)
view = mesh_view(render="studio", environment=stage, transmission=1, ior=1.5, thickness=0.3, roughness=0.05, tilt=30)
slab -> view.mesh`))
  if (!low.ok) throw new Error(JSON.stringify(low.errors))
  const h = s.store.current.head
  if (!s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'slab and tube', ops: low.ops }).ok) throw new Error('piece')
}
mark('work_ready')
const LOCK = [{ name: 'numpy', version: '>=1.26', platform: 'any', sha256: null, license: 'BSD-3-Clause' }, { name: 'manifold3d', version: '==4.0.0', platform: 'any', sha256: null, license: 'Apache-2.0' }]
const code = `"""Exact solid booleans between two meshes: manifold3d (Apache-2.0). Adapter for RENAT Table (Module Protocol);
the geometry is the library's own."""
import sys
if "/deps" not in sys.path:
    sys.path.insert(0, "/deps")
import numpy as np
import manifold3d as m3


def solid(mesh, dx=0.0, dy=0.0, scale=1.0):
    v = np.asarray(mesh["vertices"], dtype=np.float32) * float(scale) + np.array([dx, dy, 0.0], dtype=np.float32)
    f = np.asarray(mesh["faces"], dtype=np.uint32)
    mm = m3.Mesh(vert_properties=v, tri_verts=f)
    mm.merge()
    return m3.Manifold(mm)


class Carve:
    def init(self, params, seed):
        self.p = dict(params)
        return {"ready": True}

    def step(self, inputs, n, rate_hz):
        p = self.p
        a = solid(inputs["a"])
        b = solid(inputs["b"], float(p["shift_x"]), float(p["shift_y"]), float(p["scale"]))
        op = int(p["op"])
        r = a - b if op == 0 else (a + b if op == 1 else a ^ b)
        out = r.to_mesh()
        v, f = np.asarray(out.vert_properties)[:, :3], np.asarray(out.tri_verts)
        return {"mesh": {"vertices": v.astype(float).tolist(), "faces": f.astype(int).tolist()}, "volume": np.full(n, float(r.volume()))}
`
const gm = (id: string, direction: 'in' | 'out', optional = false) => ({ id, direction, type: 'geometry.mesh', unit: 'm', coordinate: 'right-handed z-up', time_domain: 'static', timestamp: 'none', latency_s: 0, buffering: 'whole', ...(optional ? { optional } : {}) })
const num = (id: string, d: number, lo: number, hi: number, unit?: string) => ({ id, type: 'number', default: d, range: [lo, hi], update: 'rebuild', modulatable: false, ...(unit ? { unit } : {}) })
const manifest = {
  lce: '01-draft.2',
  module: { id: 'ext.manifold3d.carve', version: '0.1.0', hash: '0'.repeat(64), title: 'Carve (manifold3d)' },
  source: { files: [{ path: 'module.py', sha256: '0'.repeat(64) }, { path: 'surface.json', sha256: '0'.repeat(64) }], entrypoint: 'module:Carve', runtime: 'python3', abi: 'renat-module-py/0' },
  capabilities: ['geometry.mesh', 'geometry.boolean'], project_revision: null, dependencies: { lock: LOCK },
  rights: { license: 'Apache-2.0', author: 'adapter: development session; geometry: manifold3d authors (Apache-2.0)', provenance: 'PyPI manifold3d 4.0.0; scripts/trials/lce-carve.ts', trust: 'third-party' },
  permissions: { network: false, filesystem: 'none', subprocess: false, devices: [] },
  resources: { cpu_s: 30, mem_mb: 1024, wall_s: 30 }, side_effects: [],
  ports: [gm('a', 'in'), gm('b', 'in'), gm('mesh', 'out'), { id: 'volume', direction: 'out', type: 'signal', unit: 'm3', time_domain: 'control', timestamp: 'sample-index', latency_s: 0, buffering: 'block' }],
  parameters: [{ id: 'op', type: 'integer', default: 0, range: [0, 2], update: 'rebuild', modulatable: false }, num('shift_x', 0, -0.5, 0.5, 'm'), num('shift_y', 0, -0.5, 0.5, 'm'), num('scale', 1, 0.2, 3)],
  lifecycle: { supports: ['init', 'step'], modes: ['batch'], deterministic: true, seed: 'unused', state_migration: 'reset' },
  tests: [{ id: 'fixture.json', kind: 'conformance' }], evidence: [],
}
const surface = { catalog: 'renat.panels/0.1', panels: [{ kind: 'xy', title: '어디를 파낼지', x: { param: 'shift_x' }, y: { param: 'shift_y' } },
  { kind: 'macro', title: '살짝 홈 → 깊게 관통', bind: [{ param: 'scale', from: 0.6, to: 1.4 }] }] }
const deps = await resolveDeps(manifest as any)
if (!deps.ok) throw new Error(JSON.stringify(deps))
mark('dependencies_ready')
// the original's own answer on two meshes it made itself (a cube minus a sphere): the volume
const orig = JSON.parse(execFileSync('python3', ['-I', '-c', `import sys, json; sys.path.insert(0, ${JSON.stringify(deps.dir)})
import numpy as np, manifold3d as m3
def mesh(m):
    o = m.to_mesh(); return {"vertices": np.asarray(o.vert_properties)[:, :3].astype(float).tolist(), "faces": np.asarray(o.tri_verts).astype(int).tolist()}
a, b = m3.Manifold.cube([1, 1, 1], True), m3.Manifold.sphere(0.6, 48)
print(json.dumps({"a": mesh(a), "b": mesh(b), "volume": float((a - b).volume())}))`], { encoding: 'utf8' }))
const fixture = { id: 'ext.manifold3d.carve', description: 'A cube minus a sphere through the module has the library\'s own volume.',
  cases: [{ id: 'cube-minus-sphere', params: {}, inputs: { a: orig.a, b: orig.b }, n: 4, rate_hz: 60, expect: { volume: [{ check: 'approx', value: [orig.volume, orig.volume, orig.volume, orig.volume], atol: 1e-6 }] } }] }
const tmpDir = join(dir, '..', `${dir.split('/').pop()}-bundle`)
rmSync(tmpDir, { recursive: true, force: true }); mkdirSync(tmpDir, { recursive: true })
writeFileSync(join(tmpDir, 'module.py'), code); writeFileSync(join(tmpDir, 'module.json'), JSON.stringify(manifest, null, 1)); writeFileSync(join(tmpDir, 'fixture.json'), JSON.stringify(fixture)); writeFileSync(join(tmpDir, 'surface.json'), JSON.stringify(surface, null, 1))
execFileSync('python3', ['-c', `import sys; sys.path.insert(0, ${JSON.stringify(join(ROOT, 'contracts/lce-01/tools'))}); import lce_conformance as c; c.seal(${JSON.stringify(tmpDir)})`])
const files = Object.fromEntries(['module.json', 'module.py', 'fixture.json', 'surface.json'].map(n => [n, readFileSync(join(tmpDir, n), 'utf8')]))
rmSync(tmpDir, { recursive: true, force: true })
const p = await s.propose({ intent: 'carve the tube out of the slab exactly, as a clean solid, then light it as glass', origin: 'ai:dev-session', files,
  suggest: { node: { id: 'carve', label: 'Carve', params: {} }, connect: [{ from: { node: 'slab', port: 'mesh' }, to: { node: '$new', port: 'a' } }, { from: { node: 'tube', port: 'mesh' }, to: { node: '$new', port: 'b' } }] } })
mark('validated')
if (p.status !== 'validated') { console.log(JSON.stringify({ T, status: p.status, error: p.error }, null, 1)); process.exit(1) }
const trial = await s.trialProposal(p.id, { connect: true }) as any
mark('first_preview')
let h = s.store.current.head
const ap = s.apply(p.id, 'human', { revision: h.revision, hash: h.hash })
if (!ap.ok) throw new Error(JSON.stringify(ap))
h = s.store.current.head
const old = Object.values(s.store.current.content.edges).filter((e: any) => e.to.node === 'view').map((e: any) => e.id)
const rw = s.commit({ commandId: 'show', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'show the carved glass',
  ops: [...old.map(id => ({ op: 'disconnect', id })), { op: 'connect', edge: { id: 'cv', from: { node: 'carve', port: 'mesh' }, to: { node: 'view', port: 'mesh' } } }] as any })
if (!rw.ok) throw new Error(JSON.stringify(rw))
const measure = async () => {
  const r = await s.render()
  const failed = Object.entries(r.nodes).filter(([, x]) => x.status !== 'ok' && x.status !== 'cached').map(([id, x]) => `${id}: ${x.error}`)
  const m = r.nodes['carve']?.outputs['mesh'] as any, vol = r.nodes['carve']?.outputs['volume'] as Float64Array
  return { failed, vertices: m?.vertices?.length ?? 0, faces: m?.faces?.length ?? 0, volume_m3: vol ? +vol[0]!.toFixed(6) : null }
}
const m1 = await measure()
mark('usable_in_work')
// the person drags the cut aside and makes it bigger (the panel's two handles), then switches to union
h = s.store.current.head
s.commit({ commandId: 'move', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: '파낼 곳을 옮김', ops: [{ op: 'setParam', node: 'carve', param: 'shift_x', value: 0.15 }, { op: 'setParam', node: 'carve', param: 'scale', value: 1.3 }] })
const m2 = await measure()
const headBefore = s.store.current.head.hash
s.close()
const s2 = Session.open(dir)
const r3 = await s2.render()
const v3 = r3.nodes['carve']?.outputs['volume'] as Float64Array
const reopened = { same_head: s2.store.current.head.hash === headBefore, same_volume: v3 ? +v3[0]!.toFixed(6) === m2.volume_m3 : false, panels: (s2.view().surfaces['carve']?.panels ?? []).map(x => x.title) }
s2.close()
mark('reopened')
// slab alone (what the field gives): its volume, to see what was carved
console.log(JSON.stringify({ intelligence: 'development session (search, choice, adapter, panels); Table: resolve, isolate, validate, preview, apply, run, edit, save, reopen',
  times_s: T, dependencies: { packages: deps.packages, megabytes: +(deps.bytes / 1e6).toFixed(1) }, original_volume_cube_minus_sphere: +orig.volume.toFixed(6),
  validated: { isolation: p.evidence.isolation, validate_ms: p.evidence.validate_ms }, preview: trial ? { ok: trial.ok, error: trial.error ?? null } : null,
  carved: m1, moved_and_bigger: m2, reopened }, null, 1))
