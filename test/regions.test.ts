/**
 * Regional Override (time ranges): a human sets a value only within [from, to) of the timeline. Batch and
 * the realtime graph switch at the same sample (audio and control rate), so realtime = batch still holds.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Engine } from '../src/core/engine.ts'
import { RtGraph } from '../src/core/rtgraph.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

test('time-range overrides: piecewise values, realtime = batch at audio and control rate; human only; refused where unsupported', async t => {
  const s = WorkStore.create(tmp(t), 'reg')
  t.after(() => s.close())
  const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
  const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
    ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
  const edge = (id: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
  assert.ok(s.commit(cmd(s, [
    ...['oscillator', 'math', 'to_audio', 'to_control', 'filter', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op),
    { op: 'setClock', rate_hz: 100, duration_s: 1, audio_hz: 16000 },
    node('lfo', 'oscillator', { freq: 3, amp: 0.5, offset: 0.5 }), node('lfoA', 'to_audio'), edge('e1', 'lfo', 'out', 'lfoA', 'in'),
    node('saw', 'oscillator', { freq: 110, shape: 'saw', amp: 0.5 }, 'audio'), node('lp', 'filter', { freq: 800, q: 3 }, 'audio'), edge('e2', 'saw', 'out', 'lp', 'in'),
    node('vca', 'math', { op: 'mul' }, 'audio'), edge('e3', 'lp', 'out', 'vca', 'a'), edge('e4', 'lfoA', 'out', 'vca', 'b'),
    node('out', 'audio_out', { gain: 1 }), edge('e5', 'vca', 'out', 'out', 'left'),
  ])).ok)
  const regions: Op[] = [
    { op: 'setRegions', node: 'saw', param: 'freq', regions: [{ from_s: 0.25, to_s: 0.6, mode: 'set', amount: 220 }] },
    { op: 'setRegions', node: 'lp', param: 'freq', regions: [{ from_s: 0, to_s: 0.3, mode: 'mul', amount: 2 }, { from_s: 0.5, to_s: 1, mode: 'set', amount: 3000 }] },
    { op: 'setRegions', node: 'lfo', param: 'amp', regions: [{ from_s: 0.4, to_s: 0.7, mode: 'set', amount: 0 }] }, // control rate
  ]
  assert.equal((s.commitOrQuarantine(cmd(s, regions.slice(0, 1), { origin: 'ai:renat', commandId: 'ai-r' })) as any).reason.code, 'forbidden')
  assert.ok(s.commit(cmd(s, regions)).ok)
  const eng = new Engine(s.registry)
  t.after(() => eng.dispose())
  const r = await eng.render(s.current.content)
  for (const [id, n] of Object.entries(r.nodes)) assert.equal(n.status, 'ok', `${id}: ${n.error}`)
  // control rate: amp 0 on samples 40..69 → only the offset (0.5) is left there, and not outside
  const lfo = r.nodes['lfo']!.outputs['out'] as Float64Array
  for (let k = 40; k < 70; k++) assert.equal(lfo[k], 0.5)
  assert.ok(lfo[39] !== 0.5 && lfo[70] !== 0.5)
  // realtime = batch
  const plan = buildRtPlan(s.current.content, s.registry, r, false)
  const g = new RtGraph(plan, 128)
  const L = new Float32Array(16000), blk = [new Float32Array(128), new Float32Array(128)]
  for (let i = 0; i < 16000; i += 128) { g.process(blk, 128); L.set(blk[0]!, i) }
  const ref = r.nodes['out']!.outputs['out_left'] as Float64Array
  let d = 0
  for (let i = 0; i < 16000; i++) d = Math.max(d, Math.abs(L[i]! - ref[i]!))
  assert.ok(d < 1e-6, `realtime vs batch ${d}`)
  // without the regions the sound differs (the test can fail)
  assert.ok(s.commit(cmd(s, regions.map(o => ({ ...(o as any), regions: [] })))).ok)
  const r2 = await eng.render(s.current.content)
  let d2 = 0
  for (let i = 0; i < 16000; i++) d2 = Math.max(d2, Math.abs((r2.nodes['out']!.outputs['out_left'] as Float64Array)[i]! - ref[i]!))
  assert.ok(d2 > 0.05)
  // unsupported: a rate converter, a restart-only parameter
  assert.equal((s.commitOrQuarantine(cmd(s, [{ op: 'setRegions', node: 'lfo', param: 'phase', regions: [{ from_s: 0, to_s: 1, mode: 'set', amount: 0.5 }] }])) as any).code, 'invalid-op')
})

test('regression: selective revert of a time-range step puts the regions back (own change key)', t => {
  const s = WorkStore.create(tmp(t), 'reg2')
  t.after(() => s.close())
  const osc = s.registry.native('renat.prim.oscillator').manifest.module.hash
  assert.ok(s.commit(cmd(s, [{ op: 'pinModule', pin: s.registry.pinOf(osc) }, { op: 'addNode', node: { id: 'a', module: osc, label: 'a', params: { freq: 2 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }])).ok)
  const r = s.commit(cmd(s, [{ op: 'setRegions', node: 'a', param: 'freq', regions: [{ from_s: 1, to_s: 2, mode: 'set', amount: 9 }] }]))
  assert.ok(r.ok)
  assert.ok(s.commit(cmd(s, [{ op: 'setParam', node: 'a', param: 'freq', value: 3 }])).ok, 'a later base change of the same parameter')
  const rv = s.revertStep(r.ok ? r.head.revision : -1, 'human', { revision: s.current.head.revision, hash: s.current.head.hash })
  assert.ok(rv.ok, JSON.stringify(rv))
  assert.equal(s.current.content.nodes['a']!.regions, undefined, 'regions removed')
  assert.equal(s.current.content.nodes['a']!.params['freq'], 3, 'the later base change kept')
})

test('ramp regions (automation between two points): a straight line stepping at the control rate; realtime = batch; Rust = TypeScript', async t => {
  const s = WorkStore.create(tmp(t), 'ramp')
  t.after(() => s.close())
  const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
  const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
    ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
  const edge = (id: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
  assert.ok(s.commit(cmd(s, [
    ...['oscillator', 'math', 'filter', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op),
    { op: 'setClock', rate_hz: 200, duration_s: 2, audio_hz: 8000 },
    node('saw', 'oscillator', { freq: 110, shape: 'saw', amp: 0.5 }, 'audio'), node('lp', 'filter', { freq: 200, q: 1 }, 'audio'), edge('e1', 'saw', 'out', 'lp', 'in'),
    node('vca', 'math', { op: 'mul', b: 1 }, 'audio'), edge('e2', 'lp', 'out', 'vca', 'a'),
    node('lvl', 'oscillator', { freq: 0, amp: 0, offset: 0 }), // control rate: its offset is drawn
    node('out', 'audio_out', { gain: 1 }), edge('e3', 'vca', 'out', 'out', 'left'),
  ])).ok)
  const bad = s.commit(cmd(s, [{ op: 'setRegions', node: 'vca', param: 'b', regions: [{ from_s: 0, to_s: 1, mode: 'ramp', amount: 0 }] }]))
  assert.equal((bad as any).code, 'invalid-op', 'a ramp needs its end value')
  assert.ok(s.commit(cmd(s, [
    // fade in over 0.5 s, hold, fade out from 1.5 s (audio-rate gain)
    { op: 'setRegions', node: 'vca', param: 'b', regions: [{ from_s: 0, to_s: 0.5, mode: 'ramp', amount: 0, to: 1 }, { from_s: 1.5, to_s: 2, mode: 'ramp', amount: 1, to: 0 }] },
    // filter sweep 200 → 2000 Hz between 0.5 and 1.5 s, then stays open
    { op: 'setRegions', node: 'lp', param: 'freq', regions: [{ from_s: 0.5, to_s: 1.5, mode: 'ramp', amount: 200, to: 2000 }, { from_s: 1.5, to_s: 2, mode: 'set', amount: 2000 }] },
    { op: 'setRegions', node: 'lvl', param: 'offset', regions: [{ from_s: 0.25, to_s: 1.25, mode: 'ramp', amount: -1, to: 3 }] },
  ])).ok)
  const eng = new Engine(s.registry); t.after(() => eng.dispose())
  const r = await eng.render(s.current.content)
  for (const [id, n] of Object.entries(r.nodes)) assert.equal(n.status, 'ok', `${id}: ${n.error}`)
  // control rate: one value per control sample, on the line
  const lvl = r.nodes['lvl']!.outputs['out'] as Float64Array
  for (let k = 0; k < 400; k++) {
    const tt = k / 200, want = tt < 0.25 - 1e-12 || tt >= 1.25 - 1e-12 ? 0 : -1 + 4 * (tt - 0.25) / 1
    assert.ok(Math.abs(lvl[k]! - want) < 1e-12, `control sample ${k}: ${lvl[k]} vs ${want}`)
  }
  // audio rate: the gain steps once per control sample (40 audio samples), values on the line
  const plan = buildRtPlan(s.current.content, s.registry, r, true)
  const vb = plan.nodes.find(x => x.id === 'vca')!.breaks!.find(b => b.param === 'b')!
  assert.equal(vb.at[1]! - vb.at[0]!, 40, 'one step per control sample (8000 / 200)')
  assert.ok(Math.abs(vb.values[50]! - 50 / 100) < 1e-12, 'value at control sample 50 of a 100-sample ramp is 0.5')
  // realtime = batch (speaker)
  const want = r.nodes['vca']!.outputs['out'] as Float64Array
  const g = new RtGraph(plan, 128), L = new Float32Array(128), R = new Float32Array(128)
  let worst = 0
  for (let i = 0; i + 128 <= want.length; i += 128) { g.process([L, R], 128); for (let j = 0; j < 128; j++) worst = Math.max(worst, Math.abs(L[j]! - Math.fround(want[i + j]!))) }
  assert.ok(worst < 1e-6, `realtime vs batch ${worst}`)
  // the Rust engine plays the same plan the same way (same breaks: nothing new for it to learn)
  const { RustEngine } = await import('../src/host/rust-engine.ts')
  const rust = RustEngine.find()
  if (rust) {
    t.after(() => rust.close())
    const n = Math.round(plan.duration_s * plan.audio_hz), g2 = new RtGraph(plan, 128), TL = new Float32Array(n), TR = new Float32Array(n)
    for (let i = 0; i < n; i += 128) { const m = Math.min(128, n - i); g2.process([TL.subarray(i, i + m), TR.subarray(i, i + m)], m) }
    const rr = await rust.render(plan, n, 128)
    assert.deepEqual([...rr.left], [...TL], 'Rust = TypeScript, bit for bit')
  }
})

test('ramp curves: exp (equal ratios in equal times), smooth (eases in and out); checked on commit', async t => {
  const s = WorkStore.create(tmp(t), 'curves')
  const H = s.registry.native('renat.prim.oscillator').manifest.module.hash
  assert.ok(s.commit(cmd(s, [{ op: 'pinModule', pin: s.registry.pinOf(H) }, { op: 'setClock', rate_hz: 100, duration_s: 2 },
    ...['e', 'm'].map(id => ({ op: 'addNode', node: { id, module: H, label: id, params: { freq: 0, amp: 0, offset: 1 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }) as Op)])).ok)
  const bad = (regions: any[]) => (s.commit(cmd(s, [{ op: 'setRegions', node: 'e', param: 'offset', regions }])) as any).code
  assert.equal(bad([{ from_s: 0, to_s: 1, mode: 'ramp', amount: 0, to: 2000, curve: 'exp' }]), 'invalid-op', 'exp from 0')
  assert.equal(bad([{ from_s: 0, to_s: 1, mode: 'ramp', amount: -1, to: 2, curve: 'exp' }]), 'invalid-op', 'exp across 0')
  assert.equal(bad([{ from_s: 0, to_s: 1, mode: 'set', amount: 1, curve: 'smooth' }]), 'invalid-op', 'a curve on a set range')
  assert.equal(bad([{ from_s: 0, to_s: 1, mode: 'ramp', amount: 1, to: 2, curve: 'wiggle' }]), 'invalid-op')
  assert.ok(s.commit(cmd(s, [{ op: 'setRegions', node: 'e', param: 'offset', regions: [{ from_s: 0, to_s: 1, mode: 'ramp', amount: 200, to: 2000, curve: 'exp' }] },
    { op: 'setRegions', node: 'm', param: 'offset', regions: [{ from_s: 0, to_s: 1, mode: 'ramp', amount: 0, to: 1, curve: 'smooth' }, { from_s: 1, to_s: 2, mode: 'ramp', amount: 1, to: 0, curve: 'linear' }] }])).ok)
  assert.deepEqual(s.current.content.nodes['m']!.regions!['offset']!.map(r => r.curve), ['smooth', undefined], 'linear is the default, not stored')
  const eng = new Engine(s.registry); t.after(() => eng.dispose())
  const r = await eng.render(s.current.content)
  const e = r.nodes['e']!.outputs['out'] as Float64Array, m = r.nodes['m']!.outputs['out'] as Float64Array
  for (const k of [0, 25, 50, 75]) {
    const u = k / 100
    assert.ok(Math.abs(e[k]! - 200 * 10 ** u) < 1e-9, `exp at ${u}: ${e[k]}`)
    assert.ok(Math.abs(m[k]! - (u * u * (3 - 2 * u))) < 1e-12, `smooth at ${u}: ${m[k]}`)
  }
  assert.ok(Math.abs(e[50]! / e[25]! - e[75]! / e[50]!) < 1e-9, 'equal ratios in equal times')
})

test('mesh view controls over the timeline (mesh_view ≥ 0.1.4): s2 ramps in the batch view values; an older pin is refused', async t => {
  const s = WorkStore.create(tmp(t), 'viewreg')
  const mv = s.registry.native('renat.prim.mesh_view').manifest
  const old = s.registry.list().find(e => e.manifest.module.id === 'renat.prim.mesh_view' && e.manifest.module.version === '0.1.3')!.manifest
  assert.ok(s.commit(cmd(s, [{ op: 'pinModule', pin: s.registry.pinOf(mv.module.hash) }, { op: 'pinModule', pin: s.registry.pinOf(old.module.hash) }, { op: 'setClock', rate_hz: 100, duration_s: 2 },
    { op: 'addNode', node: { id: 'v', module: mv.module.hash, label: 'v', params: { s2: 0.25 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'addNode', node: { id: 'o', module: old.module.hash, label: 'o', params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }] as Op[])).ok)
  assert.equal((s.commit(cmd(s, [{ op: 'setRegions', node: 'o', param: 's2', regions: [{ from_s: 0, to_s: 1, mode: 'set', amount: 1 }] }])) as any).code, 'invalid-op', 'mesh_view 0.1.3 cannot take it')
  assert.equal((s.commit(cmd(s, [{ op: 'setRegions', node: 'v', param: 'shape', regions: [{ from_s: 0, to_s: 1, mode: 'set', amount: 1 }] }])) as any).code, 'invalid-op', 'only view controls (numbers)')
  assert.ok(s.commit(cmd(s, [{ op: 'setRegions', node: 'v', param: 's2', regions: [{ from_s: 0.5, to_s: 1.5, mode: 'ramp', amount: 0, to: 1 }] }, { op: 'setRegions', node: 'v', param: 'turn', regions: [{ from_s: 1, to_s: 2, mode: 'set', amount: 0.5 }] }])).ok)
  const eng = new Engine(s.registry); t.after(() => eng.dispose())
  const r = await eng.render(s.current.content)
  assert.equal(r.nodes['v']!.status, 'ok', r.nodes['v']!.error)
  const s2 = r.nodes['v']!.outputs['s2_now'] as Float64Array, turn = r.nodes['v']!.outputs['turn_now'] as Float64Array
  assert.equal(s2[0], 0.25, 'before the ramp: the value'); assert.equal(s2[50], 0); assert.ok(Math.abs(s2[100]! - 0.5) < 1e-12); assert.equal(s2[160], 0.25, 'after it: the value again')
  assert.equal(turn[99], 0); assert.equal(turn[150], 0.5)
  assert.ok((r.nodes['v']!.outputs['shown'] as any).vertices, 'the mesh passes through whole')
})
