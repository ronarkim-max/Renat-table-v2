/**
 * Managed Python worker for LCE-01 `python3` modules: one persistent process per module instance,
 * running the shared reference host (contracts/lce-01/tools/modhost.py --serve). No second host.
 *
 * Isolation (decided per platform, reported on every result, never assumed):
 *   linux  — user+net+pid namespaces (util-linux `unshare`, --kill-child) + rlimits via `prlimit`
 *            (address space, CPU seconds, open files). Filesystem is NOT confined yet.
 *   other  — none. Then only first-party modules run (same policy as RENAT AI genesis.modules).
 * Environment is not inherited (no secrets/tokens reach module code).
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import type { Manifest } from './types.ts'

export const MODHOST = fileURLToPath(new URL('../../contracts/lce-01/tools/modhost.py', import.meta.url))
export const PYTHON = process.env.RENAT_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3')

export interface OpRecord { op: string | null; ok: boolean; value?: any; error?: string; ms?: number }

let isolationProbe: string | null = null
/** Which OS isolation this machine can give a worker. Probed once (actually spawns a namespaced process). */
export function isolationLevel(): string {
  if (isolationProbe !== null) return isolationProbe
  isolationProbe = 'none'
  if (process.platform === 'linux' && process.env.RENAT_ISOLATION !== 'none') {
    const r = spawnSync('unshare', ['--user', '--map-root-user', '--net', '--pid', '--fork', '--kill-child', 'prlimit', '--nofile=64', 'true'], { timeout: 5000 })
    if (r.status === 0) isolationProbe = 'linux-ns(user,net,pid)+rlimits'
  }
  return isolationProbe
}

export class WorkerError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export class PythonWorker {
  readonly isolation: string
  private proc: ChildProcessWithoutNullStreams | null = null
  private buf = ''
  private waiting: ((line: string | null) => void) | null = null
  private lines: string[] = []
  private chain: Promise<unknown> = Promise.resolve()
  private stderr = ''
  dead = false
  loadMs: number | null = null

  readonly moduleDir: string
  readonly man: Manifest

  constructor(moduleDir: string, man: Manifest) {
    this.moduleDir = moduleDir
    this.man = man
    this.isolation = isolationLevel()
    if (this.isolation === 'none' && man.rights.trust !== 'first-party' && process.env.RENAT_ALLOW_UNISOLATED !== man.module.hash) {
      throw new WorkerError('isolation-required',
        `module ${man.module.id} is ${man.rights.trust}; this platform has no OS isolation for workers (only first-party modules run unisolated)`)
    }
  }

  private argv(): string[] {
    const py = [PYTHON, '-I', MODHOST, '--serve']
    if (this.isolation === 'none') return py
    const r = this.man.resources
    return ['unshare', '--user', '--map-root-user', '--net', '--pid', '--fork', '--kill-child',
      'prlimit', `--as=${Math.max(256, r.mem_mb) * 1024 * 1024}`, `--cpu=${Math.ceil(r.cpu_s)}`, '--nofile=256', ...py]
  }

  async start(): Promise<void> {
    const [cmd, ...args] = this.argv()
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? '', PYTHONDONTWRITEBYTECODE: '1', PYTHONHASHSEED: '0',
      OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1', MKL_NUM_THREADS: '1',
    }
    if (process.platform === 'win32') Object.assign(env, { SYSTEMROOT: process.env.SYSTEMROOT ?? '' })
    this.proc = spawn(cmd!, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    this.proc.stdout.setEncoding('utf8')
    this.proc.stdout.on('data', (d: string) => {
      this.buf += d
      let i
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i)
        this.buf = this.buf.slice(i + 1)
        if (this.waiting) { const w = this.waiting; this.waiting = null; w(line) } else this.lines.push(line)
      }
    })
    this.proc.stderr.setEncoding('utf8')
    this.proc.stderr.on('data', (d: string) => { this.stderr = (this.stderr + d).slice(-4000) })
    this.proc.on('exit', () => {
      this.dead = true
      if (this.waiting) { const w = this.waiting; this.waiting = null; w(null) }
    })
    this.proc.on('error', () => { this.dead = true })
    const session = {
      module_dir: this.moduleDir, entrypoint: this.man.source.entrypoint, supports: this.man.lifecycle.supports,
      declared: {
        in: this.man.ports.filter(p => p.direction === 'in').map(p => p.id),
        out: this.man.ports.filter(p => p.direction === 'out').map(p => p.id),
      },
    }
    const reply = await this.exchange(JSON.stringify(session), this.man.resources.wall_s * 1000)
    if (!reply?.loaded) throw new WorkerError('load-failed', reply?.fatal ?? `worker did not load: ${this.stderr.slice(-600)}`)
    this.loadMs = reply.load_ms
  }

  private next(timeoutMs: number): Promise<string | null> {
    if (this.lines.length) return Promise.resolve(this.lines.shift()!)
    if (this.dead) return Promise.resolve(null)
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.waiting = null; resolve('__timeout__') }, timeoutMs)
      this.waiting = line => { clearTimeout(timer); resolve(line) }
    })
  }

  private async exchange(line: string, timeoutMs: number): Promise<any> {
    if (!this.proc || this.dead) throw new WorkerError('worker-dead', `worker exited: ${this.stderr.slice(-600)}`)
    this.proc.stdin.write(line + '\n')
    const reply = await this.next(timeoutMs)
    if (reply === '__timeout__') {
      this.kill()
      throw new WorkerError('timeout', `module ${this.man.module.id} exceeded ${timeoutMs} ms; worker stopped`)
    }
    if (reply === null) throw new WorkerError('worker-crashed', `worker exited during op: ${this.stderr.slice(-600)}`)
    return JSON.parse(reply)
  }

  /** One lifecycle op. Serialized per worker; returns the host's op record (errors as ok:false). */
  call(op: Record<string, unknown>, timeoutMs = this.man.resources.wall_s * 1000): Promise<OpRecord> {
    const run = this.chain.then(() => this.exchange(JSON.stringify(op), timeoutMs))
    this.chain = run.catch(() => undefined)
    return run
  }

  kill(): void {
    this.dead = true
    try { this.proc?.kill('SIGKILL') } catch { /* already gone */ }
  }
}
