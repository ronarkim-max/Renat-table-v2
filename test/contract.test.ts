/** Cross-language contract parity: Table (TypeScript) vs the shared Python tool, on the same inputs. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { ARCHIVE } from '../src/core/primitives-archive/index.ts'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { resolveParams } from '../src/core/contract.ts'
import { canonical } from '../src/core/jcs.ts'
import { kernelSource, manifestHash, PRIMITIVE_DEFS, primitives } from '../src/core/primitives.ts'
import { CONFORMANCE_TOOL } from '../src/core/registry.ts'
import { FIXTURES, py } from './helpers.ts'

const TOOL_DIR = join(CONFORMANCE_TOOL, '..')

test('JCS canonical bytes match the shared tool on random documents', () => {
  let seed = 42
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)
  const val = (d: number): unknown => {
    const k = rnd()
    if (d > 3 || k < 0.35) {
      const r = rnd()
      return r < 0.2 ? rnd() * 10 ** Math.floor(rnd() * 60 - 30) : r < 0.4 ? -Math.floor(rnd() * 1e6) : r < 0.5 ? 'é"\\\n\u0001한글' + rnd() : r < 0.6 ? null : r < 0.7 ? true : 1e21 * rnd()
    }
    if (k < 0.6) return Array.from({ length: Math.floor(rnd() * 4) }, () => val(d + 1))
    return Object.fromEntries(Array.from({ length: Math.floor(rnd() * 5) }, (_, i) => [['b', 'a', 'Z', '가', 'aa', `k${i}`][i % 6]! + i, val(d + 1)]))
  }
  const docs = Array.from({ length: 300 }, () => val(0))
  const ts = docs.map(canonical)
  const pyOut = JSON.parse(py(`import sys,json; sys.path.insert(0, ${JSON.stringify(TOOL_DIR)}); import lce_conformance as c
docs=json.load(sys.stdin); print(json.dumps([c.canonical(d) for d in docs]))`, JSON.stringify(docs)))
  assert.deepEqual(ts, pyOut)
})

test('module.hash of every shared fixture recomputes identically in TypeScript', () => {
  for (const d of readdirSync(FIXTURES)) {
    const man = JSON.parse(readFileSync(join(FIXTURES, d, 'module.json'), 'utf8'))
    assert.equal(manifestHash(man), man.module.hash, d)
  }
})

test('parameter resolution matches resolve_params, including rejections', () => {
  const man = JSON.parse(readFileSync(join(FIXTURES, 'damped_spring', 'module.json'), 'utf8'))
  const cases = [{}, { mass: 2 }, { mass: 0 }, { stiffness: -1 }, { nope: 1 }, { mass: 'x' }, { x0: 1e9 }, { damping: true }]
  const pyRes = JSON.parse(py(`import sys,json; sys.path.insert(0, ${JSON.stringify(TOOL_DIR)}); import lce_conformance as c
man=json.load(open(${JSON.stringify(join(FIXTURES, 'damped_spring', 'module.json'))}))
out=[]
for g in json.load(sys.stdin):
    try: out.append({"ok": c.resolve_params(man, g)})
    except c.LCEError as e: out.append({"err": True})
print(json.dumps(out))`, JSON.stringify(cases)))
  cases.forEach((g, i) => {
    let ts: any
    try { ts = { ok: resolveParams(man, g) } } catch { ts = { err: true } }
    assert.deepEqual(ts, pyRes[i], JSON.stringify(g))
  })
})

test('native primitive pins: lock matches kernel text and manifests self-verify', () => {
  const lock = JSON.parse(readFileSync(new URL('../src/core/primitives.lock.json', import.meta.url), 'utf8'))
  for (const d of PRIMITIVE_DEFS) {
    const sha = createHash('sha256').update(kernelSource(d)).digest('hex')
    assert.equal(lock[d.name]?.sha256, sha, `${d.name} changed without scripts/lock-primitives.ts (new pin)`)
  }
  for (const p of primitives()) {
    assert.equal(manifestHash(p.manifest), p.manifest.module.hash)
    assert.equal(p.manifest.lce, '01-draft.2')
  }
  // archived versions: the kept source still hashes to its pin, the kept manifest to its module.hash
  for (const a of ARCHIVE) {
    assert.equal(createHash('sha256').update(a.source.replace(/\r\n/g, '\n')).digest('hex'), a.manifest.source.files[0]!.sha256, `${a.manifest.module.id}@${a.manifest.module.version} source`)
    assert.equal(manifestHash(a.manifest), a.manifest.module.hash, `${a.manifest.module.id}@${a.manifest.module.version} manifest`)
  }
})
