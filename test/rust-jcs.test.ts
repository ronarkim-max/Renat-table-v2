/**
 * The Rust work core's canonical JSON (rust/renat-core) = the TypeScript one (src/core/jcs.ts), byte for
 * byte and hash for hash: random doubles from bit patterns, strings across the Unicode planes (names
 * sorted by UTF-16 units), the official vectors, the strict parse's refusals, and the head hash of every
 * work the store fuzz builds. Skipped when the Rust engine is not built (npm run check builds it).
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { canonical, parseStrict } from '../src/core/jcs.ts'
import { contentHash } from '../src/core/document.ts'
import { WorkStore } from '../src/core/store.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { fuzzOps } from './fuzz-graphs.ts'
import { cmd, tmp } from './helpers.ts'

test('Rust canonical JSON = TypeScript: numbers, strings, vectors, refusals, work hashes', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const eng = RustEngine.find()!
  t.after(() => eng.close())
  const both = async (texts: string[]) => {
    const r = (await eng.request({ cmd: 'jcs', texts })).results as ({ canonical: string; sha256: string } | { error: string })[]
    return texts.map((text, i) => {
      let ts: string | null = null
      try { ts = canonical(parseStrict(text)) } catch { ts = null }
      return { text, ts, rust: r[i]! }
    })
  }
  const agree = (rows: Awaited<ReturnType<typeof both>>, what: string) => {
    for (const { text, ts, rust } of rows) {
      if (ts === null) { assert.ok('error' in rust, `${what}: TypeScript refuses ${text.slice(0, 80)}, Rust accepted`); continue }
      assert.ok(!('error' in rust), `${what}: Rust refused ${text.slice(0, 80)}: ${(rust as any).error}`)
      assert.equal(rust.canonical, ts, `${what}: ${text.slice(0, 120)}`)
      assert.equal(rust.sha256, createHash('sha256').update(ts).digest('hex'))
    }
  }
  // 1. numbers: doubles from random bit patterns (every exponent), plus the edges of the ES layout rules
  let x = 0x9e3779b97f4a7c15n
  const rnd = () => { x ^= x << 13n; x &= (1n << 64n) - 1n; x ^= x >> 7n; x ^= x << 17n; x &= (1n << 64n) - 1n; return x }
  const dv = new DataView(new ArrayBuffer(8)), nums: number[] = []
  while (nums.length < 30000) { dv.setBigUint64(0, rnd()); const v = dv.getFloat64(0); if (Number.isFinite(v)) nums.push(v) }
  for (let e = -330; e <= 310; e++) for (const m of [1, 1.5, 9.999999999999999, 123456789]) nums.push(m * 10 ** e)
  const numTexts: string[] = []
  for (let i = 0; i < nums.length; i += 500) numTexts.push(JSON.stringify(nums.slice(i, i + 500).filter(Number.isFinite)))
  agree(await both(numTexts), 'numbers')
  // 2. strings: controls, quotes, BMP, astral; names that sort differently by code point and by UTF-16 unit
  const pool = ['\u0000', '\u0007', '\b', '\t', '\n', '\u001f', '"', '\\', '/', 'a', 'Z', 'é', '€', ' ', '￿', '😂', '𝄞', '', '가', ' ']
  const strTexts: string[] = []
  for (let i = 0; i < 300; i++) {
    const o: Record<string, unknown> = {}
    for (let k = 0; k < 6; k++) { let s = ''; const n = Number(rnd() % 7n); for (let j = 0; j < n; j++) s += pool[Number(rnd() % BigInt(pool.length))]; o[s] = [s, Number(rnd() % 1000n) / 7, null, true] }
    strTexts.push(JSON.stringify(o))
  }
  strTexts.push('{"\\ue000":1,"😂":2}') // U+E000 > U+D83D by code unit: sorts after the emoji's high surrogate? no: 0xE000 > 0xD83D
  agree(await both(strTexts), 'strings')
  // 3. official vectors and refusals
  const VEC = new URL('../contracts/lce-01/vectors/rfc8785/', import.meta.url)
  agree(await both(readdirSync(VEC).filter(f => f.endsWith('.input.json')).map(f => readFileSync(new URL(f, VEC), 'utf8'))), 'vectors')
  const bad = ['{"a":1,"a":2}', '{"a":{"b":1,"b":1}}', '["\\ud800"]', '{"\\udc00":1}', '[NaN]', '[1e400]', '[01]', '{"a":1,}', '[1] 2', '"\u0001"', '[1.]', '[.5]', '[-]', '[1e]', 'tru', '']
  agree(await both(bad), 'refusals')
  // 4. the store's work hashes: every work the fuzz builds, hashed by Rust from its JSON text
  const texts: string[] = [], hashes: string[] = []
  for (let seed = 1; seed <= 40; seed++) {
    const s = WorkStore.create(tmp(t), `j${seed}`)
    const { ops } = fuzzOps(seed, s)
    s.commit(cmd(s, ops))
    texts.push(JSON.stringify(s.current.content)); hashes.push(s.current.head.hash)
    assert.equal(contentHash(s.current.content), s.current.head.hash)
    s.close()
  }
  const r = (await eng.request({ cmd: 'jcs', texts })).results as { sha256: string }[]
  assert.deepEqual(r.map(x => x.sha256), hashes, 'Rust hashes every work as the store does')
})
