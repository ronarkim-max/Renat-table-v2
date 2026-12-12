/**
 * The `faust` primitive: a program in Faust, compiled by the host to WebAssembly, run in the batch render and
 * the realtime graph with the same samples; its whole state is restorable; a program that does not compile
 * fails its node with the compiler's words.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lowerAct } from '../src/core/act.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { RtGraph } from '../src/core/rtgraph.ts'
import { Session } from '../src/host/session.ts'
import { tmp } from './helpers.ts'

const KS = `import("stdfaust.lib");
freq = hslider("freq", 220, 50, 1000, 0.01);
gate = button("gate");
process = no.noise * en.ar(0.001, 0.005, gate) : pm.ks(pm.f2l(freq), 0.4) * 0.3 <: _, _;`

async function piece(t: any, code = KS) {
  const s = Session.create(tmp(t), 'faust'); t.after(() => s.close())
  const h = s.store.current.head
  const r = lowerAct(s.store.current.content, s.store.registry, `clock rate=200 duration=2 audio=48000
pulse = oscillator(freq=2, shape=square, amp=0.5, offset=0.5)
pitch = steps(values="220 330")
ks = faust(code=${JSON.stringify(code)})
spk = audio_out(gain=0.5)
pulse -> ks.k2; pulse -> pitch.clock; pitch.value -> ks.k1
ks.out1 -> spk.left; ks.out2 -> spk.right`)
  assert.ok(r.ok, JSON.stringify(r))
  assert.ok(s.commit({ commandId: 'p', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'p', ops: r.ops }).ok)
  return s
}

test('a plucked string in Faust: it sounds, plays the two pitches it is given, and runs live with the same samples', async t => {
  const s = await piece(t)
  const out = await s.render()
  assert.equal(out.nodes.ks!.status, 'ok', out.nodes.ks!.error)
  const y = out.nodes.ks!.outputs.out1 as Float64Array
  assert.equal(y.length, 96000)
  assert.ok(y.some(v => Math.abs(v) > 0.05), 'it sounds')
  // k1 (freq, first control in address order) follows the step sequencer: 220 then 330 Hz plucks
  const { pitchAt } = await import('../src/core/features.ts')
  const at = (t0: number) => pitchAt(y, 48000, Math.round(t0 * 48000), 4800)?.hz ?? 0
  assert.ok(Math.abs(at(0.05) - 220) < 3 && Math.abs(at(0.55) - 330) < 4, `${at(0.05)} ${at(0.55)}`)
  // the realtime graph: the same program from the plan's bytes, sample for sample with the batch render
  const plan = buildRtPlan(s.store.current.content, s.store.registry, out, false)
  assert.ok(plan.faust && Object.keys(plan.faust).length === 1)
  const g = new RtGraph(JSON.parse(JSON.stringify(plan)), 128)
  const L = new Float32Array(128), R = new Float32Array(128), got: number[] = []
  for (let i = 0; i < 48000; i += 128) { g.process([L, R], 128); for (const v of L) got.push(v) }
  const want = out.nodes.spk!.outputs.out_left as Float64Array
  let worst = 0
  for (let i = 0; i < 48000; i++) worst = Math.max(worst, Math.abs(got[i]! - Math.fround(want[i]!)))
  assert.ok(worst < 1e-6, `live vs batch: ${worst}`)
})

test('its state is the program memory: a snapshot mid-way continues exactly', async t => {
  const s = await piece(t)
  const { KERNELS, ensureFaust, FAUST, faustKey } = await import('../src/core/kernels.ts')
  await ensureFaust(KS)
  assert.ok(FAUST.has(faustKey(KS)), 'compiled')
  const mk = () => { const k = new KERNELS.Faust!(); k.init({ code: KS }, 0, 48000, 64); return k }
  const a = mk(), b = mk()
  const gate = new Float64Array(64).fill(1), outA = [new Float64Array(64), new Float64Array(64)], outB = [new Float64Array(64), new Float64Array(64)]
  for (let i = 0; i < 10; i++) a.process([null, null, null, gate, null, null], [0, 0, 0, 64, 0, 0], outA, 64)
  const snap = JSON.parse(JSON.stringify(a.snapshot!()))
  b.restore!(snap)
  assert.ok(outA[0]!.some(v => v !== 0), 'it was sounding')
  for (let i = 0; i < 20; i++) { a.process([null, null, null, null, null, null], [0, 0, 0, 0, 0, 0], outA, 64); b.process([null, null, null, null, null, null], [0, 0, 0, 0, 0, 0], outB, 64); assert.deepEqual(outB[0], outA[0], `block ${i}`) }
  void s
})

test('a program that does not compile fails its node with the compiler\'s message; the rest still renders', async t => {
  const s = await piece(t, 'process = os.osc(;')
  const out = await s.render()
  assert.equal(out.nodes.ks!.status, 'failed')
  assert.match(out.nodes.ks!.error ?? '', /Faust/)
  assert.equal(out.nodes.pulse!.status, 'ok')
})

test('the Rust graph runs the same program bytes (wasmi) with the same samples as the TypeScript graph', async t => {
  const { RustEngine } = await import('../src/host/rust-engine.ts')
  if (!RustEngine.locate()) return t.skip('renat-engine not built')
  const s = await piece(t)
  const out = await s.render()
  const plan = buildRtPlan(s.store.current.content, s.store.registry, out, false)
  const eng = new RustEngine(RustEngine.locate()!); t.after(() => eng.close())
  const r = await eng.request({ cmd: 'render', plan: JSON.parse(JSON.stringify(plan)), frames: 48000, block: 128 })
  const left = new Float32Array(Buffer.from(r.left, 'base64').buffer.slice(0))
  const g = new RtGraph(JSON.parse(JSON.stringify(plan)), 128)
  const L = new Float32Array(128), R = new Float32Array(128)
  let worst = 0, sum = 0
  for (let i = 0; i < 48000; i += 128) { g.process([L, R], 128); for (let j = 0; j < 128; j++) { worst = Math.max(worst, Math.abs(L[j]! - left[i + j]!)); sum += Math.abs(left[i + j]!) } }
  assert.ok(sum > 100, 'Rust side sounds')
  assert.equal(worst, 0, `TS vs Rust: ${worst}`)
})

test('a checkpoint the Rust engine takes mid-piece continues in the TypeScript graph with the same samples', async t => {
  const { RustEngine } = await import('../src/host/rust-engine.ts')
  if (!RustEngine.locate()) return t.skip('renat-engine not built')
  const s = await piece(t)
  const plan = JSON.parse(JSON.stringify(buildRtPlan(s.store.current.content, s.store.registry, await s.render(), false)))
  const eng = new RustEngine(RustEngine.locate()!); t.after(() => eng.close())
  const at = 0.7, k = Math.round(at * 48000)
  const r = await eng.request({ cmd: 'seek', plan, at_s: at })
  const ref = new RtGraph(plan, 128), cont = new RtGraph(plan, 128)
  assert.ok(cont.importState(r.state), 'the state fits')
  const L = new Float32Array(128), R = new Float32Array(128), L2 = new Float32Array(128), R2 = new Float32Array(128)
  for (let i = 0; i < k; i += 128) ref.process([L, R], Math.min(128, k - i))
  const ts = ref.exportState()
  const diffs: string[] = []
  for (const kk of ts.kernels) { const rk = (r.state.kernels as any[]).find(x => x.id === kk.id); for (const f in kk.v) { const a = kk.v[f] as any, b = rk?.v[f]; const sa = JSON.stringify(a instanceof Uint8Array ? Array.from(a) : a), sb = JSON.stringify(b); if (sa !== sb) diffs.push(`${kk.id}.${f}: ${sa.slice(0, 60)} vs ${sb?.slice(0, 60)}`) } }
  let worst = 0, first = -1
  for (let i = 0; i < 48000; i += 128) { ref.process([L, R], 128); cont.process([L2, R2], 128); for (let j = 0; j < 128; j++) { const d = Math.abs(L[j]! - L2[j]!); if (d > 0 && first < 0) first = i + j; worst = Math.max(worst, d) } }
  assert.equal(worst, 0, `first difference ${first}; faust in plan: ${Object.keys(plan.faust ?? {})}; rust kernels: ${(r.state.kernels as any[]).map(x => x.id)}; state differences: ${diffs.join(' | ')}`)
})

test('an agent invents with Faust through Act: two drafts measured without changing the work, the chosen one committed', async t => {
  const { startServer } = await import('../src/host/server.ts')
  const s = await piece(t)
  const { server, token, ready } = startServer(s, 0)
  const { url: base } = await ready
  t.after(() => server.close())
  const H = { 'x-renat-token': token, 'content-type': 'application/json' }
  const act = async (body: object) => { const h = s.store.current.head; return (await fetch(`${base}/api/act`, { method: 'POST', headers: H, body: JSON.stringify({ origin: 'ai:inventor(test)', expected: { revision: h.revision, hash: h.hash }, ...body }) })).json() }
  // two drafts of a new string: dark (strong damping) and bright (a fold after the string)
  const dark = KS.replace('pm.ks(pm.f2l(freq), 0.4)', 'pm.ks(pm.f2l(freq), 0.9)')
  const bright = KS.replace('* 0.3 <: _, _;', '* 0.3 : ef.cubicnl(0.6, 0) <: _, _;')
  const head = s.store.current.head
  const a = await act({ text: `ks.code = ${JSON.stringify(dark)}`, dry: true, probe: ['ks.out1'] })
  const b = await act({ text: `ks.code = ${JSON.stringify(bright)}`, dry: true, probe: ['ks.out1'] })
  assert.ok(a.ok && b.ok, JSON.stringify([a, b]).slice(0, 400))
  assert.deepEqual(s.store.current.head, head, 'measuring drafts changes nothing')
  const zc = (line: string) => Number(/zc (\d+)Hz/.exec(line)![1])
  assert.ok(zc(b.probes[0]) > zc(a.probes[0]), `${a.probes[0]}\n${b.probes[0]}`)
  const c = await act({ text: `ks.code = ${JSON.stringify(bright)}` })
  assert.ok(c.ok, JSON.stringify(c))
  assert.equal(s.store.current.content.nodes.ks!.params.code, bright)
})

test('limits: an over-long program or one asking for too much memory is refused with a reason', async () => {
  const { compileFaust } = await import('../src/host/faust.ts')
  await assert.rejects(compileFaust('process = 0;' + ' '.repeat(70000)), /longer than/)
  await assert.rejects(compileFaust('import("stdfaust.lib"); process = @(10000000) <: _, _;'), /MB of memory/)
})

// trial 22's finding: Faust's libraries call sinf, tanf, powf, … — a marimba (physical model), a filter swept by
// its control, a reverb. Linked to the shared libm module, they sound, and TS and Rust give the same samples.
const MATHS = `import("stdfaust.lib");
freq = hslider("freq", 220, 50, 1000, 0.01);
gate = button("gate");
bar = pm.marimba(freq, 1, 7000, 0.25, 0.8, gate);
swept = os.sawtooth(freq * 0.5) * en.ar(0.002, 0.3, gate) : fi.resonlp(500 + 3000 * os.osc(0.7) * os.osc(0.7), 4, 0.2);
process = bar * 0.4 + swept : co.compressor_mono(4, -18, 0.005, 0.08) <: re.zita_rev1_stereo(0, 200, 6000, 2, 3, 48000) : par(i, 2, *(0.6));`

test('Faust library programs that call math functions run, and TS = Rust bit for bit (shared libm module)', async t => {
  const { readFileSync } = await import('node:fs')
  const { createHash } = await import('node:crypto')
  const { FMATH_SHA256, FMATH_WASM } = await import('../src/core/fmath-wasm.ts')
  const w = readFileSync(new URL('../rust/renat-fmath/fmath.wasm', import.meta.url))
  assert.equal(createHash('sha256').update(w).digest('hex'), FMATH_SHA256, 'src/core/fmath-wasm.ts matches rust/renat-fmath/fmath.wasm (node scripts/gen-fmath.ts)')
  assert.equal(Buffer.from(FMATH_WASM, 'base64').equals(w), true)
  const s = await piece(t, MATHS)
  const out = await s.render()
  assert.equal(out.nodes['ks']!.status, 'ok', out.nodes['ks']!.error)
  const probe = await s.probe('ks', 'out1', 4)
  assert.ok(probe.ok && /rms -\d+dB/.test(probe.line) && !/rms -(1[2-9]\d|\d{3})dB/.test(probe.line), probe.ok ? probe.line : probe.message)
  const { RustEngine } = await import('../src/host/rust-engine.ts')
  if (!RustEngine.locate()) return t.skip('renat-engine not built')
  const plan = buildRtPlan(s.store.current.content, s.store.registry, out, false)
  const eng = new RustEngine(RustEngine.locate()!); t.after(() => eng.close())
  const r = await eng.request({ cmd: 'render', plan: JSON.parse(JSON.stringify(plan)), frames: 48000, block: 128 })
  const left = new Float32Array(Buffer.from(r.left, 'base64').buffer.slice(0))
  const g = new RtGraph(JSON.parse(JSON.stringify(plan)), 128)
  const L = new Float32Array(128), R = new Float32Array(128)
  let worst = 0, sum = 0
  for (let i = 0; i < 48000; i += 128) { g.process([L, R], 128); for (let j = 0; j < 128; j++) { worst = Math.max(worst, Math.abs(L[j]! - left[i + j]!)); sum += Math.abs(left[i + j]!) } }
  assert.ok(sum > 100, 'Rust side sounds')
  assert.equal(worst, 0, `TS vs Rust: ${worst}`)
})

test('Act wires a Faust program\'s controls by name; reads them back by name; says which names exist', async t => {
  const { lowerActReady, renderAct } = await import('../src/core/act.ts')
  const s = Session.create(tmp(t), 'faustnames'); t.after(() => s.close())
  const prog = 'import("stdfaust.lib");\nvel = hslider("vel",0.5,0,1,0.001);\nf = hslider("freq",220,40,2000,0.01);\nd = hslider("density",0,0,10000,0.01);\nx = hslider("extra1",0,0,1,0.01);\ny = hslider("zeta",0,0,1,0.01);\nprocess = (no.noise : abs) > (1 - d / 240) : *(vel) : fi.resonlp(f, 8, 1) + x + y <: _, _;'
  const text = `a = oscillator(freq=3, amp=100, offset=100)\nb = oscillator(freq=0.5, amp=200, offset=300)\nbody = faust(code=${JSON.stringify(prog)})\na -> body.density; b -> body.freq`
  const r = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, text))
  assert.ok(r.ok, JSON.stringify(r))
  if (!r.ok) return
  const h = s.store.current.head
  assert.ok(s.commit({ commandId: 'n', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'n', ops: r.ops }).ok)
  const edges = Object.values(s.store.current.content.edges).map(e => `${e.from.node}->${e.to.node}.${e.to.port}`).sort()
  // address order: density, extra1, freq, vel, zeta → density = k1, freq = k3
  assert.deepEqual(edges, ['a->body.k1', 'b->body.k3'])
  const back = renderAct(s.store.current.content, s.store.registry)
  assert.match(back, /^a\.out -> body\.density$/m)
  assert.match(back, /^b\.out -> body\.freq$/m)
  const bad = lowerAct(s.store.current.content, s.store.registry, 'a -> body.nope')
  assert.ok(!bad.ok && /no control nope \(it has density, extra1, freq, vel, zeta\)/.test(bad.errors[0]!.message), JSON.stringify(bad))
  const fifth = lowerAct(s.store.current.content, s.store.registry, 'a -> body.zeta')
  assert.ok(!fifth.ok && /zeta is control 5 in address order; only the first four \(density, extra1, freq, vel\)/.test(fifth.errors[0]!.message), JSON.stringify(fifth))
})
