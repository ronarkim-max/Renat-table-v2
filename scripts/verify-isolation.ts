/**
 * Real isolation test of the module worker on THIS machine (Linux, or Windows through WSL2):
 *   node scripts/verify-isolation.ts [--out report.json]
 * Runs scripts/isolation-probe (an untrusted module trying 16 escapes) through the production worker
 * and reports each check. Exit code 0 only if isolation is available and every check is blocked.
 */
import { mkdtempSync, rmSync, writeFileSync, cpSync } from 'node:fs'
import { tmpdir, platform, release } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isolationFailure, isolationLevel, PythonWorker } from '../src/core/python-worker.ts'
import { verifyStored } from '../src/core/registry.ts'

const probe = fileURLToPath(new URL('./isolation-probe', import.meta.url))
const CHECKS = ['win_drive', 'win_ini', 'user_profile', 'work_token', 'home', 'wsl_interop_socket', 'run_windows_exe', 'exec_from_tmp',
  'network_route', 'loopback_host', 'unix_socket_fs', 'foreign_processes', 'env_secrets', 'write_module_dir', 'write_system', 'spawn_limit']
const out = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : null
const work = mkdtempSync(join(tmpdir(), 'renat-iso-'))
writeFileSync(join(work, '.table-session.json'), '{"token":"secret-for-probe"}')
const mod = join(work, 'module')
cpSync(probe, mod, { recursive: true })
process.env.RENAT_PROBE_SECRET_TOKEN = 'must-not-leak'
const report: any = { platform: platform(), release: release(), node: process.version, isolation: isolationLevel(), failure: isolationFailure || undefined, checks: {},
  // the kernel exempts real uid 0 from RLIMIT_NPROC: run Table as a normal user (WSL's default user is)
  ...(process.getuid?.() === 0 ? { note: 'running as root: RLIMIT_NPROC is not enforced by the kernel' } : {}) }
try {
  if (report.isolation === 'none') throw new Error(`no OS isolation available: ${isolationFailure}`)
  const t0 = performance.now()
  const w = new PythonWorker(mod, verifyStored(mod))
  await w.start()
  report.start_ms = Math.round(performance.now() - t0)
  const i = await w.call({ op: 'init', params: { work_dir: work }, seed: 0 })
  const t1 = performance.now()
  const s = await w.call({ op: 'step', inputs: {}, n: 1, rate_hz: 1 })
  report.step_ms = Math.round(performance.now() - t1)
  w.kill()
  if (!i.ok || !s.ok) throw new Error(i.error ?? s.error)
  const v: number[] = s.value.blocked
  CHECKS.forEach((k, j) => { report.checks[k] = v[j] === 1 ? 'blocked' : 'ESCAPED' })
} catch (e) {
  report.error = (e as Error).message
} finally {
  rmSync(work, { recursive: true, force: true })
}
report.passed = !report.error && Object.values(report.checks).length === CHECKS.length && Object.values(report.checks).every(x => x === 'blocked')
console.log(JSON.stringify(report, null, 1))
if (out) writeFileSync(out, JSON.stringify(report, null, 1))
process.exitCode = report.passed ? 0 : 1
