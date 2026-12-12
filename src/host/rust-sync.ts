/**
 * Synchronous calls to a long-lived Rust engine process: for code that must stay synchronous (the work
 * store's API) while the work runs in Rust. A worker thread owns the child process; the main thread posts
 * a request and blocks in Atomics.wait until the worker has the reply (receiveMessageOnPort). One call at a
 * time; a dead engine is an error on every later call.
 */
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from 'node:worker_threads'

export class RustSync {
  private w: Worker
  private port: MessagePort
  // [0] the reply flag; [1] the engine's process id (the worker writes it), to stop an engine that hangs
  private flag = new Int32Array(new SharedArrayBuffer(8))
  private next = 1
  private dead: string | null = null

  constructor(path: string) {
    const { port1, port2 } = new MessageChannel()
    this.w = new Worker(new URL('./rust-sync-worker.ts', import.meta.url), { workerData: { path, port: port2, flag: this.flag.buffer }, transferList: [port2] })
    this.w.unref()
    this.port = port1
    this.port.unref()
  }

  /** One request, answered before this returns. Throws on an engine error (message "rust engine: …"). */
  call(cmd: Record<string, unknown>, timeoutMs = 120_000): any {
    if (this.dead) throw new Error(this.dead)
    const id = this.next++
    Atomics.store(this.flag, 0, 0)
    this.port.postMessage({ line: JSON.stringify({ ...cmd, id }) })
    const until = Date.now() + timeoutMs
    for (;;) {
      const m = receiveMessageOnPort(this.port)?.message as { line?: string; dead?: string } | undefined
      if (m?.dead) { this.dead = m.dead; throw new Error(m.dead) }
      if (m?.line) {
        const r = JSON.parse(m.line)
        if (r.id !== id) continue
        if (!r.ok) throw new Error(`rust engine: ${r.error}`)
        return r
      }
      const left = until - Date.now()
      if (left <= 0) { this.dead = 'rust engine did not answer'; this.killEngine(); throw new Error(this.dead) }
      Atomics.wait(this.flag, 0, 0, left)
      Atomics.store(this.flag, 0, 0)
    }
  }

  /** Has the engine stopped (a later call would throw)? */
  get stopped(): string | null { return this.dead }
  /** Tests: stop the engine process as a crash would. */
  killEngine(): void {
    const pid = Atomics.load(this.flag, 1)
    if (pid > 0) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } } else this.port.postMessage({ kill: true })
  }
  close(): void {
    this.dead ??= 'rust engine closed'
    this.port.close()
    void this.w.terminate()
  }
}
