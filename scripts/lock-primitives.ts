/** Re-lock native primitive kernel sources: `node scripts/lock-primitives.ts [--bump name...]`. */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { kernelSource, PRIMITIVE_DEFS } from '../src/core/primitives.ts'

const path = new URL('../src/core/primitives.lock.json', import.meta.url)
const old: Record<string, { version: string; sha256: string }> = JSON.parse(readFileSync(path, 'utf8'))
const out: typeof old = {}
for (const d of PRIMITIVE_DEFS) {
  const sha256 = createHash('sha256').update(kernelSource(d)).digest('hex')
  const prev = old[d.name]
  let version = prev?.version ?? '0.1.0'
  if (prev && prev.sha256 !== sha256) {
    const [a, b, c] = version.split('.').map(Number)
    version = `${a}.${b}.${(c ?? 0) + 1}`
    console.log(`${d.name}: kernel changed -> ${version}`)
  }
  out[d.name] = { version, sha256 }
}
writeFileSync(path, JSON.stringify(out, null, 1) + '\n')
