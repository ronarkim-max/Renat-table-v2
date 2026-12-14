/**
 * Turing Static — a work of sound alone (V2-IMPL-58), 96 s: glitch, complex rhythm and micro-sound, its timbre grown
 * rather than chosen. Algorithms meet at the level of signals and state, not as a rack of instruments:
 *  - one clock in Faust: two Euclidean rhythms (5 in 13, 3 in 8) on a tempo that breathes (its integral written out,
 *    so the grid never drifts), ratchet rolls that accelerate inside a step (½, ¾, ⅞, 15/16);
 *  - a feedback phase-modulation network (Faust) whose pitch, ratio, decay and sample-rate crush are new at every hit,
 *    its self-feedback rising through the piece into chaos;
 *  - Plaits' hi-hat, bass drum and particles (micro-sound), every hit's timbre from the same hash as its time;
 *  - erode: a spectral field running Gray–Scott reaction–diffusion over frequency, fed by the percussion's spectrum —
 *    Turing patterns grow in the spectrum while the rhythm feeds them, and are heard;
 *  - hold: a spectral field that freezes what it hears at gated moments and lets the frozen spectrum drift upward.
 * Form: I grains alone, the field's ghost (0–12 s); II hats and FM rolls, the patterns grow (12–40); III the kick, the
 * freezes, the tempo bending hardest (40–70); IV the rhythm dissolves into the grown spectrum (70–86); V a last burst,
 * cut at 90 s, the grown spectrum ringing out (86–96).
 *   node scripts/trials/turing-static.ts <dir> <sound folder>      STEMS=0: the mix only
 */
import { Session } from '../../src/host/session.ts'
import { H, MASTER, Q, SPACE, commitPiece, exportSound, mixLines } from './sound-kit.ts'

const DUR = 96
const s = Session.create(process.argv[2] ?? 'trial-turing-static', 'turing-static', 'Turing Static')

// the clock: 16ths at 112 BPM × (1 + 0.22 sin(ωt)); steps = base·(t + 0.22(1 − cos ωt)/ω)
const CLOCK = `${H}
w = 2 * ma.PI * 0.11;
steps = 112 / 60 * 4 * (t + 0.22 * (1 - cos(w * t)) / w);
st = int(steps); ph = steps - st;
d = 0.015;
at(x) = (ph >= x) & (ph < x + d);
rolls(p) = at(0) | ((hash(st * 13 + 7) < p) & (at(0.5) | at(0.75) | at(0.875) | at(0.9375)));`
const FORM = {
  grains: 'ss(0, 6, t) * (1 - 0.6 * ss(14, 22, t)) + 0.5 * ss(70, 78, t) * (1 - ss(86, 88, t))',
  hats: 'ss(12, 16, t) * (1 - ss(70, 74, t)) + ss(86, 86.2, t) * (1 - ss(90, 90.05, t))',
  fm: 'ss(16, 24, t) * (1 - ss(72, 80, t)) + ss(86, 86.2, t) * (1 - ss(90, 90.05, t))',
  kick: 'ss(40, 40.5, t) * (1 - ss(68, 72, t)) + ss(86, 86.2, t) * (1 - ss(90, 90.05, t))',
  erode: 'ss(2, 30, t) * (1 + 1.2 * ss(68, 76, t) * (1 - ss(86, 87, t)) + 0.8 * ss(90, 90.3, t)) * (1 - ss(93.3, 95.8, t))',
  hold: 'ss(42, 46, t) * (1 - ss(84, 86, t))',
}
// triggers: A (hats, FM) 5 in 13 with rolls growing; B (kick) 3 in 8 at the bar's own phase
const TRIG = `${CLOCK}
a = ((st * 5) % 13 < 5) & (hash(st * 17) < 0.35 + 0.6 * ss(20, 60, t) - 0.9 * ss(70, 80, t) + ss(86, 86.2, t));
b = ((st * 3) % 8 < 3) & (hash(st * 29 + 5) < 0.9);
process = (a & rolls(0.08 + 0.3 * ss(30, 65, t))) | (ss(86, 86.2, t) * at(0) * (hash(st) < 0.7)), b & at(0);`
// every hat a different metal: harmonics and timbre from the step
const HATCTL = `${CLOCK}
process = hash(st * 3 + 1), 0.3 + 0.7 * hash(st * 5 + 2);`
// the FM network: two operators, the modulator fed back by the output (feedback rising to chaos), new at every hit:
// pitch, ratio, decay, sample-rate and bit crush
const FMNET = `${CLOCK}
op(f, m) = sin(2 * ma.PI * os.phasor(1, f) + m);
fb = 0.4 + 2.2 * ss(30, 70, t);
voice(g, spread) = net * e : crush with {
  trig = g > 0.5;
  hs(x) = ba.sAndH(trig, x);
  f0 = hs(70 + 1400 * pow(hash(st * 7 + 1), 2));
  rr = hs((waveform{1.414, 2.76, 3.5, 0.5, 7.13, 1.0}, int(hash(st * 11) * 6)) : rdtable) * spread;
  dec = hs(0.03 + 0.35 * pow(hash(st * 3 + 9), 3));
  e = en.ar(0.0005, dec, trig);
  idx = hs(1.5 + 5 * hash(st * 23));
  net = (\\(y).(op(f0, idx * e * op(f0 * rr, fb * y)))) ~ _;
  ds = hs(1500 + 30000 * pow(hash(st * 19), 2));
  q = hs(pow(2.0, 3.0 + float(int(9 * hash(st * 31)))));
  crush = ba.downSample(ds) : *(q) : floor : /(q);
};
process(g) = voice(g, 1), voice(g, 1.007);`
// freeze gates: a beat held when its hash says so, for a quarter to two beats; drift amount per hold
const HOLDCTL = `${CLOCK}
beat = int(st / 4);
g = (hash(beat * 41) < 0.2 + 0.25 * ss(50, 70, t)) & (ph + (st % 4) < 1 + 3 * hash(beat * 43));
process = g, 0.05 + 0.5 * hash(beat * 47);`
// erode: Gray–Scott over frequency — u in z, v in x (heard) and, masked by slow spectral noise, in y (heard as aux);
// the percussion's magnitude injects v
const GS = (feed: number, kill: number) => {
  const v = `(r.x + 0.2 * l.x + r.z * r.x * r.x - ${(feed + kill).toFixed(3)} * r.x + 0.08 * p.x)`
  return `vec3(clamp(${v}, 0.0, 2.0), clamp(${v}, 0.0, 2.0) * (0.3 + 0.7 * noise(vec3(p.z * 50.0, t * 0.3, 1.0))), clamp(r.z + 0.4 * l.z - r.z * r.x * r.x + ${feed.toFixed(3)} * (1.0 - r.z), 0.0, 2.0))`
}
const ERODE = GS(0.034, 0.062)
// hold: silent until s1 opens; z remembers what it hears, and while s1 is open it is frozen, drifting up by s2 each
// frame (x takes from the bin below, y from the bin above: the two sides drift apart), and heard
const HOLD = 'vec3(step(0.5, s1) * mix(r.z * 0.998, v.x, s2), step(0.5, s1) * mix(r.z * 0.998, v.y, s2), step(0.5, s1) * mix(r.z * 0.998, v.x, s2) + (1.0 - step(0.5, s1)) * p.x)'
const LEVEL = (f: string) => `${H}\nprocess = ${f}, ${f};`

const PIECE = `title "Turing Static"
clock rate=100 duration=${DUR} audio=48000
trig = faust(code=${Q(TRIG)})
hatctl = faust(code=${Q(HATCTL)})
hats = macro_voice(engine=hi_hat, note=60, decay=0.25, colour=0.6)
trig.out1 -> hats.trigger; hatctl.out1 -> hats.harmonics; hatctl.out2 -> hats.timbre
hatsp = faust(code=${Q(SPACE(0.25, 1.2, 0.3, 300, 16000, 0.8, 1.1, FORM.hats))})
hats.out -> hatsp.in1; hats.aux -> hatsp.in2
fm = faust(code=${Q(FMNET)})
trig.out1 -> fm.in1
fmsp = faust(code=${Q(SPACE(0.3, 1.5, 0.2, 60, 15000, 1.0, 0.28, FORM.fm, false))})
fm.out1 -> fmsp.in1; fm.out2 -> fmsp.in2
kick = macro_voice(engine=bass_drum, note=33, harmonics=0.35, timbre=0.4, morph=0.3, decay=0.5)
trig.out2 -> kick.trigger
kicksp = faust(code=${Q(SPACE(0.08, 0.8, 0.5, 25, 6000, 0.1, 1.0, FORM.kick))})
kick.out -> kicksp.in1; kick.aux -> kicksp.in2
grains = macro_voice(engine=particle, note=84, harmonics=0.7, timbre=0.6, morph=0.45, decay=0.3)
grainsp = faust(code=${Q(SPACE(0.6, 2.5, 0.1, 400, 16000, 0.8, 1.8, FORM.grains))})
grains.out -> grainsp.in1; grains.aux -> grainsp.in2
perc = math(op=add)
hats.out -> perc.a; fm.out1 -> perc.b
feed = math(op=add)
perc -> feed.a; grains.out -> feed.b
erode = spectral_field(law=${Q(ERODE)}, start=${Q('vec3(0.0, 0.0, 1.0)')}, size=2048)
feed -> erode.in1
erodesp = faust(code=${Q(SPACE(0.35, 2.0, 0.1, 80, 16000, 0.8, 0.1, FORM.erode))})
erode.out -> erodesp.in1; erode.aux -> erodesp.in2
holdctl = faust(code=${Q(HOLDCTL)})
hin = math(op=add)
kick.out -> hin.a; fm.out2 -> hin.b
hold = spectral_field(law=${Q(HOLD)}, size=1024)
hin -> hold.in1; hats.out -> hold.in2; holdctl.out1 -> hold.s1; holdctl.out2 -> hold.s2
holdsp = faust(code=${Q(SPACE(0.3, 1.8, 0.2, 60, 16000, 1.0, 0.6, FORM.hold, false))})
hold.out -> holdsp.in1; hold.aux -> holdsp.in2
master = faust(code=${Q(MASTER(1.8, -16))})
${mixLines(['hatsp', 'fmsp', 'kicksp', 'grainsp', 'erodesp', 'holdsp'])}
spk = audio_out(gain=1)
master.out1 -> spk.left; master.out2 -> spk.right`

await commitPiece(s, PIECE, 'act: turing static')
const rep = await exportSound(s, process.argv[3] ?? 'turing-static-sound', 'Turing Static', ['hatsp', 'fmsp', 'kicksp', 'grainsp', 'erodesp', 'holdsp'])
console.log(JSON.stringify(rep))
s.close()
