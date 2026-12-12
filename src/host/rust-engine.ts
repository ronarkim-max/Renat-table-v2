/**
 * The Rust engine (rust/renat-dsp, binary `renat-engine`) as a child process of the host: JSON lines on
 * stdin/stdout, one reply per request. A crash or hang there does not take the host down; requests are
 * refused cleanly and the TypeScript path stays available. Found at RENAT_ENGINE, else the workspace's
 * release build; absent → `RustEngine.find()` returns null.
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { engineMismatch } from '../core/versions.ts'
import { fileURLToPath } from 'node:url'
import type { RtPlan } from '../core/rtgraph.ts'

const exe = process.platform === 'win32' ? 'renat-engine.exe' : 'renat-engine'

export class RustEngine {
  private p: ChildProcessWithoutNullStreams
  private next = 1
  private waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>()
  private buf = ''
  private dead: Error | null = null
  readonly path: string

  /** Why the last locate() found no usable engine (absent, or a version mismatch), if it did not. */
  static whyNot: string | null = null
  private static checked = new Map<string, string | null>()
  static locate(): string | null {
    const env = process.env.RENAT_ENGINE
    const p = env ?? fileURLToPath(new URL(`../../rust/target/release/${exe}`, import.meta.url))
    if (!existsSync(p)) { RustEngine.whyNot = env ? `RENAT_ENGINE ${env} does not exist` : 'the Rust engine is not built (cd rust && cargo build --release)'; return null }
    // handshake once per binary (path + modification time): protocol, expression language, work schema
    const key = `${p}@${statSync(p).mtimeMs}`
    if (!RustEngine.checked.has(key)) {
      let why: string | null
      try {
        const out = spawnSync(p, [], { input: '{"id":1,"cmd":"version"}\n', encoding: 'utf8', timeout: 10_000 })
        const v = JSON.parse(String(out.stdout).split('\n')[0] ?? '')
        why = engineMismatch(v)
      } catch (e) { why = `the engine did not answer its version (${(e as Error).message})` }
      RustEngine.checked.set(key, why)
    }
    RustEngine.whyNot = RustEngine.checked.get(key)!
    return RustEngine.whyNot ? null : p
  }
  static find(): RustEngine | null { const p = RustEngine.locate(); return p ? new RustEngine(p) : null }

  constructor(path: string) {
    this.path = path
    this.p = spawn(path, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    this.p.stdout.setEncoding('utf8')
    this.p.stdout.on('data', (d: string) => {
      this.buf += d
      let i: number
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1)
        if (!line.trim()) continue
        let r: any
        try { r = JSON.parse(line) } catch { continue }
        const w = this.waiting.get(r.id)
        if (!w) continue
        this.waiting.delete(r.id)
        if (!this.waiting.size) this.hold(false)
        r.ok ? w.ok(r) : w.no(new Error(`rust engine: ${r.error}`))
      }
    })
    const fail = (e: Error) => { this.dead = e; for (const [, w] of this.waiting) w.no(e); this.waiting.clear() }
    this.p.on('error', fail)
    this.p.on('exit', code => fail(new Error(`rust engine exited (${code})`)))
    this.hold(false) // an idle engine does not keep the host (or a test) alive
  }
  /** keep the event loop alive only while a request is waiting */
  private hold(on: boolean) {
    const f = on ? 'ref' : 'unref'
    ;(this.p as any)[f]?.(); (this.p.stdout as any)[f]?.(); (this.p.stdin as any)[f]?.(); (this.p.stderr as any)[f]?.()
  }

  request(cmd: Record<string, unknown>): Promise<any> {
    if (this.dead) return Promise.reject(this.dead)
    const id = this.next++
    if (!this.waiting.size) this.hold(true)
    return new Promise((ok, no) => { this.waiting.set(id, { ok, no }); this.p.stdin.write(JSON.stringify({ ...cmd, id }) + '\n') })
  }

  /** The speaker output of a realtime plan, `frames` samples in callbacks of `block`. */
  async render(plan: RtPlan, frames: number, block = 128): Promise<{ left: Float32Array; right: Float32Array; ms: number; peak: number; problems: { node: string; message: string }[] }> {
    const r = await this.request({ cmd: 'render', plan: wire(plan), frames, block })
    const f = (b64: string) => { const b = Buffer.from(b64, 'base64'); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)) }
    return { left: f(r.left), right: f(r.right), ms: r.ms, peak: r.peak, problems: r.problems ?? [] }
  }

  /** The graph's whole state at `at_s` (the exportState layout; a worklet can import it). */
  async seekState(plan: RtPlan, at_s: number, from?: unknown, every_s?: number): Promise<{ state: any; ms: number; checkpoints: { at_s: number; state: any }[] }> {
    const r = await this.request({ cmd: 'seek', plan: wire(plan), at_s, ...(from ? { state: from } : {}), ...(every_s ? { every_s } : {}) })
    return { state: r.state, ms: r.ms, checkpoints: r.checkpoints ?? [] }
  }

  close(): void { this.p.stdin.end(); this.p.kill() }
}

/** Plans hold typed arrays for pre-rendered data; JSON needs plain arrays. */
function wire(p: RtPlan): any { return { ...p, externals: p.externals.map(x => ({ ...x, data: Array.from(x.data) })) } }
