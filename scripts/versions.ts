/**
 * The versions this build speaks, and the shared contract's files by hash: `npm run versions` (in check).
 *   - prints src/core/versions.ts, the native primitives' versions (lock) and the Rust engine's handshake;
 *   - checks contracts/lce-01/SHA256SUMS against the files (a changed contract file must be re-listed on
 *     purpose: `node scripts/versions.ts --write`), so Table's copy can be compared with RENAT AI's
 *     UPSTREAM.json line by line;
 *   - checks that the contract's schema and fixtures declare the LCE version Table speaks.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { VERSIONS } from '../src/core/versions.ts'
import { RustEngine } from '../src/host/rust-engine.ts'

const root = fileURLToPath(new URL('../contracts/lce-01/', import.meta.url))
const files: string[] = []
const walk = (d: string) => { for (const f of readdirSync(d).sort()) { const p = join(d, f); if (f === '__pycache__' || f.startsWith('.') || f === 'SHA256SUMS' || f.endsWith('.pyc')) continue; statSync(p).isDirectory() ? walk(p) : files.push(p) } }
walk(root)
const sums = files.map(p => `${createHash('sha256').update(readFileSync(p)).digest('hex')}  ${relative(root, p).split('\\').join('/')}`).join('\n') + '\n'
const sumsPath = join(root, 'SHA256SUMS')
const problems: string[] = []
if (process.argv.includes('--write')) writeFileSync(sumsPath, sums)
else {
  let have = ''
  try { have = readFileSync(sumsPath, 'utf8') } catch { problems.push('contracts/lce-01/SHA256SUMS is missing (node scripts/versions.ts --write)') }
  if (have && have !== sums) {
    const a = new Set(have.trim().split('\n')), b = new Set(sums.trim().split('\n'))
    problems.push(`contract files differ from SHA256SUMS: ${[...b].filter(x => !a.has(x)).map(x => x.split('  ')[1]).concat([...a].filter(x => !b.has(x)).map(x => `(listed) ${x.split('  ')[1]}`)).join(', ')}`)
  }
}
const schema = JSON.parse(readFileSync(join(root, 'module.schema.json'), 'utf8'))
if (schema.properties?.lce?.const !== VERSIONS.lce) problems.push(`module.schema.json declares lce ${schema.properties?.lce?.const}, Table speaks ${VERSIONS.lce}`)
for (const f of readdirSync(join(root, 'fixtures'))) {
  const m = JSON.parse(readFileSync(join(root, 'fixtures', f, 'module.json'), 'utf8'))
  if (m.lce !== VERSIONS.lce) problems.push(`fixture ${f} is sealed for lce ${m.lce}, Table speaks ${VERSIONS.lce}`)
}
const lock = JSON.parse(readFileSync(new URL('../src/core/primitives.lock.json', import.meta.url), 'utf8')) as Record<string, { version: string }>
const engine = RustEngine.locate()
console.log(JSON.stringify({
  versions: VERSIONS,
  rust_engine: engine ? 'fits' : RustEngine.whyNot,
  primitives: Object.fromEntries(Object.entries(lock).map(([k, v]) => [k, v.version])),
  contract_files: files.length,
  problems,
}, null, 1))
process.exit(problems.length ? 1 : 0)
