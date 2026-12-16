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
import { createHash } from 'node:crypto'
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Manifest } from './types.ts'

/** Ceilings no manifest can exceed. */
export const LIMITS = { wall_s: 600, cpu_s: 600, mem_mb: 8192 }

/**
 * The one sandbox script, used as-is on Linux and inside WSL2 on Windows. Runs as mapped root inside
 * fresh user/net/pid/mount namespaces. Fails closed: if any read-only remount fails, the worker does
 * not start (and the isolation probe reports none).
 *   /            tmpfs (noexec,nosuid,nodev): only mount points
 *   system       /usr /lib* /bin /sbin /etc read-only (+ the interpreter prefix if outside /usr)
 *   /module      the module directory, read-only + noexec;  /host  the shared reference host, ditto
 *   /venv        Table's own Python environment if present ($HOME/.renat-table/py), read-only
 *   /deps        the module's own resolved dependencies (wheels only, resolved when it was proposed), read-only;
 *                a module puts it on sys.path itself (the shared host runs with -I)
 *   /tmp         private tmpfs, noexec;  /proc  of the new pid namespace;  /dev  null/zero/urandom
 * Not visible: the work directory and its token, $HOME, Windows drives (/mnt/c...), WSL interop
 * sockets (/run/WSL), any other process.
 */
export const SANDBOX_SH = `set -eu
R=/tmp/.renat-sandbox-root
mkdir -p "$R"
mount -t tmpfs -o size=16m,mode=755,nosuid,nodev,noexec tmpfs "$R"
bindro() { [ -e "$1" ] || return 0; mkdir -p "$R$2"; mount --rbind "$1" "$R$2"; mount -o remount,bind,ro\${3:-} "$R$2"; }
for d in /usr /lib /lib64 /lib32 /bin /sbin /etc; do bindro "$d" "$d"; done
while [ "$1" != "--" ]; do bindro "$1" "$1"; shift; done; shift
[ -d "$MODULE_DIR" ] || { echo "module dir missing: $MODULE_DIR" >&2; exit 3; }
bindro "$MODULE_DIR" /module ,nosuid,nodev,noexec
bindro "$HOST_DIR" /host ,nosuid,nodev,noexec
[ -n "\${DEPS_DIR:-}" ] && bindro "$DEPS_DIR" /deps ,nosuid,nodev
# interpreter: a Table-owned venv (bound at /venv) when present, else the system python3
VENV="\${RENAT_VENV:-\${HOME:-/nonexistent}/.renat-table/py}"
PYBIN=python3
if [ -x "$VENV/bin/python3" ]; then bindro "$VENV" /venv; PYBIN=/venv/bin/python3; fi
for a; do shift; [ "$a" = "@PYTHON@" ] && a="$PYBIN"; set -- "$@" "$a"; done
mkdir -p "$R/proc" "$R/dev" "$R/tmp"
mount -t proc -o nosuid,nodev,noexec proc "$R/proc"
mount -t tmpfs -o size=64m,nosuid,nodev,noexec tmpfs "$R/tmp"
for n in null zero urandom random; do touch "$R/dev/$n"; mount --bind "/dev/$n" "$R/dev/$n"; done
# nothing from the launching environment crosses (WSL itself injects WSL_INTEROP, WSL_DISTRO_NAME, ...)
exec env -i PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin HOME=/tmp LANG=C.UTF-8 PYTHONDONTWRITEBYTECODE=1 PYTHONHASHSEED=0 \\
  OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1 chroot "$R" "$@"
`

/** Windows: workers run in WSL2 (distro from RENAT_WSL_DISTRO, else the default one). */
const WSL = process.platform === 'win32'
const WSL_DISTRO = process.env.RENAT_WSL_DISTRO
const wslPrefix = (): string[] => ['wsl.exe', ...(WSL_DISTRO ? ['-d', WSL_DISTRO] : []), '--exec']
/** Python inside the sandbox: on Windows the WSL distro's python3, never the Windows interpreter. */
const SANDBOX_PYTHON = '@PYTHON@'

let pyPaths: string[] | null = null
/** Interpreter prefixes outside the system dirs (venvs, user installs) that must be visible read-only. */
function pythonPaths(): string[] {
  if (pyPaths) return pyPaths
  if (WSL) return (pyPaths = []) // WSL uses the Table-owned venv bound at /venv
  const q = 'import sys,json,site;print(json.dumps(sorted({sys.prefix,sys.base_prefix,sys.exec_prefix,*site.getsitepackages()})))'
  const [cmd, ...args] = [process.env.RENAT_PYTHON ?? 'python3', '-I', '-c', q]
  const r = spawnSync(cmd!, args, { encoding: 'utf8', timeout: 20_000, windowsHide: true })
  const all: string[] = r.status === 0 ? JSON.parse(r.stdout) : []
  const sys = ['/usr', '/lib', '/lib64', '/bin', '/etc']
  pyPaths = all.filter(p => p.startsWith('/') && !p.startsWith('/mnt/') && !sys.some(d => p === d || p.startsWith(d + '/')) && (WSL || existsSync(p)))
  return pyPaths
}

/** Where a manifest's resolved dependencies live (content-addressed by its lock), if they were resolved. */
export function depsDirFor(man: Manifest): string | null {
  const lock = (man.dependencies?.lock ?? []).filter(d => !BASE_PACKAGES.has(d.name.toLowerCase()))
  if (!lock.length) return null
  const dir = join(depsRoot(), depsKey(lock))
  return existsSync(join(dir, '.resolved.json')) ? dir : null
}
export const BASE_PACKAGES = new Set(['numpy'])
export const depsRoot = (): string => process.env.RENAT_DEPS_ROOT ?? join(process.env.HOME ?? process.env.USERPROFILE ?? '.', '.renat-table', 'deps')
export function depsKey(lock: { name: string; version: string }[]): string {
  return createHash('sha256').update(JSON.stringify(lock.map(d => `${d.name.toLowerCase()}${d.version}`).sort())).digest('hex').slice(0, 24)
}

const HOST_DIR = fileURLToPath(new URL('../../contracts/lce-01/tools', import.meta.url))
const TABLE_ROOT = fileURLToPath(new URL('../..', import.meta.url))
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

/**
 * Run the trusted shared contract tool (lce_conformance.py). Windows: inside WSL2 with Table's venv, so
 * Windows needs no Python of its own; path arguments are passed through WSLENV with /p translation.
 * The tool is Table's own code (not module code) and runs unsandboxed but with a clean environment.
 */
export function runTool(cmd: string, paths: string[], extra: string[] = [], timeout = 120_000) {
  const tool = fileURLToPath(new URL('../../contracts/lce-01/tools/lce_conformance.py', import.meta.url))
  if (!WSL) return spawnSync(process.env.RENAT_PYTHON ?? 'python3', ['-I', '-B', tool, cmd, ...paths, ...extra], { encoding: 'utf8', timeout })
  const env: Record<string, string> = { SYSTEMROOT: process.env.SYSTEMROOT ?? 'C:\\Windows', PATH: process.env.PATH ?? '', RT_TOOL: tool }
  const names = ['RT_TOOL']
  paths.forEach((p, i) => { env[`RT_P${i}`] = resolve(p); names.push(`RT_P${i}`) })
  env.WSLENV = names.map(n => `${n}/p`).join(':')
  const refs = paths.map((_, i) => `"$RT_P${i}"`).join(' ')
  const script = `V="\${RENAT_VENV:-$HOME/.renat-table/py}"; exec env -i PATH=/usr/bin:/bin "$V/bin/python3" -I -B "$RT_TOOL" ${JSON.stringify(cmd)} ${refs} "$@"`
  return spawnSync('wsl.exe', [...wslPrefix().slice(1), 'sh', '-c', script, 'sh', ...extra], { encoding: 'utf8', timeout, env, windowsHide: true })
}

export interface OpRecord { op: string | null; ok: boolean; value?: any; error?: string; ms?: number }

/**
 * Full command + environment for a sandboxed command. Linux: unshare directly. Windows: the same
 * unshare+script inside WSL2; MODULE_DIR/HOST_DIR travel through WSLENV with path translation (/p),
 * nothing else of the Windows environment crosses.
 */
export function sandboxCommand(inner: string[], moduleDir: string, limits: { mem_mb: number; cpu_s: number } | null, depsDir?: string | null): { cmd: string; args: string[]; env: Record<string, string> } {
  const rl = limits ? [`--as=${limits.mem_mb * 1024 * 1024}`, `--cpu=${Math.ceil(limits.cpu_s)}`, '--nofile=256', '--nproc=64'] : ['--nofile=64']
  const ns = ['unshare', '--user', '--map-root-user', '--net', '--pid', '--mount', '--fork', '--kill-child',
    'sh', '-c', SANDBOX_SH, 'sandbox', ...pythonPaths(), '--', 'prlimit', ...rl, ...inner]
  const env: Record<string, string> = { MODULE_DIR: resolve(moduleDir), HOST_DIR, ...(depsDir ? { DEPS_DIR: resolve(depsDir) } : {}) }
  if (WSL) {
    Object.assign(env, { SYSTEMROOT: process.env.SYSTEMROOT ?? 'C:\\Windows', PATH: process.env.PATH ?? '', WSLENV: `MODULE_DIR/p:HOST_DIR/p${depsDir ? ':DEPS_DIR/p' : ''}` })
    const [cmd, ...pre] = wslPrefix()
    return { cmd: cmd!, args: [...pre, ...ns], env }
  }
  env.PATH = process.env.PATH ?? ''
  return { cmd: ns[0]!, args: ns.slice(1), env }
}

let isolationProbe: string | null = null
/**
 * Which OS isolation this machine can give a worker. Probed once by running the real sandbox and
 * checking from inside that the Table checkout, /home and Windows drives are invisible, the network is
 * unreachable and numpy imports.
 */
export function isolationLevel(): string {
  if (isolationProbe !== null) return isolationProbe
  isolationProbe = 'none'
  if (process.env.RENAT_ISOLATION === 'none' || !(process.platform === 'linux' || WSL)) return isolationProbe
  const check = [
    'import os, socket, numpy',
    `assert not os.path.exists(${JSON.stringify(WSL ? '/mnt/c' : TABLE_ROOT)})`,
    'assert not os.path.exists("/home") and not os.path.exists("/mnt") and not os.path.exists("/run/WSL")',
    's = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)',
    'try:\n    s.connect(("192.0.2.1", 9)); raise SystemExit("network reachable")\nexcept OSError: pass',
  ].join('\n')
  const c = sandboxCommand([SANDBOX_PYTHON, '-I', '-c', check], HOST_DIR, null)
  const r = spawnSync(c.cmd, c.args, { timeout: 30_000, env: c.env, windowsHide: true, encoding: 'utf8' })
  if (r.status === 0) isolationProbe = (WSL ? 'wsl2+' : '') + 'linux-ns(user,net,pid,mount)+ro-root+rlimits'
  else isolationFailure = (r.stderr || String(r.error ?? '')).slice(-600)
  return isolationProbe
}
/** Why the probe failed (shown to the user; e.g. WSL not installed, python3/numpy missing in WSL). */
export let isolationFailure = ''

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

  /** Effective limits: the manifest's request clamped to Table's ceilings. */
  get limits() {
    const r = this.man.resources
    return { wall_s: Math.min(LIMITS.wall_s, r.wall_s), cpu_s: Math.min(LIMITS.cpu_s, r.cpu_s), mem_mb: Math.max(256, Math.min(LIMITS.mem_mb, r.mem_mb)) }
  }


  start(): Promise<void> {
    const run = this.chain.then(() => this.startNow())
    this.chain = run.catch(() => undefined)
    return run
  }

  private async startNow(): Promise<void> {
    let cmd: string, args: string[], env: Record<string, string>
    if (this.isolation === 'none') {
      cmd = PYTHON
      args = ['-I', '-B', MODHOST, '--serve']
      env = { PATH: process.env.PATH ?? '', ...(process.platform === 'win32' ? { SYSTEMROOT: process.env.SYSTEMROOT ?? '' } : {}) }
    } else {
      ({ cmd, args, env } = sandboxCommand([SANDBOX_PYTHON, '-I', '-B', '/host/modhost.py', '--serve'], this.moduleDir, this.limits, depsDirFor(this.man)))
    }
    // module code sees no inherited secrets; threads pinned for predictable cost
    Object.assign(env, { PYTHONDONTWRITEBYTECODE: '1', PYTHONHASHSEED: '0', OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1', MKL_NUM_THREADS: '1' })
    if (WSL) env.WSLENV += ':PYTHONDONTWRITEBYTECODE:PYTHONHASHSEED:OMP_NUM_THREADS:OPENBLAS_NUM_THREADS:MKL_NUM_THREADS'
    this.proc = spawn(cmd, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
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
