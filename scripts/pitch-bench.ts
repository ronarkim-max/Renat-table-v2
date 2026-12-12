/** node scripts/pitch-bench.ts /path/to/clean/reference/worktree [cases] */
import assert from 'node:assert/strict'
import { join, resolve, sep } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { pitchAt } from '../src/core/features.ts'

const base = process.argv[2]
if (!base) throw new Error('supply the original Table worktree as the first argument')
const { pitchAt: direct } = await import(pathToFileURL(resolve(base, 'src/core/features.ts')).href)
assert.notEqual(direct, pitchAt, 'the reference must be a separate checkout')
const cases = Number(process.argv[3] ?? 256)
let state = 47381
const random = () => (state = Math.imul(1664525, state) + 1013904223 >>> 0) / 4294967296
const times = (a: number[]) => {
  a.sort((x, y) => x - y)
  return [0.5, 0.95].map(p => Number(a[Math.floor(a.length * p)]!.toFixed(4)))
}

for (const rate of [8000, 22050, 44100, 48000, 96000]) {
  const n = Math.round(.15 * rate)
  const v = Float64Array.from({ length: n + 1 }, (_, i) => Math.sin(2 * Math.PI * 220 * i / rate))
  const before: number[] = [], after: number[] = []
  const pair = [[direct, before], [pitchAt, after]] as const
  for (let i = 0; i < 39; i++) {
    for (const [fn, values] of i % 2 ? [...pair].reverse() : pair) {
      const t = performance.now()
      const result = fn(v, rate, 0, n)
      const elapsed = performance.now() - t
      assert.ok(result && Math.abs(result.hz - 220) < 1)
      if (i >= 8) values.push(elapsed)
    }
  }
  console.log(JSON.stringify({ rate, samples: n, direct_ms_p50_p95: times(before), candidate_ms_p50_p95: times(after) }))
}

let detected = 0
for (let i = 0; i < cases; i++) {
  const rate = [8000, 16000, 22050, 44100, 48000, 88200, 96000][i % 7]!
  const n = Math.round(rate * (.02 + random() * .14))
  const start = Math.floor(random() * 100)
  const f = 10 * 2 ** (random() * 9), g = 10 * 2 ** (random() * 9)
  const v = Float64Array.from({ length: start + n + 1 }, (_, j) => {
    const t = 2 * Math.PI * j / rate
    switch (i % 9) {
      case 0: return Math.sin(f * t)
      case 1: return Math.sin(f * t) + .8 * Math.sin(g * t)
      case 2: return Math.cos(f * t + g * t * t) * Math.exp(-3 * t)
      case 3: return Math.sign(Math.sin(t * f))
      case 4: return random() - .5
      case 5: return j % 73 === 0 ? 1 : 0
      case 6: return 2 + 1e-6 * Math.sin(f * t)
      case 7: return j / n
      default: return .1 * random() + Math.cos(f * t)
    }
  })
  const got = pitchAt(v, rate, start, n)
  assert.deepEqual(got, direct(v, rate, start, n), JSON.stringify({ i, rate, n, f, g }))
  if (got) detected++
}
console.log(JSON.stringify({ paired: cases, detected, no_pitch: cases - detected }))

// Compare the actual model-facing digest and a warm, repeated probe.
async function makeProbe(root: URL) {
  const { Session } = await import(new URL('src/host/session.ts', root).href)
  const { lowerAct } = await import(new URL('src/core/act.ts', root).href)
  const dir = mkdtempSync(join(tmpdir(), 'table-pitch-'))
  const session = Session.create(dir, 'pitch')
  const h = session.store.current.head
  const r = lowerAct(session.store.current.content, session.store.registry, `clock rate=200 duration=2 audio=48000
tone = oscillator(freq=220, amp=0.8, shape=saw) @audio
lp = filter(freq=1200) @audio
tone -> lp.in`)
  assert.ok(r.ok, JSON.stringify(r))
  assert.ok(session.commit({ commandId: 'pitch', expectedRevision: h.revision, expectedHash: h.hash,
    origin: 'human', label: 'pitch', ops: r.ops }).ok)
  const head = session.store.current.head
  return {
    run: async () => {
      const start = performance.now()
      const answer = await session.probe('lp', undefined, 8)
      const elapsed = performance.now() - start
      assert.ok(answer.ok, JSON.stringify(answer))
      assert.deepEqual(session.store.current.head, head)
      return { answer, elapsed }
    },
    close: () => { session.close(); rmSync(dir, { recursive: true, force: true }) }
  }
}
const baseline = await makeProbe(pathToFileURL(resolve(base) + sep))
const candidate = await makeProbe(new URL('../', import.meta.url))
try {
  const before: number[] = [], after: number[] = []
  for (let i = 0; i < 14; i++) {
    const [a, b] = i % 2 ? [await baseline.run(), await candidate.run()] : [await candidate.run(), await baseline.run()]
    assert.deepEqual(a.answer, b.answer)
    if (i >= 3) {
      before.push(i % 2 ? a.elapsed : b.elapsed)
      after.push(i % 2 ? b.elapsed : a.elapsed)
    }
  }
  console.log(JSON.stringify({ probe: '48kHz filtered saw, 8 segments', direct_ms_p50_p95: times(before), candidate_ms_p50_p95: times(after) }))
} finally {
  baseline.close(); candidate.close()
}
