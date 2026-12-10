/**
 * The Rust core against the TypeScript reference: unit tests (incl. no allocation in steady-state
 * processing), then every golden case (scripts/rust-golden.ts → renat-golden). Part of `npm run check`.
 * Without cargo on this machine it says so and passes (the TypeScript path is still checked).
 *   node scripts/rust-check.ts          (--build: only build the release binaries)
 */
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = fileURLToPath(new URL('..', import.meta.url)), rust = join(root, 'rust') // a path on Windows too (not /C:/...)
const run = (cmd: string, args: string[], cwd = root) => { const r = spawnSync(cmd, args, { cwd, stdio: 'inherit' }); if (r.error) return -1; return r.status ?? 1 }
if (spawnSync('cargo', ['--version']).error) { console.log('rust-check: no cargo here, skipped (install Rust to check the Rust core)'); process.exit(0) }
if (process.argv.includes('--build')) process.exit(run('cargo', ['build', '--release', '-q'], rust) === 0 ? 0 : 1) // before npm test: the host tests use renat-engine
if (run('cargo', ['test', '--release', '-q'], rust) !== 0) process.exit(1)
const dir = mkdtempSync(join(tmpdir(), 'renat-golden-'))
if (run(process.execPath, [join(root, 'scripts/rust-golden.ts'), dir]) !== 0) process.exit(1)
process.exit(run('cargo', ['run', '--release', '-q', '--bin', 'renat-golden', '--', dir], rust) === 0 ? 0 : 1)
