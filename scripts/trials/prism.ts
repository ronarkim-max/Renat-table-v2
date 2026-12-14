/**
 * Prism — a work of sound alone for headphones (V2-IMPL-65), 64 s. One struck string, split by a law: a spectral field
 * hears it and sends every band of it to its own place around the head (spatial spectra: the measured ears per bin),
 * the places turning slowly; the same law stretches the spectrum inharmonically as the piece goes on (frequency law:
 * bin k → k^(1 + 0.06·s3)) and lets the field hold more of what it heard (s1) — the string's partials drift apart in
 * pitch and in space, a chord of places. A time lens plays the string's own past an octave down under it.
 *   node scripts/trials/prism.ts <dir> <sound folder>      STEMS=0: the mix only
 */
import { Session } from '../../src/host/session.ts'
import { H, MASTER, Q, SPACE, commitPiece, exportSound, mixLines } from './sound-kit.ts'

const DUR = 64
const s = Session.create(process.argv[2] ?? 'trial-prism', 'prism', 'Prism')
// strums: irregular, sparser at the ends; notes over a fourth-stacked set
const STRUM = `${H}
steps = t * 1.6; st = int(steps); ph = steps - st;
on = (hash(st * 5) < 0.55 + 0.3 * ss(10, 30, t) - 0.6 * ss(50, 60, t)) * (ph < 0.02);
note = waveform{0, 5, 10, 15, 3, 8}, int(hash(st * 9) * 6) : rdtable;
process = on, note;`
// the law's controls: s1 how much the field holds, s2 how far the places spread (s3, how far the spectrum stretches: ctl2)
const CTL = `${H}
process = 0.6 + 0.37 * ss(8, 40, t) - 0.3 * ss(56, 63, t), 0.3 + 0.7 * ss(4, 24, t);`
// bin k is p.z·2048; the place of a band: a slow turn, different for every band (golden-ratio spaced)
const LAW = [
  'vec3(',
  '  max(p.x * 1.5, r.x * s1),',
  '  s2 * sin(6.2832 * (p.z * 2048.0 * 0.618034 + 0.05 * t)),',
  '  s3 * (pow(p.z * 2048.0 + 1.0, 1.06) - p.z * 2048.0 - 1.0))',
].join(' ')
const FORM = {
  prism: 'ss(0, 3, t) * (1 - ss(60, 64, t))',
  dry: 'ss(0, 1, t) * (1 - 0.6 * ss(20, 40, t)) * (1 - ss(58, 63, t))',
  past: 'ss(16, 28, t) * (1 - ss(56, 63, t))',
}
const PIECE = `title "Prism"
clock rate=100 duration=${DUR} audio=48000
strum = faust(code=${Q(STRUM)})
str = resonator(model=inharmonic_string, polyphony=4, tonic=40, structure=0.35, brightness=0.7, damping=0.75, position=0.25)
strum.out1 -> str.strum; strum.out2 -> str.note
ctl = faust(code=${Q(CTL)})
ctl2 = faust(code=${Q(`${H}\nprocess = ss(20, 52, t) * (1 - 0.5 * ss(56, 63, t)), 0;`)})
prism = spectral_field(law=${Q(LAW)}, size=4096, frequency=law, space=binaural)
str.out -> prism.in1; ctl.out1 -> prism.s1; ctl.out2 -> prism.s2; ctl2.out1 -> prism.s3
prismsp = faust(code=${Q(`${H}\nvca = ${FORM.prism} : si.smooth(0.9995);\nprocess = *(vca * 0.5), *(vca * 0.5);`)})
prism.out -> prismsp.in1; prism.aux -> prismsp.in2
drysp = faust(code=${Q(SPACE(0.3, 1.8, 0.2, 150, 14000, 0.3, 0.6, FORM.dry))})
str.out -> drysp.in1; str.aux -> drysp.in2
past = time_lens(rate=0.5, pitch=-12, memory_s=64)
str.out -> past.in1; str.aux -> past.in2
pastsp = faust(code=${Q(SPACE(0.5, 2.6, 0.1, 60, 6000, 0.5, 0.35, FORM.past, false))})
past.out1 -> pastsp.in1; past.out2 -> pastsp.in2
master = faust(code=${Q(MASTER(1.4, -18))})
${mixLines(['prismsp', 'drysp', 'pastsp'])}
spk = audio_out(gain=1)
master.out1 -> spk.left; master.out2 -> spk.right`

await commitPiece(s, PIECE, 'act: prism')
const rep = await exportSound(s, process.argv[3] ?? 'prism-sound', 'Prism', ['prismsp', 'drysp', 'pastsp'])
console.log(JSON.stringify(rep))
s.close()
