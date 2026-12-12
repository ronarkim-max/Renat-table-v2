/** node --expose-gc scripts/pitch-memory.ts <PR8 checkout>
 * ArrayBuffer deltas are sampled around a synchronous call, not peak RSS.
 */
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pitchAt } from '../src/core/features.ts'

if (!process.argv[2] || !global.gc) throw new Error('use --expose-gc and pass a separate PR8 checkout')
const { pitchAt: previous } = await import(pathToFileURL(resolve(process.argv[2], 'src/core/features.ts')).href)
assert.notEqual(previous, pitchAt)
for (const [rate, n, ramp] of [[48000, 7200, false], [96000, 14400, false], [48000, 7200, true],
  [48000, 180000, false]] as const) {
  const v = Float64Array.from({ length: n + 1 }, (_, i) => ramp ? i / n : Math.sin(2 * Math.PI * 220 * i / rate))
  const methods = [previous, pitchAt]
  const expected = previous(v, rate, 0, n)
  const results = methods.map(() => ({ buffers: [] as number[], ms: [] as number[] }))
  for (let run = 0; run < 16; run++) {
    for (const i of run % 2 ? [0, 1] : [1, 0]) {
      const fn = methods[i]!
      global.gc()
      await new Promise(resolve => setTimeout(resolve, 5))
      const before = process.memoryUsage().arrayBuffers
      const start = performance.now()
      const value = fn(v, rate, 0, n)
      const elapsed = performance.now() - start
      const delta = process.memoryUsage().arrayBuffers - before
      assert.deepEqual(value, expected)
      if (run < 5) continue
      results[i]!.buffers.push(delta)
      results[i]!.ms.push(elapsed)
    }
  }
  const fft = 2 ** Math.ceil(Math.log2(n + Math.min(Math.round(rate / 20), Math.floor(n / 2))))
  const median = (x: number[]) => x.sort((a, b) => a-b)[Math.floor(x.length / 2)]!
  console.log(JSON.stringify({ rate, n, ramp, fft, previous_then_candidate: results.map(({ buffers, ms }, i) => ({
    arrayBufferDeltaMedian: median(buffers), msMedian: +median(ms).toFixed(4),
    radix2Butterflies: (fft >> i) * (Math.log2(fft) - i)
  })) }))
}
