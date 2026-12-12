/**
 * The work store run by the Rust engine (rust/renat-core store.rs) behind WorkStore's synchronous API, so
 * the host (Session) can use either: this one by default where the engine is built, or the TypeScript
 * store (`RENAT_STORE=ts`). The files are the same; a work opened by one can be opened by the other. The module registry
 * stays in TypeScript (native primitives, admission of stored modules); the engine gets its manifests at
 * open and again whenever the registry has changed, before a write.
 */
import { join } from 'node:path'
import { Registry } from '../core/registry.ts'
import type { PendingCandidate, QuarantineResult, RevertResult, SavedVersion, JournalEntry } from '../core/store.ts'
import type { Command, CommitResult, Issue, Origin, WorkContent, WorkHead } from '../core/types.ts'
import { RustEngine } from './rust-engine.ts'
import { RustSync } from './rust-sync.ts'

/**
 * A snapshot from the engine as a patch on one this side holds (rust/renat-core diff::patch): unchanged nodes,
 * edges… are shared with the base, which nobody mutates (snapshots are values). Same key order as the engine's.
 */
export function applyPatch(base: WorkContent, p: { whole?: WorkContent; top?: Record<string, unknown>; maps?: Record<string, { set: Record<string, unknown>; del: string[] }> }): WorkContent {
  if (p.whole) return p.whole
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(base as unknown as Record<string, unknown>)) {
    if (p.top && k in p.top) { out[k] = p.top[k]; continue }
    const m = p.maps?.[k]
    if (!m) { out[k] = v; continue }
    const o: Record<string, unknown> = {}, del = new Set(m.del)
    for (const [id, x] of Object.entries(v as Record<string, unknown>)) if (!del.has(id)) o[id] = id in m.set ? m.set[id] : x
    for (const [id, x] of Object.entries(m.set)) if (!(id in o)) o[id] = x
    out[k] = o
  }
  return out as unknown as WorkContent
}

/** the store calls that change nothing (safe to ask again after a restart) */
const READS = new Set(['head', 'load', 'loadPatch', 'history', 'issues', 'preview', 'pending', 'versions'])

export class RustWorkStore {
  readonly registry: Registry
  readonly dir: string
  recovered: { file: string; from_revision: number; entries: number; versions: string[]; versions_file?: string } | null = null
  private closed = false
  private rs: RustSync
  private handle = 0
  private head!: WorkHead
  private cache = new Map<string, WorkContent>()
  private regSig = ''

  private constructor(dir: string, rs: RustSync) {
    this.dir = dir
    this.rs = rs
    this.registry = new Registry(join(dir, 'modules'))
  }

  /** Is the Rust store available here (engine built)? */
  static available(): boolean { return RustEngine.locate() !== null }

  private manifests(): Record<string, { manifest: unknown; native: boolean }> {
    const out: Record<string, { manifest: unknown; native: boolean }> = {}
    for (const e of this.registry.list()) out[e.manifest.module.hash] = { manifest: e.manifest, native: e.kind === 'native' }
    return out
  }
  private sig(): string { return this.registry.list().map(e => e.manifest.module.hash).sort().join(',') }
  /** before a write: the engine has the registry as it is now */
  private syncRegistry(): void {
    const s = this.sig()
    if (s !== this.regSig) { this.call('setRegistry', {}, { registry: this.manifests() }); this.regSig = s }
  }
  private call(call: string, args: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): any {
    if (this.closed) throw new Error('Rust store is closed')
    const ask = () => this.rs.call({ cmd: 'store', handle: this.handle, call, args, ...extra }).result
    // what a write needs to know afterwards whether the stopped engine applied it
    const before = { head: this.head, versions: call === 'saveVersion' ? this.versionCount() : 0 }
    try { return ask() }
    catch (e) {
      // the engine process stopped (a crash, a kill, no answer): everything it wrote is in the work's files.
      // Start a new one on them, then answer as if it had not stopped — without applying anything twice.
      // no endless restarting: a fourth stop within a minute is an error
      if (!this.rs.stopped || this.recent.filter(t => Date.now() - t < this.restartWindowMs).length >= 3) throw e
      this.reopen()
      if (READS.has(call) || call === 'setRegistry' || call === 'commit' || call === 'commitOrQuarantine' || call === 'offerVersion') return ask() // reads; writes the engine dedupes (command id)
      const moved = this.head.revision !== before.head?.revision || this.head.hash !== before.head?.hash
      if (call === 'undo' || call === 'redo' || call === 'revert' || call === 'adopt') {
        // only this host writes the work (its lock): the head moved = this write was applied
        if (!moved) return ask()
        if (call === 'adopt') return { ok: true, head: { ...this.head }, changed: [], reused: true }
        return { ok: true, head: { ...this.head }, changed: [], reused: true, ...(call === 'revert' ? { reverted: [] } : {}) }
      }
      if (call === 'reject') {
        const c = (this.rs.call({ cmd: 'store', handle: this.handle, call: 'pending', args: { all: true } }).result as PendingCandidate[]).find(x => x.id === args.id)
        return c?.status === 'rejected' ? { ok: true } : ask()
      }
      if (call === 'saveVersion') {
        const vs = this.rs.call({ cmd: 'store', handle: this.handle, call: 'versions', args: {} }).result as SavedVersion[]
        // the count failed before the call: the engine had already stopped, so this save never reached it
        return before.versions >= 0 && vs.length > before.versions ? vs.at(-1) : ask()
      }
      return ask()
    }
  }
  private versionCount(): number { try { return (this.rs.call({ cmd: 'store', handle: this.handle, call: 'versions', args: {} }).result as SavedVersion[]).length } catch { return -1 } }
  /** times the engine was restarted for this work */
  restarts = 0
  private recent: number[] = []
  /** the window in which a fourth stop is an error (tests shorten it) */
  restartWindowMs = 60_000
  private reopen(): void {
    this.restarts++; this.recent = [...this.recent.slice(-3), Date.now()]
    const old = this.rs
    // the old engine has exited, or was killed when it did not answer (RustSync): not killed again here, where its
    // pid may already belong to another process
    old.close()
    // the new engine is kept only once it has opened the work (a lock not yet released: try again briefly)
    let last: unknown = null
    for (let i = 0; i < 40; i++) {
      const rs = new RustSync(RustEngine.locate()!)
      try {
        const r = rs.call({ cmd: 'store_open', dir: this.dir, recover: false, registry: this.manifests() })
        this.rs = rs; this.handle = r.handle; this.head = r.head; this.regSig = this.sig(); this.last = null
        return
      } catch (e) { last = e; rs.close(); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50) }
    }
    throw last
  }
  /** Tests: stop the engine as a crash would. */
  killEngineForTest(): void { this.rs.killEngine() }
  private refreshHead(): void { this.head = this.call('head') }

  static create(dir: string, workId: string, title?: string): RustWorkStore {
    const s = new RustWorkStore(dir, new RustSync(RustEngine.locate()!))
    const r = s.rs.call({ cmd: 'store_create', dir, workId, title: title ?? 'Untitled', registry: s.manifests() })
    s.handle = r.handle; s.head = r.head; s.regSig = s.sig()
    return s
  }
  static open(dir: string, opts: { recover?: boolean } = {}): RustWorkStore {
    const s = new RustWorkStore(dir, new RustSync(RustEngine.locate()!))
    try {
      // a host that just died leaves its engine to notice the closed pipe and exit: a reopen right after waits
      // for that (up to 3 s) instead of failing on its lock; a work really open elsewhere still fails after it
      let r: any
      for (let i = 0; ; i++) {
        try { r = s.rs.call({ cmd: 'store_open', dir, recover: !!opts.recover, registry: s.manifests() }); break } catch (e) {
          if (i >= 60 || !/work is open in process/.test((e as Error).message)) throw e
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
        }
      }
      s.handle = r.handle; s.head = r.head; s.regSig = s.sig()
      s.recovered = r.recovered ?? null
    } catch (e) { s.rs.close(); throw new Error((e as Error).message.replace(/^rust engine: /, '')) }
    return s
  }

  close(): void {
    // Disposal is final. Never restart an engine to close it or send another
    // request to a terminated worker (e.g. explicit close plus test cleanup).
    if (this.closed) return
    this.closed = true
    try {
      this.rs.call({ cmd: 'store', handle: this.handle, call: 'close', args: {} })
    } catch { /* engine gone */ }
    finally { this.rs.close() }
  }

  /** the last content loaded: the base the engine sends the next one against (a patch, not the whole work) */
  private last: { hash: string; content: WorkContent } | null = null
  load(hash: string): WorkContent {
    const hit = this.cache.get(hash)
    if (hit) return hit
    const c = this.last ? applyPatch(this.last.content, this.call('loadPatch', { hash, base: this.last.hash })) : this.call('load', { hash }) as WorkContent
    this.last = { hash, content: c }
    this.cache.set(hash, c)
    if (this.cache.size > 256) this.cache.delete(this.cache.keys().next().value!)
    return c
  }
  get cachedSnapshots(): number { return this.cache.size }
  get current(): { head: WorkHead; content: WorkContent } { return { head: { ...this.head }, content: this.load(this.head.hash) } }
  history(): { undo: { label: string; origin: string; first: number; last: number }[]; redo: { label: string; origin: string }[]; journal: JournalEntry[] } { return this.call('history') }
  issues(): { errors: Issue[]; warnings: Issue[] } { return this.call('issues') }
  preview(cmd: Command): { ok: true; next: WorkContent; changed: string[] } | { ok: false; code: string; message: string; at?: string } { this.syncRegistry(); return this.call('preview', { cmd }) }
  pending(all = false): PendingCandidate[] { return this.call('pending', { all }) }
  versions(): SavedVersion[] { return this.call('versions') }

  private write<T>(call: string, args: Record<string, unknown>): T {
    this.syncRegistry()
    const r = this.call(call, args)
    // An idempotent retry returns its original receipt, possibly several revisions
    // behind the live work. Do not publish that receipt as the current state.
    if (r?.head?.hash && !r.reused) this.head = { ...r.head }
    else this.refreshHead()
    return r
  }
  commit(cmd: Command): CommitResult { return this.write('commit', { cmd }) }
  commitOrQuarantine(cmd: Command): QuarantineResult { return this.write('commitOrQuarantine', { cmd }) }
  undo(origin = 'human'): CommitResult { return this.write('undo', { origin }) }
  redo(origin = 'human'): CommitResult { return this.write('redo', { origin }) }
  adoptPending(id: string, by: Origin, expected: { revision: number; hash: string }, ops?: number[]): CommitResult { return this.write('adopt', { id, by, expected, ...(ops ? { ops } : {}) }) }
  rejectPending(id: string, by: Origin): { ok: boolean; code?: string; message?: string } { return this.write('reject', { id, by }) }
  revertStep(seq: number, by: Origin, expected: { revision: number; hash: string }, includeLater = false, through = seq): RevertResult { return this.write('revert', { seq, by, expected, includeLater, through }) }
  saveVersion(label: string, origin: Origin): SavedVersion { return this.write('saveVersion', { label, origin }) }
  offerVersion(id: string, by: Origin): QuarantineResult { return this.write('offerVersion', { id, by }) }
}
