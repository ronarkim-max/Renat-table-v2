/** RFC 8785: official vectors, ES6 number file (optional), strict parsing — TypeScript side. */
import assert from 'node:assert/strict'
import { createReadStream, readdirSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { canonical, parseStrict } from '../src/core/jcs.ts'

const VEC = new URL('../contracts/lce-01/vectors/rfc8785/', import.meta.url)

test('official RFC 8785 vectors', () => {
  const names = readdirSync(VEC).filter(f => f.endsWith('.input.json')).map(f => f.slice(0, -'.input.json'.length))
  assert.ok(names.length >= 6)
  for (const n of names) {
    const out = canonical(parseStrict(readFileSync(new URL(`${n}.input.json`, VEC), 'utf8')))
    assert.equal(out, readFileSync(new URL(`${n}.output.json`, VEC), 'utf8').replace(/\n$/, ''), n)
  }
})

test('strict parse rejects duplicates, lone surrogates and non-finite numbers; matches JSON.parse otherwise', () => {
  for (const bad of ['{"a":1,"a":2}', '{"a":{"b":1,"b":1}}', '["\\ud800"]', '{"\\udc00":1}', '[NaN]', '[1e400]', '[01]', '{"a":1,}', '[1] 2', '"\u0001"']) {
    assert.throws(() => parseStrict(bad), SyntaxError, bad)
  }
  for (const ok of ['{"a":[1,2,{"b":null}],"c":"\\u20ac\\n","d":-0.5e-3,"e":true}', '[]', '{}', '"x"', ' 0 ', '{"__proto__":1}']) {
    assert.deepEqual(parseStrict(ok), JSON.parse(ok), ok)
  }
  assert.equal(canonical(parseStrict('{"\\ud83d\\ude02":1,"\\u20ac":2}')), '{"€":2,"😂":1}')
})

test('ES6 number file (set RENAT_JCS_NUMBERS)', { skip: !process.env.RENAT_JCS_NUMBERS }, async () => {
  const buf = new DataView(new ArrayBuffer(8))
  let n = 0
  for await (const line of createInterface({ input: createReadStream(process.env.RENAT_JCS_NUMBERS!) })) {
    const [h, want] = line.split(',')
    buf.setBigUint64(0, BigInt('0x' + h))
    const v = buf.getFloat64(0)
    if (!Number.isFinite(v)) continue
    assert.equal(canonical(v), want, h)
    n++
  }
  assert.ok(n > 0)
})
