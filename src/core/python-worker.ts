/**
 * Managed Python worker for LCE-01 `python3` modules: one persistent process per module instance,
 * running the shared reference host (contracts/lce-01/tools/modhost.py --serve). No second host.
 *
 * Isolation (decided per platform, reported on every result, never assumed):
 *   linux  — user+net+pid+mount namespaces (util-linux `unshare`, --kill-child), a fresh tmpfs root
 *            with read-only binds of the system and Python runtime only (/usr, /lib*, /bin, /etc and
 *            the interpreter's prefix), the module directory read-only at /module, the shared host at
 *            /host, a private /proc and /tmp; rlimits via `prlimit` (address space, CPU, files,
 *            processes). The work directory, its session token, $HOME and the Table source are not visible.
 *   other  — none. Then only modules Table itself ships (shared contract fixtures) run, decided by
 *            module hash — never by the manifest's self-declared `rights.trust`.
 * Environment is not inherited (no secrets/tokens reach module code).
 * Resource requests are clamped to Table's ceilings, whatever the manifest asks for.
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { readdirSync, readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Manifest } from './types.ts'

/** Ceilings no manifest can exceed. */
export const LIMITS = { wall_s: 600, cpu_s: 600, mem_mb: 8192 }

const SANDBOX_SH = `set -e
R="$1"; shift
mount -t tmpfs -o size=64m,mode=755 tmpfs "$R"
bindro() { [ -e "$1" ] || return 0; mkdir -p "$R$2"; mount --rbind "$1" "$R$2"; mount -o remount,bind,ro "$R$2" 2>/dev/null || true; }
for d in /usr /lib /lib64 /lib32 /bin /sbin /etc; do bindro "$d" "$d"; done
while [ "$1" != "--" ]; do bindro "$1" "$1"; shift; done; shift
bindro "$MODULE_DIR" /module
bindro "$HOST_DIR" /host
mkdir -p "$R/proc" "$R/dev" "$R/tmp"
mount -t proc proc "$R/proc"
mount -t tmpfs -o size=64m tmpfs "$R/tmp"
for n in null zero urandom random; do touch "$R/dev/$n"; mount --bind "/dev/$n" "$R/dev/$n"; done
exec chroot "$R" "$@"
`

let pyPaths: string[] | null = null
/** Interpreter prefixes outside /usr (venvs, user installs) that must be visible read-only. */
function pythonPaths(): string[] {
  if (pyPaths) return pyPaths
  const r = spawnSync(PYTHON, ['-I', '-c', 'import sys,json,site;print(json.dumps(sorted({sys.prefix,sys.base_prefix,sys.exec_prefix,*site.getsitepackages()})))'], { encoding: 'utf8', timeout: 10_000 })
  const all: string[] = r.status === 0 ? JSON.parse(r.stdout) : []
  pyPaths = all.filter(p => existsSync(p) && !['/usr', '/lib', '/lib64', '/bin', '/etc'].some(d => p === d || p.startsWith(d + '/')))
  return pyPaths
}

const HOST_DIR = fileURLToPath(new URL('../../contracts/lce-01/tools', import.meta.url))
const SHIPPED_FIXTURES = fileURLToPath(new URL('../../contracts/lce-01/fixtures', import.meta.url))
let shipped: Set<string> | null = null
/** Module hashes Table ships itself; the only ones allowed to run without OS isolation. */
export function shippedHashes(): Set<string> {
  if (shipped) return shipped
  shipped = new Set()
  for (const d of existsSync(SHIPPED_FIXTURES) ? readdirSync(SHIPPED_FIXTURES) : []) {
    try { shipped.add(JSON.parse(readFileSync(join(SHIPPED_FIXTURES, d, 'module.json'), 'utf8')).module.hash) } catch { /* not a module */ }
  }
  return shipped
}

export const MODHOST = fileURLToPath(new URL('../../contracts/lce-01/tools/modhost.py', import.meta.url))
export const PYTHON = process.env.RENAT_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3')

export interface OpRecord { op: string | null; ok: boolean; value?: any; error?: string; ms?: number }

let isolationProbe: string | null = null
/** Which OS isolation this machine can give a worker. Probed once (actually spawns a namespaced process). */
export function isolationLevel(): string {
  if (isolationProbe !== null) return isolationProbe
  isolationProbe = 'none'
  if (process.platform === 'linux' && process.env.RENAT_ISOLATION !== 'none') {
    const root = mkdtempSync(join(tmpdir(), 'renat-probe-'))
    try {
      // the probe runs the real sandbox and checks that the host filesystem is not visible
      const r = spawnSync('unshare', ['--user', '--map-root-user', '--net', '--pid', '--mount', '--fork', '--kill-child',
        'sh', '-c', SANDBOX_SH, 'sandbox', root, ...pythonPaths(), '--', 'prlimit', '--nofile=64',
        PYTHON, '-I', '-c', `import os,numpy; assert not os.path.exists(${JSON.stringify(fileURLToPath(new URL('../..', import.meta.url)))}) and not os.path.exists("/home")`],
      { timeout: 15_000, env: { PATH: process.env.PATH ?? '', MODULE_DIR: HOST_DIR, HOST_DIR } })
      if (r.status === 0) isolationProbe = 'linux-ns(user,net,pid,mount)+ro-root+rlimits'
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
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
    if (this.isolation === 'none' && !shippedHashes().has(man.module.hash) && process.env.RENAT_ALLOW_UNISOLATED !== man.module.hash) {
      throw new WorkerError('isolation-required',
        `module ${man.module.id} is not shipped with Table and this platform has no OS isolation for workers`)
    }
  }

  private sandboxRoot: string | null = null

  /** Effective limits: the manifest's request clamped to Table's ceilings. */
  get limits() {
    const r = this.man.resources
    return { wall_s: Math.min(LIMITS.wall_s, r.wall_s), cpu_s: Math.min(LIMITS.cpu_s, r.cpu_s), mem_mb: Math.max(256, Math.min(LIMITS.mem_mb, r.mem_mb)) }
  }

  private argv(): string[] {
    if (this.isolation === 'none') return [PYTHON, '-I', '-B', MODHOST, '--serve']
    const l = this.limits
    this.sandboxRoot = mkdtempSync(join(tmpdir(), 'renat-sbx-'))
    return ['unshare', '--user', '--map-root-user', '--net', '--pid', '--mount', '--fork', '--kill-child',
      'sh', '-c', SANDBOX_SH, 'sandbox', this.sandboxRoot, ...pythonPaths(), '--',
      'prlimit', `--as=${l.mem_mb * 1024 * 1024}`, `--cpu=${Math.ceil(l.cpu_s)}`, '--nofile=256', '--nproc=64',
      PYTHON, '-I', '-B', '/host/modhost.py', '--serve']
  }

  start(): Promise<void> {
    const run = this.chain.then(() => this.startNow())
    this.chain = run.catch(() => undefined)
    return run
  }

  private async startNow(): Promise<void> {
    const [cmd, ...args] = this.argv()
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? '', PYTHONDONTWRITEBYTECODE: '1', PYTHONHASHSEED: '0',
      MODULE_DIR: resolve(this.moduleDir), HOST_DIR,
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
      if (this.sandboxRoot) { rmSync(this.sandboxRoot, { recursive: true, force: true }); this.sandboxRoot = null }
      if (this.waiting) { const w = this.waiting; this.waiting = null; w(null) }
    })
    this.proc.on('error', () => { this.dead = true })
    const session = {
      module_dir: this.isolation === 'none' ? this.moduleDir : '/module', entrypoint: this.man.source.entrypoint, supports: this.man.lifecycle.supports,
      declared: {
        in: this.man.ports.filter(p => p.direction === 'in').map(p => p.id),
        out: this.man.ports.filter(p => p.direction === 'out').map(p => p.id),
      },
    }
    const reply = await this.exchange(JSON.stringify(session), this.limits.wall_s * 1000)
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
  call(op: Record<string, unknown>, timeoutMs = this.limits.wall_s * 1000): Promise<OpRecord> {
    const run = this.chain.then(() => this.exchange(JSON.stringify(op), timeoutMs))
    this.chain = run.catch(() => undefined)
    return run
  }

  kill(): void {
    this.dead = true
    try { this.proc?.kill('SIGKILL') } catch { /* already gone */ }
  }
}
