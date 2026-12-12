import { test } from 'node:test'
import assert from 'node:assert/strict'
import { measure } from '../src/core/loudness.ts'

// Independent direct interpolation with the original order and edge limits.
function direct(channels: Float64Array[]) {
  let peak = 0
  for (const x of channels) {
    for (const v of x) peak = Math.max(peak,Math.abs(v))
    for (let i=48; i<x.length-48; i++) for (let p=1; p<4; p++) {
      let v = 0
      for (let k=-23;k<=24;k++) {
        const t = k - p/4
        v += x[i+k]! * (Math.sin(Math.PI*t)/(Math.PI*t)) * (0.5 + 0.5*Math.cos(Math.PI*t/24))
      }
      peak = Math.max(peak,Math.abs(v))
    }
  }
  return peak > 0 ? +(20*Math.log10(peak)).toFixed(2) : null
}

test('true peak agrees with direct interpolation on small windows, transients, uncorrelated channels and high tones', () => {
  let seed = 645
  const random = () => (seed = (Math.imul(1664525,seed)+1013904223)>>>0) / 4294967296 - 0.5
  let over = 0
  for (const length of [1, 47, 48, 95, 96, 97, 98, 193, 255, 512, 1025]) {
    for (let j=0;j<8;j++) {
      const a = new Float64Array(length), b = new Float64Array(length)
      if (j === 1) a[0] = -1
      if (j === 2) b[length-1] = 0.99
      if (j === 3) b[Math.floor(length/2)] = 0.43
      if (j === 4) for (let i=0;i<length;i++) a[i] = 0.98*Math.sin((i+0.5)*Math.PI/2)
      if (j > 4) for (let i=0;i<length;i++) { a[i] = random(); b[i] = 1.2*random() }
      const r = measure(a,b,j%2 ? 44100 : 48000)
      assert.equal(r.true_peak_dbtp,direct([a,b]))
      if (r.true_peak_dbtp !== null && r.sample_peak_dbfs !== null && r.true_peak_dbtp>r.sample_peak_dbfs) over++
    }
  }
  assert.ok(over>0,'the comparison includes intersample peaks')
})
