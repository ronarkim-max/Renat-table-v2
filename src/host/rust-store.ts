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
    try { return this.rs.call({ cmd: 'store', handle: this.handle, call, args, ...extra }).result }
    catch (e) {
      // the engine process stopped (a crash, a kill): everything it wrote is in the work's files. Start a new
      // one on them and ask again — a read always; a write only if the work is still where it was before it
      // (the stopped engine did not apply it), otherwise say so instead of applying it twice.
      if (!this.rs.stopped || this.restarts >= 3) throw e
      const before = this.head
      this.reopen()
      if (call === 'close') return null
      if (READS.has(call) || (this.head.revision === before?.revision && this.head.hash === before?.hash)) return this.rs.call({ cmd: 'store', handle: this.handle, call, args, ...extra }).result
      throw new Error(`the Rust engine stopped during "${call}" and was restarted: the work is now at revision ${this.head.revision}; check it before repeating the change`)
    }
  }
  /** times the engine was restarted for this work (a fourth stop is an error) */
  restarts = 0
  private reopen(): void {
    this.restarts++
    this.rs.close()
    this.rs = new RustSync(RustEngine.locate()!)
    const r = this.rs.call({ cmd: 'store_open', dir: this.dir, recover: false, registry: this.manifests() })
    this.handle = r.handle; this.head = r.head; this.regSig = this.sig()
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
      const r = s.rs.call({ cmd: 'store_open', dir, recover: !!opts.recover, registry: s.manifests() })
      s.handle = r.handle; s.head = r.head; s.regSig = s.sig()
      s.recovered = r.recovered ?? null
    } catch (e) { s.rs.close(); throw new Error((e as Error).message.replace(/^rust engine: /, '')) }
    return s
  }

  close(): void { try { this.call('close') } catch { /* engine gone */ } this.rs.close() }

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

  /** a write: every answer but reject's carries the head as it is after it */
  private write<T>(call: string, args: Record<string, unknown>): T { this.syncRegistry(); const r = this.call(call, args); if (r?.head?.hash) this.head = { ...r.head }; else this.refreshHead(); return r }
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
