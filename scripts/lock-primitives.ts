/** Re-lock native primitive kernel sources: `node scripts/lock-primitives.ts [--bump name...]`. */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { kernelSource, PRIMITIVE_DEFS } from '../src/core/primitives.ts'

const path = new URL('../src/core/primitives.lock.json', import.meta.url)
const old: Record<string, { version: string; sha256: string }> = JSON.parse(readFileSync(path, 'utf8'))
const out: typeof old = {}
// --bump name…: a new version without a kernel change (the manifest changed, e.g. a new parameter)
const bump = new Set(process.argv.slice(process.argv.indexOf('--bump') + 1).filter(() => process.argv.includes('--bump')))
for (const d of PRIMITIVE_DEFS) {
  const sha256 = createHash('sha256').update(kernelSource(d)).digest('hex')
  const prev = old[d.name]
  let version = prev?.version ?? '0.1.0'
  if (prev && (prev.sha256 !== sha256 || bump.has(d.name))) {
    // works pinned to the old version must keep running it: it has to be archived first
    if (!existsSync(new URL(`../src/core/primitives-archive/${d.name}@${prev.version}.ts`, import.meta.url))) {
      console.error(`${d.name}: kernel or manifest changed but ${d.name}@${prev.version} is not archived. Restore the kernel, run\n  node scripts/archive-primitive.ts ${d.name}\nthen change it again and re-run this script.`)
      process.exit(1)
    }
    const [a, b, c] = version.split('.').map(Number)
    version = `${a}.${b}.${(c ?? 0) + 1}`
    console.log(`${d.name}: ${prev.sha256 !== sha256 ? 'kernel' : 'manifest'} changed -> ${version}`)
  }
  out[d.name] = { version, sha256 }
}
writeFileSync(path, JSON.stringify(out, null, 1) + '\n')
