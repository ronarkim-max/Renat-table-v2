/**
 * Trial 22b (a test case, not a product feature): perceive → critique → revise → compare, on trial 22's work.
 * Opens the work trial 22 left (glass body), looks at its sound (Session.sense: the picture, not the probe line),
 * applies a revision written against what the picture showed, and looks again. Prints technical measures beside
 * the pictures; they are not the judgement (the critique is written in evidence/fusion-2026-12-12/README.md and
 * says what was seen, not heard).
 *   node scripts/trials/struck-pile.ts <dir> && node scripts/trials/struck-pile-critique.ts <dir> <out-dir>
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { powerDb } from '../../src/core/features.ts'
import { Session } from '../../src/host/session.ts'

const dir = process.argv[2] ?? 'trial-struck-pile', out = process.argv[3] ?? 'trial-struck-pile-critique'
mkdirSync(out, { recursive: true })
const s = Session.open(dir)
const AR = 48000

// technical measures (not judgements): share of energy above 6 kHz (clicks), spectral change between 0.25 s
// windows in the second half (development once the pile has settled), level of the strongest band against the rest
async function measures(tag: string) {
  const look = await s.sense('bar', 'out1', 0, 4)
  if (!look.ok) throw new Error(look.message)
  writeFileSync(join(out, `${tag}.png`), look.png); writeFileSync(join(out, `${tag}.wav`), look.wav)
  const r = await s.render(), v = r.nodes['bar']!.outputs['out1'] as Float64Array
  const N = 4096, specs: Float64Array[] = []
  for (let t = 0; t + N <= v.length; t += AR / 4) specs.push(powerDb(v, t, N))
  const lin = (db: number) => Math.pow(10, db / 10)
  let hf = 0, all = 0
  for (const sp of specs) for (let k = 1; k < sp.length; k++) { const e = lin(sp[k]!); all += e; if ((k * AR) / N > 6000) hf += e }
  // spectral flux (dB, mean absolute change per bin over 40 Hz..8 kHz) between successive windows after 2 s
  const k0 = Math.ceil((40 * N) / AR), k1 = Math.floor((8000 * N) / AR), flux: number[] = []
  for (let i = 9; i < specs.length; i++) { let d = 0; for (let k = k0; k < k1; k++) d += Math.abs(Math.max(specs[i]![k]!, -100) - Math.max(specs[i - 1]![k]!, -100)); flux.push(d / (k1 - k0)) }
  const probe = await s.probe('bar', 'out1', 8)
  return { tag, picture: `${tag}.png`, hf_share_above_6k: +(hf / all).toFixed(4), flux_after_2s_db: +(flux.reduce((a, b) => a + b, 0) / flux.length).toFixed(2), probe: probe.ok ? probe.line : probe.message }
}

const before = await measures('before')
// the revision (written against the picture): a mallet whose brightness follows the impact (a low-passed
// stroke, not a one-sample click), the modes bent by the pile's sway (centre_x keeps moving after it settles),
// the upper modes louder
const REVISED = `import("stdfaust.lib");
f = hslider("freq",220,40,2000,0.01);
d = hslider("density",0,0,10000,0.01);
sw = hslider("sway",0,-1,1,0.001);
v = hslider("vel",0.5,0,1,0.001);
strike = (no.noise : abs) > (1 - d * ${200 / AR});
mallet = strike * v : fi.lowpass(2, 300 + 7000 * v * v);
bend(r) = pow(r, 1 + 0.08 * sw);
process = mallet : pm.modalModel(4, (f, f * bend(2.32), f * bend(4.25), f * bend(6.63)), (2.5,1.8,1.2,0.9), (0.7,0.6,0.5,0.4)) * 0.03 <: _, _;`
const h = s.store.current.head
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, `bar.code = ${JSON.stringify(REVISED)}
sway = map_range(in_min=-0.6, in_max=0.6, out_min=-1, out_max=1, clamp=true)
pile.centre_x -> sway.in; sway -> bar.sway`))
if (!low.ok) { console.log(JSON.stringify(low.errors)); process.exit(1) }
const c = s.commit({ commandId: 'revise', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: mallet, sway, balance (after looking)', ops: low.ops }) as any
if (!c.ok) { console.log(JSON.stringify(c)); process.exit(1) }
const after = await measures('after')
// D (a new rule, after the revision did not move the form): the body's sound lifts the pile it is struck by —
// sand on a drumhead. Loudness (rms, control rate) is an upward force; the points jump, fall and strike again.
// A loop across sound and motion (one control sample of delay): Table could not run it before today.
const h2 = s.store.current.head
const loop = lowerAct(s.store.current.content, s.store.registry, `pile.motion = "vec3(s1 * 2.0, 0.0, -9.8 + s2 * 400.0)"
loud = to_control(mode=rms)
bar.out1 -> loud; loud -> pile.s2 delay=1`)
if (!loop.ok) { console.log(JSON.stringify(loop.errors)); process.exit(1) }
const c2 = s.commit({ commandId: 'lift', expectedRevision: h2.revision, expectedHash: h2.hash, origin: 'human', label: 'act: the sound lifts the pile (loop across media)', ops: loop.ops }) as any
if (!c2.ok) { console.log(JSON.stringify(c2)); process.exit(1) }
const lifted = await measures('lifted')
const r2 = await s.render(), cz = r2.nodes['pile']!.outputs['centre_z'] as Float64Array, hits = r2.nodes['pile']!.outputs['hits'] as Float64Array
const per = (v: Float64Array, f: (a: number[]) => number) => [0, 1, 2, 3].map(q => +f(Array.from(v.subarray(q * 200, (q + 1) * 200))).toFixed(3))
const motion = { centre_z_range_per_s: per(cz, a => Math.max(...a) - Math.min(...a)), contacts_per_s: per(hits, a => a.reduce((x, y) => x + y, 0)), runtime: r2.nodes['pile']!.runtime }
// the original stays one undo away: the revision is a revision
console.log(JSON.stringify({ before, after, lifted, motion, revision: s.store.current.head.revision }, null, 1))
s.close()
