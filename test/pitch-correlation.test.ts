import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pitchAt, signalFeatures } from '../src/core/features.ts'
import { pitchCorrelations } from '../src/core/pitch-correlation.ts'

test('linear autocorrelation through the last requested lag, including offset and padding boundaries', () => {
  for (const n of [1535, 1536, 1537]) {
    const a = 17, last = 512
    const v = Float64Array.from({ length: a + n + 3 }, (_, i) => .15 + Math.sin(.21 * i) + .3 * Math.sin(.099 * i))
    v[a] = 11; v[a + n - 1] = -7
    v[a - 1] = v[a + n] = 1e10 // neighbours outside the observed slice
    const mean = v.subarray(a, a + n).reduce((s, x) => s + x, 0) / n
    const got = pitchCorrelations(v, a, n, mean, last)
    assert.equal(got.length, last + 1)
    for (let lag = 0; lag <= last; lag++) {
      let sum = 0
      for (let i = a; i < a + n - lag; i++) sum += (v[i]! - mean) * (v[i + lag]! - mean)
      assert.ok(Math.abs(got[lag]! - sum / (n - lag)) < 1e-12, String(lag))
    }
  }
})

test('pitch retains direct interpolation and does not mutate the measured signal', () => {
  const rate = 48000, n = 7200
  const v = Float64Array.from({ length: n + 1 }, (_, i) => Math.sin(2 * Math.PI * 220 * i / rate))
  const copy = v.slice()
  const result = pitchAt(v, rate, 0, n)
  assert.ok(result)
  // The first strong peak here is at 218 samples. Re-evaluate locally.
  const mean = v.subarray(0, n).reduce((s, x) => s + x, 0) / n
  function ac(lag: number) {
    let sum = 0
    for (let i = 0; i < n - lag; i++) sum += (v[i]! - mean) * (v[i + lag]! - mean)
    return sum / (n - lag)
  }
  const l = ac(217), m = ac(218), r = ac(219)
  assert.deepEqual(result, { hz: rate / (218 + .5 * (l - r) / (l - 2 * m + r)), clarity: m / ac(0) })
  assert.equal(signalFeatures(v, rate).pitch_hz, result.hz)
  assert.deepEqual(v, copy)
  assert.equal(pitchAt(v.fill(.2), rate, 0, n), null)
  assert.equal(pitchAt(v, rate, 0, 4), null)
})

test('odd and even interleaving, Nyquist, tiny windows and independent channel signs', () => {
  for (const n of [4, 5, 7, 13, 42, 43, 341, 342, 4095, 4096]) {
    const last = n >> 1
    const v = Float64Array.from({ length: n + 1 }, (_, i) => (i % 2 ? 2 : -1) + Math.sin(i * .3))
    v[n] = 1e12
    const got = pitchCorrelations(v, 0, n, .25, last)
    for (let lag = 0; lag <= last; lag++) {
      let s = 0
      for (let j = lag; j < n; j++) s += (v[j]! - .25) * (v[j-lag]! - .25)
      assert.ok(Math.abs(got[lag]! - s / (n - lag)) < 1e-11)
    }
  }
})

test('a monotone ramp has no qualifying peak after the excluded first lag', () => {
  const v = Float64Array.from({ length: 7201 }, (_, i) => i / 7200)
  assert.equal(pitchAt(v, 48000, 0, 7200), null)
})
