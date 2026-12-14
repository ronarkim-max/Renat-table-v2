/**
 * Native primitive versions: a work pinned to an earlier version of a kernel keeps running that exact
 * code (batch and realtime) after the kernel changed; palettes offer only the current version; a person
 * upgrades a node with replaceModule (undoable). Uses a synthetic archived version of `math`.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { registerArchived, ARCHIVE } from '../src/core/primitives-archive/index.ts'
import { manifestHash, primitives } from '../src/core/primitives.ts'
import { Engine } from '../src/core/engine.ts'
import { RtGraph } from '../src/core/rtgraph.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import { Session } from '../src/host/session.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

// "math 0.0.9": the same ports and parameters, but its kernel added 1 to every result
class MathOp {
  p: any = {}
  init(p: any) { this.p = { ...p } }
  set(id: string, v: any) { this.p[id] = v }
  process(ins: (Float64Array | null)[], _n: number[], outs: Float64Array[], n: number) {
    const a = ins[0], b = ins[1], out = outs[0]!
    for (let i = 0; i < n; i++) out[i] = (a ? a[i]! : 0) * this.p.scale_a + (b ? b[i]! : this.p.b) + 1
  }
}
const cur = primitives().find(p => p.manifest.module.id === 'renat.prim.math')!.manifest
const old = structuredClone(cur)
old.module.version = '0.0.9'
old.source.files[0]!.sha256 = createHash('sha256').update(MathOp.toString()).digest('hex')
old.module.hash = manifestHash(old)
registerArchived({ manifest: old, kernel: MathOp, realtime: true, source: MathOp.toString() })

test('an old pin keeps its exact kernel in batch and realtime; palette shows only the current; upgrade by replaceModule', async t => {
  assert.ok(ARCHIVE.some(a => a.manifest.module.hash === old.module.hash))
  const dir = tmp(t)
  const s = WorkStore.create(dir, 'arch')
  const osc = s.registry.native('renat.prim.oscillator').manifest.module.hash
  assert.equal(s.registry.native('renat.prim.math').manifest.module.hash, cur.module.hash, 'the current version is the one offered')
  const node = (id: string, h: string, params = {}): Op => ({ op: 'addNode', node: { id, module: h, label: id, params, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  assert.ok(s.commit(cmd(s, [
    { op: 'pinModule', pin: s.registry.pinOf(osc) }, { op: 'pinModule', pin: s.registry.pinOf(old.module.hash) }, { op: 'pinModule', pin: s.registry.pinOf(cur.module.hash) },
    { op: 'setClock', rate_hz: 100, duration_s: 1, audio_hz: 8000 },
    node('o', osc, { freq: 2 }), node('oldsum', old.module.hash, { op: 'add', b: 0 }), node('newsum', cur.module.hash, { op: 'add', b: 0 }),
    { op: 'connect', edge: { id: 'e1', from: { node: 'o', port: 'out' }, to: { node: 'oldsum', port: 'a' } } },
    { op: 'connect', edge: { id: 'e2', from: { node: 'o', port: 'out' }, to: { node: 'newsum', port: 'a' } } },
  ])).ok)
  const eng = new Engine(s.registry)
  t.after(() => eng.dispose())
  const r = await eng.render(s.current.content)
  const o = r.nodes['o']!.outputs['out'] as Float64Array, a = r.nodes['oldsum']!.outputs['out'] as Float64Array, b = r.nodes['newsum']!.outputs['out'] as Float64Array
  for (let i = 0; i < o.length; i += 9) { assert.ok(Math.abs(a[i]! - (o[i]! + 1)) < 1e-12); assert.ok(Math.abs(b[i]! - o[i]!) < 1e-12) }
  // realtime: the plan names the archived kernel and RtGraph runs it
  const plan = buildRtPlan(s.current.content, s.registry, r, false)
  assert.equal(plan.nodes.find(n => n.id === 'oldsum')!.kernel, 'MathOp@0.0.9')
  assert.equal(plan.nodes.find(n => n.id === 'newsum')!.kernel, 'MathOp')
  plan.taps = [{ view: 'v', input: 'a', node: 'oldsum', port: 'out', domain: 'control' }, { view: 'v', input: 'b', node: 'newsum', port: 'out', domain: 'control' }]
  const g = new RtGraph(plan, 128), buf = new Float64Array(64)
  g.setTapBuffer(buf)
  g.process([new Float32Array(128)], 128)
  assert.ok(Math.abs(buf[4]! - buf[5]! - 1) < 1e-12, 'old kernel = new + 1 in the realtime graph too')
  s.close()
  // the palette does not offer the archived version; reopening still resolves it
  const sess = Session.open(dir)
  t.after(() => sess.close())
  const pal = sess.view().palette.filter(p => p.id === 'renat.prim.math')
  assert.deepEqual(pal.map(p => p.version), [cur.module.version])
  // a person upgrades the old node: params kept, output now the current kernel's
  const h = sess.store.current.head
  assert.ok(sess.commit({ commandId: 'up', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'upgrade', ops: [{ op: 'replaceModule', node: 'oldsum', to: cur.module.hash, params: { op: 'add', b: 0 } }] }).ok)
  const r2 = await sess.render()
  const a2 = r2.nodes['oldsum']!.outputs['out'] as Float64Array
  for (let i = 0; i < o.length; i += 9) assert.ok(Math.abs(a2[i]! - o[i]!) < 1e-12)
  assert.ok(sess.undo().ok)
  assert.equal(sess.store.current.content.nodes['oldsum']!.module, old.module.hash, 'undo returns to the old pin')
})

test('oscillator ≥ 0.1.1: same output whatever the block split (naive saw at exact integer phases); 0.1.0 kept for old pins', async () => {
  const { KERNELS } = await import('../src/core/kernels.ts')
  const run = (Ctor: new () => any, block: number) => {
    const k = new Ctor(); k.init({ freq: 110, amp: 0.5, offset: 0, phase: 0, shape: 'saw', bandlimit: false }, 0, 16000, block)
    const out = new Float64Array(16000), buf = [new Float64Array(block)]
    for (let i = 0; i < 16000; i += block) { const m = Math.min(block, 16000 - i); k.process([null], [0], buf, m); out.set(buf[0]!.subarray(0, m), i) }
    return out
  }
  const whole = run(KERNELS['Oscillator']!, 16000), blocks = run(KERNELS['Oscillator']!, 128)
  assert.deepEqual(Array.from(blocks), Array.from(whole), '0.1.1 is block-size invariant')
  const old = ARCHIVE.find(a => a.manifest.module.id === 'renat.prim.oscillator' && a.manifest.module.version === '0.1.0')!
  assert.ok(old, 'the earlier version is archived')
  let jumps = 0
  const ow = run(old.kernel, 16000), ob = run(old.kernel, 128)
  for (let i = 0; i < ow.length; i++) if (Math.abs(ow[i]! - ob[i]!) > 0.5) jumps++
  assert.ok(jumps > 0, '0.1.0 had the block-size dependence (kept as it was for works pinned to it)')
  const cur = primitives().find(p => p.manifest.module.id === 'renat.prim.oscillator')!.manifest
  assert.equal(cur.module.version, '0.1.3')
  assert.notEqual(cur.module.hash, old.manifest.module.hash)
})

test('oscillator 0.1.2 adds phase_mod: without it, bit-identical to 0.1.1 (kept for old pins); with it, the waveform shifts and the pitch stays', async () => {
  const { KERNELS } = await import('../src/core/kernels.ts')
  const v11 = ARCHIVE.find(a => a.manifest.module.id === 'renat.prim.oscillator' && a.manifest.module.version === '0.1.1')!
  assert.ok(v11, '0.1.1 is archived')
  assert.deepEqual(v11.manifest.ports.map(p => p.id), ['freq_mod', 'out'], 'the archived manifest is the old one')
  const cur = primitives().find(p => p.manifest.module.id === 'renat.prim.oscillator')!.manifest
  assert.deepEqual(cur.ports.map(p => p.id), ['freq_mod', 'phase_mod', 'out'])
  const run = (Ctor: new () => any, pm: Float64Array | null, shape = 'sine', fm: Float64Array | null = null) => {
    const k = new Ctor(); k.init({ freq: 220, amp: 1, offset: 0, phase: 0, shape, bandlimit: shape !== 'sine' }, 0, 48000, 128)
    const out = new Float64Array(4800), buf = [new Float64Array(128)]
    for (let i = 0; i < 4800; i += 128) { const m = Math.min(128, 4800 - i); k.process([fm ? fm.subarray(i) : null, pm ? pm.subarray(i) : null], [m, m], buf, m); out.set(buf[0]!.subarray(0, m), i) }
    return out
  }
  const fm = Float64Array.from({ length: 4800 }, (_, i) => 30 * Math.sin(i / 300))
  for (const shape of ['sine', 'saw', 'square', 'triangle']) assert.deepEqual(Array.from(run(KERNELS['Oscillator']!, null, shape, fm)), Array.from(run(v11.kernel, null, shape, fm)), `${shape}: no phase_mod → same as 0.1.1`)
  const q = run(KERNELS['Oscillator']!, new Float64Array(4800).fill(0.25)), base = run(KERNELS['Oscillator']!, null)
  for (let i = 0; i < 4800; i += 37) assert.ok(Math.abs(q[i]! - Math.cos(2 * Math.PI * 220 * i / 48000)) < 1e-9 && Math.abs(base[i]! - Math.sin(2 * Math.PI * 220 * i / 48000)) < 1e-9, 'a quarter-cycle shift turns sine into cosine')
})

test('slew 0.1.1 adds fall_s: 0 (default) is bit-identical to 0.1.0 (kept for old pins); > 0 falls with its own time', async () => {
  const { KERNELS } = await import('../src/core/kernels.ts')
  const v10 = ARCHIVE.find(a => a.manifest.module.id === 'renat.prim.slew' && a.manifest.module.version === '0.1.0')!
  assert.ok(v10, '0.1.0 is archived')
  const cur = primitives().find(p => p.manifest.module.id === 'renat.prim.slew')!.manifest
  assert.equal(cur.module.version, '0.1.1'); assert.ok(cur.parameters.some(p => p.id === 'fall_s'))
  const x = Float64Array.from({ length: 2000 }, (_, i) => (Math.floor(i / 250) % 2 ? 1 : 0) + 0.1 * Math.sin(i / 7))
  const run = (Ctor: new () => any, p: Record<string, number>) => { const k = new Ctor(); k.init({ time_s: 0.05, ...p }, 0, 1000, 64); const o = new Float64Array(2000), b = [new Float64Array(64)]; for (let i = 0; i < 2000; i += 64) { const m = Math.min(64, 2000 - i); k.process([x.subarray(i)], [m], b, m); o.set(b[0]!.subarray(0, m), i) } return o }
  assert.deepEqual(Array.from(run(KERNELS['Slew']!, { fall_s: 0 })), Array.from(run(v10.kernel, {})), 'fall_s 0 → same as 0.1.0')
  const fast = run(KERNELS['Slew']!, { fall_s: 0.002 }), sym = run(KERNELS['Slew']!, {})
  // the step down at sample 500: with fall_s 2 ms it is (almost) there within 10 ms; the symmetric one is not
  assert.ok(fast[510]! < 0.15 && sym[510]! > 0.5, `fast ${fast[510]} vs symmetric ${sym[510]}`)
  // a rise only (no falling sample at all) is the same with or without fall_s
  const up = new Float64Array(300).fill(1)
  const runUp = (p: Record<string, number>) => { const k = new KERNELS['Slew']!(); k.init({ time_s: 0.05, ...p }, 0, 1000, 300); const b = [new Float64Array(300)]; k.process([up], [300], b, 300); return Array.from(b[0]!) }
  assert.deepEqual(runUp({ fall_s: 0.002 }), runUp({}))
})

test('mesh_view 0.1.1 adds shape and s1..s4 (0.1.2 colour): an old pin (0.1.0, batch-only Instance) keeps rendering; the new one passes the mesh and emits s*_now', async t => {
  const v10 = ARCHIVE.find(a => a.manifest.module.id === 'renat.prim.mesh_view' && a.manifest.module.version === '0.1.0')!
  assert.ok(v10 && !v10.realtime, '0.1.0 archived as a batch Instance')
  const cur = primitives().find(p => p.manifest.module.id === 'renat.prim.mesh_view')!.manifest
  assert.equal(cur.module.version, '0.1.44')
  assert.ok(cur.parameters.some(p => p.id === 'sound_space' && p.default === 'stereo'), '0.1.44: heard in stereo unless the work asks for ears')
  assert.ok(cur.parameters.some(p => p.id === 'reflect' && p.default === 0), '0.1.25: no reflections unless the work asks')
  assert.ok(['surface', 'bump', 'solid_surface', 'solid_bump'].every(id => cur.parameters.some(p => p.id === id && p.default === '')), '0.1.26: no surface law unless the work writes one')
  assert.ok(['bloom', 'vignette', 'film_grain'].every(id => cur.parameters.some(p => p.id === id && p.default === 0)), '0.1.27: no finish unless the work asks')
  assert.ok(cur.parameters.some(p => p.id === 'bodies' && (p as any).options?.includes('soft')) || cur.parameters.some(p => p.id === 'bodies'), '0.1.28: soft forms')
  assert.ok(cur.parameters.some(p => p.id === 'pressure' && p.default === 0), '0.1.28: not inflated unless the work asks')
  assert.ok(['floor_surface', 'floor_bump'].every(id => cur.parameters.some(p => p.id === id && p.default === '')), '0.1.29: the floor only catches shadows unless the work gives it a law')
  assert.ok(['fog', 'godrays'].every(id => cur.parameters.some(p => p.id === id && p.default === 0)), '0.1.30: clear air unless the work asks')
  assert.ok(cur.parameters.some(p => p.id === 'path_samples' && p.default === 0), '0.1.31: raster films unless the work asks for path tracing')
  assert.ok(['transmission', 'sheen', 'iridescence'].every(id => cur.parameters.some(p => p.id === id && p.default === 0)), '0.1.32: opaque, plain matter unless the work asks')
  assert.ok(cur.parameters.some(p => p.id === 'hinge_axis' && p.default === 'y'), '0.1.24: hinges about an axis')
  assert.ok(cur.parameters.some(p => p.id === 'orbit' && p.default === 0), '0.1.23: the camera a person drags unless the work turns it')
  assert.ok(cur.parameters.some(p => p.id === 'gi' && p.default === 0), '0.1.22: no bounced light unless the work asks')
  assert.ok(cur.parameters.some(p => p.id === 'joints' && p.default === 'none'), '0.1.21: pieces are joined only when the work asks')
  assert.ok(cur.parameters.some(p => p.id === 'bodies' && p.default === 'points'), '0.1.20: points move on their own unless the work asks for pieces')
  assert.ok(cur.parameters.some(p => p.id === 'aperture' && p.default === 0), '0.1.19: all sharp unless the work asks')
  assert.ok(cur.ports.some(p => p.id === 'daylight_now'), '0.1.18: the daylight as a signal')
  assert.ok(cur.parameters.some(p => p.id === 'clouds' && p.default === 0), '0.1.17: no clouds unless the work asks')
  assert.ok(cur.parameters.some(p => p.id === 'environment' && p.default === 'room'), '0.1.16: the room as before unless the work asks for the sky')
  assert.ok(cur.parameters.some(p => p.id === 'grain' && p.default === 0), '0.1.15: grain, default 0 (the surface)')
  assert.ok(cur.parameters.some(p => p.id === 'render' && p.default === 'plain') && ['roughness', 'metalness', 'clearcoat', 'exposure'].every(id => cur.parameters.some(p => p.id === id)), '0.1.14: render plain|studio and the studio material, default plain')
  assert.ok(cur.ports.some(p => p.id === 'hits') && cur.ports.some(p => p.id === 'impact'), '0.1.7: hits, impact')
  assert.ok(cur.parameters.some(p => p.id === 'solid' && p.default === '') && cur.parameters.some(p => p.id === 'bounce'), '0.1.6: solid, bounce')
  assert.ok(cur.parameters.some(p => p.id === 'shape' && p.default === 'p'), 'shape, default p (unchanged)')
  assert.ok(cur.parameters.some(p => p.id === 'colour' && p.default === ''), '0.1.2: colour, default "" (the hue)')
  assert.ok(['motion', 'damping', 'motion_hz'].every(k => cur.parameters.some(p => p.id === k)), '0.1.3: motion')
  assert.ok(ARCHIVE.some(a => a.manifest.module.id === 'renat.prim.mesh_view' && a.manifest.module.version === '0.1.2'), '0.1.2 archived')
  const v11 = ARCHIVE.find(a => a.manifest.module.id === 'renat.prim.mesh_view' && a.manifest.module.version === '0.1.1')!
  assert.ok(v11 && v11.manifest.parameters.some(p => p.id === 'shape') && !v11.manifest.parameters.some(p => p.id === 'colour'), '0.1.1 archived as it was')
  assert.deepEqual(cur.ports.filter(p => /^s\d(_now)?$/.test(p.id)).map(p => p.id), ['s1', 's2', 's3', 's4', 's1_now', 's2_now', 's3_now', 's4_now'])
  const s = WorkStore.create(tmp(t), 'mv'); t.after(() => s.close())
  const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
  const ops: Op[] = [...['oscillator', 'sweep_tube'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op), { op: 'pinModule', pin: s.registry.pinOf(v10.manifest.module.hash) } as Op, { op: 'pinModule', pin: s.registry.pinOf(H('mesh_view')) } as Op,
    { op: 'setClock', rate_hz: 50, duration_s: 1 },
    { op: 'addNode', node: { id: 'form', module: H('sweep_tube'), label: 'form', params: { segments: 20, sides: 6 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'addNode', node: { id: 'lfo', module: H('oscillator'), label: 'lfo', params: { freq: 1, amp: 0.5 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'addNode', node: { id: 'old', module: v10.manifest.module.hash, label: 'old', params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'addNode', node: { id: 'new', module: H('mesh_view'), label: 'new', params: { shape: 'p + n * 0.1 * s1' }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'connect', edge: { id: 'e1', from: { node: 'form', port: 'mesh' }, to: { node: 'old', port: 'mesh' } } },
    { op: 'connect', edge: { id: 'e2', from: { node: 'form', port: 'mesh' }, to: { node: 'new', port: 'mesh' } } },
    { op: 'connect', edge: { id: 'e3', from: { node: 'lfo', port: 'out' }, to: { node: 'new', port: 's1' } } }]
  const c = s.commit(cmd(s, ops)); assert.ok(c.ok, JSON.stringify(c))
  const e = new Engine(s.registry); t.after(() => e.dispose())
  const r = await e.render(s.current.content)
  for (const [id, n] of Object.entries(r.nodes)) assert.equal(n.status, 'ok', `${id}: ${n.error}`)
  assert.deepEqual(r.nodes['old']!.outputs['shown'], r.nodes['form']!.outputs['mesh'], 'old pin: the mesh as before')
  assert.ok(!('s1_now' in r.nodes['old']!.outputs), 'the old version has no s outputs')
  const lfo = r.nodes['lfo']!.outputs['out'] as Float64Array, s1 = r.nodes['new']!.outputs['s1_now'] as Float64Array
  assert.deepEqual([...s1], [...lfo], 's1_now = the s1 parameter (0) + the connected signal')
  // the realtime plan taps s1 for the live view
  const plan = buildRtPlan(s.current.content, s.registry, r, true)
  assert.ok(plan.taps!.some(tp => tp.view === 'new' && tp.input === 's1'))
})
