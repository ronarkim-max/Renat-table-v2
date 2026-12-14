/**
 * Glass Tide — a work of sound alone (V2-IMPL-58), about three minutes, made in the Table from Mutable Instruments'
 * voices (macro_voice = Plaits, resonator = Rings; MIT) and Faust (envelopes, generative rhythm, spaces, the master).
 *
 * Form: I emergence (0–45 s) — a bed of string-machine voices rises through sympathetic strings, glass dust appears;
 * II tide (45–100 s) — a struck modal body begins to speak in an irregular, self-varying rhythm, a soft low pulse under
 * it; III swell (100–150 s) — chord clouds open, the rhythm thickens and brightens, the strings ring wider; IV ebb
 * (150–185 s) — everything thins to resonance and dust, a long tail.
 * Every layer has its own space (greyhole: a diffusing, modulated reverb) and its own movement; the master glues them
 * (high-pass, a stereo compressor, a soft saturation, a lookahead limiter). The rhythm and the scale come from a hash
 * of the step (deterministic: the same work each time), its density and brightness from the form.
 *   node scripts/trials/glass-tide.ts <dir>        then the WAV and stems: scripts/trials/export-stems.ts
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'

const DUR = 185
const s = Session.create(process.argv[2] ?? 'trial-glass-tide', 'glass-tide', 'Glass Tide')
const Q = (x: string) => JSON.stringify(x)
// Faust helpers shared by the control programs: time in seconds, smooth ramps, a hash
const H = `import("stdfaust.lib");
t = ba.time / ma.SR;
ss(a, b, x) = u * u * (3 - 2 * u) with { u = min(1, max(0, (x - a) / (b - a))); };
hash(n) = ma.frac(sin(n * 12.9898 + 78.233) * 43758.5453);
slow(f, ph) = 0.5 + 0.5 * sin(2 * ma.PI * f * t + ph);`
// the form: levels of each layer over time
const FORM = {
  bed: 'ss(0, 25, t) * (1 - 0.45 * ss(45, 60, t) + 0.45 * ss(95, 125, t)) * (1 - ss(160, 183, t))',
  dust: 'ss(10, 40, t) * (1 - 0.5 * ss(100, 120, t)) * (1 - ss(165, 184, t)) + 0.3 * ss(150, 165, t) * (1 - ss(172, 184, t))',
  strike: 'ss(42, 55, t) * (1 - ss(150, 170, t))',
  pulse: 'ss(60, 75, t) * (1 - ss(140, 152, t))',
  swell: 'ss(98, 125, t) * (1 - ss(140, 162, t))',
}
// harmony: Am – Fmaj7 – Cmaj9 – G6sus – Am, a chord every ~25 s from 45 s, gliding (root offsets over A, and a
// third/fifth voice offset over the root); before 45 s the bed holds A
const PROG = `${H}
seg = int(max(0, t - 20) / 25) % 5;
root = waveform{0, -4, 3, -2, 0}, seg : rdtable;
upper = waveform{7, 11, 11, 9, 7}, seg : rdtable;
process = (root : si.smooth(0.99995)), (upper : si.smooth(0.99995));`
// 1 bed: two string-machine voices (A2 and E3 over the progression), their harmonics and timbre drifting slowly
const BED_CTL = `${H}
process = (0.25 + 0.5 * slow(0.011, 0) + 0.2 * ss(95, 130, t)), (0.3 + 0.4 * slow(0.017, 1.3));`
const BED_LEVEL = `${H}
process = ${FORM.bed}, ${FORM.bed};`
// 2 dust: particle engine — density (morph) and resonance colour (timbre) wander
const DUST_CTL = `${H}
process = (0.35 + 0.35 * slow(0.023, 2.1) + 0.25 * ss(100, 130, t)), (0.55 + 0.35 * slow(0.031, 0.4));`
const DUST_LEVEL = `${H}
process = ${FORM.dust}, 88 + 12 * (slow(0.007, 0.5) > 0.6);`
// 3 strikes: a 16th grid at 76 BPM; a step sounds when its hash is under the density; notes from an A minor
// pentatonic over two octaves, chosen by a second hash; brightness rises with the swell
const STRIKE = `${H}
bpm = 76; steps = t * bpm / 60 * 4; st = int(steps); ph = steps - st;
density = ${FORM.strike} * (0.18 + 0.32 * ss(95, 130, t) - 0.1 * ss(140, 160, t));
on = (hash(st) < density) * (ph < 0.02);
deg = int(hash(st * 7 + 3) * 8);
note = waveform{0, 3, 5, 7, 10, 12, 15, 19}, deg : rdtable;
process = on, note;`
const STRIKE_CTL = `${H}
process = (0.25 + 0.35 * ss(95, 130, t) + 0.1 * slow(0.05, 0)), (0.45 + 0.4 * ss(98, 128, t) - 0.3 * ss(150, 170, t));`
// 4 pulse: a soft low drum every 4 beats with a ghost after, its decay long
const PULSE = `${H}
bpm = 76; beats = t * bpm / 60; b = int(beats); ph = beats - b;
on = ((b % 4 == 0) | ((b % 8 == 6) & (hash(b) < 0.6))) * (ph < 0.01) * (${FORM.pulse} > 0.05);
process = on, ${FORM.pulse};`
// 5 swell: the chord engine, morph opening slowly through the chords (A minor family), harmonics as the inversion
const SWELL_CTL = `${H}
process = (0.2 + 0.6 * ss(100, 140, t)), (0.3 + 0.5 * slow(0.019, 0.8));`
const SWELL_LEVEL = `${H}
process = ${FORM.swell}, ${FORM.swell};`
// spaces: each layer's own stereo treatment (greyhole's damping above 0: at exactly 0 this Faust's compiler asserts) (in1, in2 = the voice's out and aux)
// ms: the pair is already mid and side (a resonator's out and aux: out ± aux is its stereo); otherwise left and right
const SPACE = (wet: number, size: number, damp: number, hp: number, lp: number, width: number, gain: number, env: string, ms = false) => `${H}
w = ${width};
dry(l, r) = ${ms ? 'l * 0.5 + r * 0.5 * w, l * 0.5 - r * 0.5 * w' : '(l + r) * 0.5 + (l - r) * 0.5 * w, (l + r) * 0.5 - (l - r) * 0.5 * w'};
tone = fi.highpass(2, ${hp}) : fi.lowpass(2, ${lp});
verb = re.greyhole(${size}, ${damp}, 0.5, 0.75, 0.1, 0.15, 2.0);
vca = ${env} : si.smooth(0.9995);
process = (tone, tone) : dry : (*(vca), *(vca)) <: (_, _), (verb : *(${wet}), *(${wet})) :> *(${gain}), *(${gain});`
const MASTER = `import("stdfaust.lib");
glue = co.compressor_stereo(1.5, -14, 0.03, 0.3);
sat = ma.tanh(_ * 1.2) / 1.2;
eq = fi.highpass(2, 28) : fi.peak_eq(-3, 300, 250) : fi.high_shelf(2, 8000);
process = eq, eq : glue : sat, sat : co.limiter_lad_stereo(0.01, 0.89, 0.001, 0.003, 0.08);`

const PIECE = `title "Glass Tide"
clock rate=100 duration=${DUR} audio=48000
bedctl = faust(code=${Q(BED_CTL)})
bedlv = faust(code=${Q(BED_LEVEL)})
prog = faust(code=${Q(PROG)})
bednote1 = math(op=add, b=45)
bednote2 = math(op=add, b=45.07)
prog.out1 -> bednote1.a; prog.out1 -> bednote2.a
upper = math(op=add)
prog.out2 -> upper.a; bednote2 -> upper.b
bed1 = macro_voice(engine=string_machine, note=45, decay=0.8, colour=0.6)
bed2 = macro_voice(engine=string_machine, note=52.07, decay=0.8, colour=0.6)
bednote1 -> bed1.note; upper -> bed2.note
bedctl.out1 -> bed1.harmonics; bedctl.out2 -> bed1.timbre; bedlv.out1 -> bed1.level
bedctl.out2 -> bed2.harmonics; bedctl.out1 -> bed2.timbre; bedlv.out2 -> bed2.level
bedmix = math(op=add)
bed1.out -> bedmix.a; bed2.out -> bedmix.b
strings = resonator(model=sympathetic_strings, polyphony=4, tonic=45, structure=0.55, brightness=0.45, damping=0.82, position=0.35, chord=3)
bedmix -> strings.in
prog.out1 -> strings.note
bedsp = faust(code=${Q(SPACE(0.5, 2.5, 0.05, 110, 4500, 0.6, 0.32, FORM.bed, true))})
strings.out -> bedsp.in1; strings.aux -> bedsp.in2
dustctl = faust(code=${Q(DUST_CTL)})
dustlv = faust(code=${Q(DUST_LEVEL)})
dust = macro_voice(engine=particle, note=88, harmonics=0.6, decay=0.5, colour=0.4)
dustctl.out1 -> dust.morph; dustctl.out2 -> dust.timbre; dustlv.out1 -> dust.level; dustlv.out2 -> dust.note
dustsp = faust(code=${Q(SPACE(0.7, 3.0, 0.1, 500, 16000, 0.7, 0.9, FORM.dust, true))})
dust.out -> dustsp.in1; dust.aux -> dustsp.in2
strike = faust(code=${Q(STRIKE)})
strikectl = faust(code=${Q(STRIKE_CTL)})
body = resonator(model=modal, polyphony=4, tonic=69, structure=0.35, brightness=0.5, damping=0.55, position=0.25)
strike.out1 -> body.strum; strike.out2 -> body.note; strikectl.out1 -> body.structure; strikectl.out2 -> body.brightness
bodysp = faust(code=${Q(SPACE(0.4, 1.6, 0.2, 200, 16000, 0.6, 1.1, FORM.strike, true))})
body.out -> bodysp.in1; body.aux -> bodysp.in2
pulse = faust(code=${Q(PULSE)})
drum = macro_voice(engine=bass_drum, note=33, harmonics=0.35, timbre=0.25, morph=0.7, decay=0.65)
pulse.out1 -> drum.trigger
pulsesp = faust(code=${Q(SPACE(0.15, 1.0, 0.4, 30, 3000, 0.15, 0.9, FORM.pulse, true))})
drum.out -> pulsesp.in1; drum.aux -> pulsesp.in2
swellctl = faust(code=${Q(SWELL_CTL)})
swelllv = faust(code=${Q(SWELL_LEVEL)})
chords = macro_voice(engine=chord, note=45, harmonics=0.3, decay=0.8, colour=0.5)
swellctl.out1 -> chords.morph; swellctl.out2 -> chords.timbre; swelllv.out1 -> chords.level
swellsp = faust(code=${Q(SPACE(0.6, 4.0, 0.05, 150, 9000, 0.5, 0.5, FORM.swell, true))})
chords.out -> swellsp.in1; chords.aux -> swellsp.in2
l1 = math(op=add)
l2 = math(op=add)
l3 = math(op=add)
l4 = math(op=add)
r1 = math(op=add)
r2 = math(op=add)
r3 = math(op=add)
r4 = math(op=add)
bedsp.out1 -> l1.a; dustsp.out1 -> l1.b; l1 -> l2.a; bodysp.out1 -> l2.b; l2 -> l3.a; pulsesp.out1 -> l3.b; l3 -> l4.a; swellsp.out1 -> l4.b
bedsp.out2 -> r1.a; dustsp.out2 -> r1.b; r1 -> r2.a; bodysp.out2 -> r2.b; r2 -> r3.a; pulsesp.out2 -> r3.b; r3 -> r4.a; swellsp.out2 -> r4.b
master = faust(code=${Q(MASTER)})
l4 -> master.in1; r4 -> master.in2
spk = audio_out(gain=1)
master.out1 -> spk.left; master.out2 -> spk.right`

const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: glass tide', ops: low.ops }) as any
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
// the whole piece through the Rust engine's realtime plan, block by block (a batch render keeps every part's whole
// output: 185 s × ~40 audio-rate outputs ran the host out of memory), then each layer alone before the master (stems)
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
const outDir = process.argv[3] ?? join(process.argv[2] ?? 'trial-glass-tide', 'sound')
mkdirSync(outDir, { recursive: true })
const t0 = performance.now()
const mixW = await s.exportWav({ bits: 32 }) as any
if (!mixW.ok) { console.log(mixW.message); process.exit(1) }
writeFileSync(join(outDir, 'Glass Tide - mix.wav'), mixW.bytes)
const report: Record<string, unknown> = { mix_s: +((performance.now() - t0) / 1000).toFixed(1), engine: (s as any).lastAudioEngine, problems: mixW.problems }
for (const layer of process.env.STEMS === '0' ? [] : ['bedsp', 'dustsp', 'bodysp', 'pulsesp', 'swellsp']) {
  const h1 = s.store.current.head
  const low1 = lowerAct(s.store.current.content, s.store.registry, `${layer}.out1 -> spk.left\n${layer}.out2 -> spk.right`)
  if (!low1.ok) { console.log(JSON.stringify(low1.errors)); process.exit(1) }
  const c1 = s.commit({ commandId: 'stem-' + layer, expectedRevision: h1.revision, expectedHash: h1.hash, origin: 'human', label: 'stem ' + layer, ops: low1.ops }) as any
  if (!c1.ok) { console.log(JSON.stringify(c1)); process.exit(1) }
  const w = await s.exportWav({ bits: 32 }) as any
  writeFileSync(join(outDir, `Glass Tide - stem ${layer.replace('sp', '')}.wav`), w.bytes)
  s.undo('human')
}
console.log(JSON.stringify(report, null, 1))
console.log('ok', s.store.current.head.hash)
s.close()
