import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FfPacer } from '../src/core/ffpace.ts'

const period = (128 / 48000) * 1000
/** callbacks until `need` blocks are fast-forwarded with this cost model; overruns counted */
function run(play: number, perBlock: number, need: number, start = true, p = new FfPacer()) {
  if (start) p.start()
  let done = 0, calls = 0, over = 0, busy = 0
  while (done < need && calls < 1e6) {
    const b = p.blocks(), ms = play + b * perBlock
    if (ms > period) over++
    busy += ms; done += b; calls++
    p.after(Math.floor(ms), period) // the worklet's clock: Date.now, 1 ms steps
  }
  return { calls, over, share: busy / (calls * period), p }
}

test('light work: the rate grows, the seek takes far fewer callbacks than blocks, no overrun', () => {
  const r = run(0.15, 0.1, 2250) // 16 voices, 6 s target
  assert.equal(r.over, 0)
  assert.ok(r.calls < 2250 / 3, `${r.calls} callbacks`)
  assert.ok(r.p.rate > 2)
})

test('heavy work (play 40 % of the callback, a block as costly as playing): never overruns, still arrives', () => {
  const r = run(1.07, 1.07, 2250) // 64 voices
  assert.equal(r.over, 0, 'a fast-forward never pushes a callback past its period')
  assert.ok(r.calls < 1e6, 'arrives')
  assert.ok(r.p.rate <= 1)
})

test('a rate below 1 runs whole blocks on some callbacks only; credit carries over', () => {
  const p = new FfPacer(); p.rate = 0.25
  let b = 0
  for (let i = 0; i < 100; i++) b += p.blocks()
  assert.equal(b, 25)
})

test('one overrun halves the rate at once; a new fast-forward starts from half the last rate', () => {
  const p = new FfPacer(); p.rate = 8
  p.after(period + 1, period)
  assert.equal(p.rate, 4)
  p.start(); assert.equal(p.rate, 2)
  p.rate = 0.6; p.start(); assert.equal(p.rate, 0.5, 'never below 0.5 at the start')
})
