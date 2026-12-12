/**
 * Objective measures of a work's speaker output (no listening): loudness (ITU-R BS.1770 K-weighting, gated
 * integrated LUFS), sample peak and true peak (4× oversampled, dBTP), samples at or over full scale, DC offset,
 * left/right correlation, and the share of 400 ms blocks below -70 LUFS (silence). Measures, not judgements:
 * a person still listens.
 *   node scripts/sound-quality.ts <work dir> [<work dir> ...]
 */
import { Session } from '../src/host/session.ts'

import { measure } from '../src/core/loudness.ts'

const out: Record<string, unknown> = {}
if (process.argv[2] === '--self-test') {
  // BS.1770: a 1 kHz sine at -20 dBFS peak in both channels reads -20 LUFS (±0.1); its true peak is its peak
  const fs = 48000, x = Float64Array.from({ length: fs * 3 }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 1000 * i) / fs))
  const m = measure(x, x, fs)
  console.log(JSON.stringify(m)); process.exit(Math.abs(m.integrated_lufs! + 20) < 0.1 && Math.abs(m.true_peak_dbtp! + 20) < 0.05 ? 0 : 1)
}
for (const dir of process.argv.slice(2)) {
  const s = Session.open(dir)
  try { const a = await s.completeAudio(); out[dir] = measure(a.left, a.right, a.rate) } catch (e) { out[dir] = { error: (e as Error).message } } finally { s.close() }
}
console.log(JSON.stringify(out, null, 1))
