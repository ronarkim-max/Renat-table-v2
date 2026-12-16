/**
 * Work store: the single mechanism for save, revision, undo/redo, reopen and crash recovery.
 *
 *   <work>/snapshots/<sha256>.json   immutable content snapshots (content-addressed, deduplicated)
 *   <work>/journal.jsonl             append-only, fsync'd: every commit / undo / redo
 *   <work>/work.json                 head pointer (atomic rename); the journal wins if they disagree
 *   <work>/modules/<module.hash>/    project module registry (see registry.ts)
 *
 *   <work>/pending.jsonl             append-only, fsync'd: conflict-pending candidates and their resolution
 *
 * Every accepted command is durable before it is acknowledged. Undo is a new revision whose content
 * is an earlier snapshot, so undo/redo survive reopen and AI and human edits share one history.
 *
 * Override & Pin: a non-human command that conflicts with the work (written against an older revision,
 * or touching protection / protected values) is never applied and never silently dropped. It is kept as
 * a conflict-pending candidate; the head, protection and human edits stay as they were. Only a human
 * resolves it: adopt all or chosen ops (a new human revision with provenance) or reject. Candidates are
 * not revisions, so quarantining one does not advance the head or make other editors stale.
 */
import { createHash } from 'node:crypto'
import { closeSync, existsSync, fstatSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { resolve } from 'node:path'
import { canonical } from './jcs.ts'
import { dirname, join } from 'node:path'
import { applyOps, contentHash, emptyWork, OpError, validate } from './document.ts'
import { diffOps } from './diff.ts'
import { Registry } from './registry.ts'
import type { Command, CommitResult, Issue, Op, Origin, WorkContent, WorkHead } from './types.ts'

export interface JournalEntry {
  seq: number
  kind: 'init' | 'commit' | 'undo' | 'redo'
  from: string | null
  to: string
  at: string
  origin: string
  label: string
  commandId?: string
  /** sha256 of the command's ops/origin/label: a reused commandId must carry the same payload */
  commandHash?: string
  coalesceKey?: string
  changed?: string[]
  /** set when a human adopted a conflict-pending candidate: which one, and who proposed it */
  adopts?: { pending: string; proposer: string; ops: number[] }
  /** set by a selective revert: the earlier steps it reverted */
  reverts?: number[]
  /**
   * A step in the middle of a continuous change (a drag: same coalesceKey and origin as the commit before it)
   * whose snapshot was not written: `ops` rebuild it from `from` (applyOps, then its hash checked against `to`).
   * Every CHECKPOINT_STEPS steps of a run a full snapshot is written (a recovery checkpoint: rebuilding any state
   * takes at most that many steps), and the run's last state is written when anything else happens (the next
   * commit, an undo, closing). By steps only, not time, so the same commands give the same files everywhere.
   */
  delta?: true
  ops?: Op[]
}

/** A continuous change writes a full snapshot at least every this many steps (a recovery checkpoint). */
export const CHECKPOINT_STEPS = 32
/** Ops larger than this (canonical JSON bytes) are not kept as a step's delta: its snapshot is written. */
const DELTA_MAX_BYTES = 16384

/** Two change keys touch the same thing: equal, or one is a part of the other ("node:a" ⊃ "node:a#freq"). */
export const keysOverlap = (a: string, b: string) => a === b || a === '*' || b === '*' || a.startsWith(b + '#') || b.startsWith(a + '#')

export type RevertResult =
  | CommitResult
  | { ok: false; code: 'revert-conflict'; message: string; head: WorkHead; later: { seq: number; label: string; origin: string; keys: string[] }[] }

/** Copy the item a change key names from `src` into `dst` (or remove it when `src` has none). */
function restoreKey(dst: WorkContent, src: WorkContent, key: string): void {
  const [kind, rest = ''] = key.split(/:(.*)/s)
  const [id, part] = rest.split('#')
  const put = <T>(m: Record<string, T>, k: string, v: T | undefined) => { if (v === undefined) delete m[k]; else m[k] = structuredClone(v) }
  switch (kind) {
    case 'node':
      if (part !== undefined) {
        const d = dst.nodes[id!], s = src.nodes[id!]
        if (!d) return
        if (part.endsWith('~regions')) {
          const k = part.slice(0, -'~regions'.length), sr = s?.regions?.[k]
          if (sr) d.regions = { ...(d.regions ?? {}), [k]: structuredClone(sr) }
          else if (d.regions?.[k]) { delete d.regions[k]; if (!Object.keys(d.regions).length) delete d.regions }
        } else if (part.endsWith('~override')) {
          const k = part.slice(0, -'~override'.length), so = s?.overrides?.[k]
          if (so) d.overrides = { ...(d.overrides ?? {}), [k]: { ...so } }
          else if (d.overrides?.[k]) { delete d.overrides[k]; if (!Object.keys(d.overrides).length) delete d.overrides }
        } else if (s && part in s.params) d.params[part] = structuredClone(s.params[part]!)
        else delete d.params[part]
      } else put(dst.nodes, id!, src.nodes[id!])
      return
    case 'layout': { const d = dst.nodes[id!], s = src.nodes[id!]; if (d && s) { d.at = { ...s.at }; d.label = s.label }; return }
    case 'edge': put(dst.edges, id!, src.edges[id!]); return
    case 'module': put(dst.modules, id!, src.modules[id!]); return
    case 'surface': put(dst.surfaces, id!, src.surfaces[id!]); return
    case 'clock': dst.clock = structuredClone(src.clock); return
    case 'title': dst.title = src.title; return
    case 'input': return // which edge feeds an input: restored through the edge keys; the key only detects overlap
    case 'constraint': {
      const v = src.constraints?.[id!]
      if (v) dst.constraints = { ...(dst.constraints ?? {}), [id!]: structuredClone(v) }
      else if (dst.constraints?.[id!]) { delete dst.constraints[id!]; if (!Object.keys(dst.constraints).length) delete dst.constraints }
      return
    }
    default: throw new Error(`cannot restore ${key}`)
  }
}
const sameItem = (a: WorkContent, b: WorkContent, key: string) => {
  const x = structuredClone(a), y = structuredClone(b)
  restoreKey(x, b, key) // x with b's item
  return canonical(x) === canonical(a) || (restoreKey(y, a, key), canonical(y) === canonical(b))
}

/** Failure codes that mean "conflicts with the work as it is", as opposed to a malformed command. */
export const CONFLICT_CODES = new Set(['stale', 'protected', 'forbidden', 'pinned', 'constraint'])

export interface PendingCandidate {
  id: string
  status: 'pending' | 'adopted' | 'rejected'
  origin: string
  label: string
  commandId: string
  commandHash: string
  ops: Op[]
  /** the revision the proposer wrote against */
  base: { revision: number; hash: string }
  /** why it was not applied, at the time it arrived */
  reason: { code: string; message: string; at?: string }
  created: string
  resolved?: { decision: 'adopted' | 'rejected'; at: string; ops?: number[]; revision?: number }
  /** derived on read: op indices whose target (node or edge) no longer exists in the current head */
  orphaned?: number[]
  /**
   * derived on read: op index → the earlier ops of this candidate it relies on (they create the node or
   * edge it acts on, absent from the head). A hint for partial adoption only — never added silently.
   */
  needs?: Record<number, number[]>
}

type PendingLine =
  | { kind: 'pending'; cand: Omit<PendingCandidate, 'status' | 'resolved'> }
  | { kind: 'resolve'; id: string; decision: 'adopted' | 'rejected'; at: string; ops?: number[]; revision?: number }

/** A named point of the work kept for later comparison or for bringing (parts of) it back. */
export interface SavedVersion { id: string; label: string; hash: string; revision: number; at: string; origin: string }

export type QuarantineResult = CommitResult | { ok: false; code: 'conflict-pending'; message: string; pending: string; reason: PendingCandidate['reason']; head: WorkHead; duplicate?: boolean; offered?: boolean }

/** Same proposer + same ops = the same conflict, whatever the commandId or label (repeats are suppressed). */
const payloadHash = (origin: string, ops: Op[]) => createHash('sha256').update(canonical({ origin, ops })).digest('hex')

/** The node / edge ids an op acts on (for spotting candidates whose target was removed meanwhile). */
function opTargets(op: Op): { nodes: string[]; edges: string[] } {
  const o = op as any
  switch (op.op) {
    case 'connect': return { nodes: [o.edge.from.node, o.edge.to.node], edges: [] }
    case 'disconnect': return { nodes: [], edges: [o.id] }
    case 'addNode': case 'pinModule': case 'unpinModule': case 'setClock': return { nodes: [], edges: [] }
    case 'removeNode': return { nodes: [o.id], edges: [] }
    default: return { nodes: typeof o.node === 'string' ? [o.node] : [], edges: [] }
  }
}

/** Read an append-only JSON-lines file; a torn final line (never acknowledged) is cut off. */
export function readJsonl<T>(path: string, each: (e: T) => void): void {
  const bytes = readFileSync(path)
  // Reject invalid UTF-8, even in a label. An incomplete character can only be
  // tolerated in an unfinished final record, never in a newline-terminated one.
  let raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes, { stream: true })
  if (Buffer.byteLength(raw) < bytes.length) raw = raw.slice(0, raw.lastIndexOf('\n') + 1)
  const lines = raw.split('\n')
  let goodBytes = 0
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) { goodBytes += Buffer.byteLength(line) + (i < lines.length - 1 ? 1 : 0); continue }
    let e: T
    try {
      e = JSON.parse(line)
    } catch (err) {
      if (i === lines.length - 1) break
      throw err
    }
    each(e)
    goodBytes += Buffer.byteLength(line) + 1
  }
  const size = bytes.length
  if (goodBytes < size) {
    const fd = openSync(path, 'r+')
    try { ftruncateSync(fd, goodBytes); fsyncSync(fd) } finally { closeSync(fd) }
  } else if (goodBytes > size) {
    // the last record is complete but its newline was never written (a crash between the two): end the
    // line now, or the next append would join it and both records would be dropped as a torn tail
    const fd = openSync(path, 'a')
    try { writeSync(fd, '\n'); fsyncSync(fd) } finally { closeSync(fd) }
  }
}

export function appendLine(path: string, obj: unknown): void {
  const fd = openSync(path, 'a+')
  try {
    // never join a record to a previous line that lost its newline (belt and braces with readJsonl's repair)
    const size = fstatSync(fd).size
    let lead = ''
    if (size > 0) { const b = Buffer.alloc(1); readSync(fd, b, 0, 1, size - 1); if (b[0] !== 0x0a) lead = '\n' }
    writeFileSync(fd, lead + JSON.stringify(obj) + '\n')
    fsyncSync(fd)
    if (size === 0) fsyncDir(dirname(path)) // a new log file: make its directory entry durable too
  } finally {
    closeSync(fd)
  }
}

/** Work directories open in this process (the pid lock cannot tell two opens in one process apart). */
const OPEN = new Set<string>()

/** `moved`: who last undid (on the redo stack) or redid (on the undo stack) this step, if anyone */
interface Step { from: string; to: string; label: string; origin: string; coalesceKey?: string; lastSeq: number; firstSeq: number; moved?: string }

export function atomicWrite(path: string, data: string | Uint8Array): void {
  const tmp = `${path}.tmp-${process.pid}`
  const fd = openSync(tmp, 'w')
  try {
    writeFileSync(fd, data)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  // On Windows another reader can briefly deny replacing work.json after a durable
  // journal append. Retry only sharing errors, never delete the last good pointer.
  for (let attempt = 0; ; attempt++) {
    try { renameSync(tmp, path); break } catch (err) {
      if (process.platform !== 'win32' || attempt >= 5 ||
          !['EBUSY', 'EPERM', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4 * 2 ** attempt)
    }
  }
  // make the rename itself durable before anything (the journal) refers to the new file: after a power
  // loss a synced journal line could otherwise point at a snapshot whose directory entry was never written
  fsyncDir(dirname(path))
}

/** Move journal lines from index k (of its non-empty lines) on to a side file, then cut the journal there. */
function moveTail(path: string, k: number): { file: string } {
  const raw = readFileSync(path, 'utf8')
  const lines = raw.split('\n')
  let seen = 0, offset = 0, i = 0
  for (; i < lines.length; i++) { if (lines[i]!.trim()) { if (seen === k) break; seen++ } offset += Buffer.byteLength(lines[i]!) + 1 }
  const file = `journal.recovered-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`
  atomicWrite(join(dirname(path), file), lines.slice(i).filter(l => l.trim()).join('\n') + '\n')
  const fd = openSync(path, 'r+')
  try { ftruncateSync(fd, offset); fsyncSync(fd) } finally { closeSync(fd) }
  return { file }
}

/** fsync a directory (Linux/macOS). Windows cannot open a directory this way; there the call is skipped. */
function fsyncDir(dir: string): void {
  let fd: number | null = null
  try { fd = openSync(dir, 'r'); fsyncSync(fd) } catch { /* not supported on this platform */ } finally { if (fd !== null) closeSync(fd) }
}

export class WorkStore {
  readonly registry: Registry
  /** delta steps by the hash they lead to (journal entries with `delta`) */
  private deltaOf = new Map<string, JournalEntry>()
  /** states of this session not yet written as snapshots (delta steps) */
  private unwritten = new Set<string>()
  private runSteps = 0
  private inRun = false
  private journal: JournalEntry[] = []
  /** set by open() when part of the work could not be read and was set aside (see moveTail) */
  recovered: { file: string; from_revision: number; entries: number; versions: string[]; versions_file?: string } | null = null
  private undoStack: Step[] = []
  private redoStack: Step[] = []
  private byCommand = new Map<string, JournalEntry>()
  private pendingById = new Map<string, PendingCandidate>()
  private pendingByCommand = new Map<string, PendingCandidate>()
  private pendingByPayload = new Map<string, PendingCandidate>()
  private versionList: SavedVersion[] = []
  private cache = new Map<string, WorkContent>()
  private head!: WorkHead
  private lockPath: string
  private closed = false

  readonly dir: string

  private constructor(dir: string) {
    this.dir = dir
    this.lockPath = join(dir, 'work.lock')
    this.registry = new Registry(join(dir, 'modules'))
  }

  /** Create a new work directory (fails if one exists). */
  static create(dir: string, workId: string, title?: string): WorkStore {
    if (existsSync(join(dir, 'journal.jsonl'))) throw new Error(`a work already exists in ${dir}`)
    mkdirSync(join(dir, 'snapshots'), { recursive: true })
    mkdirSync(join(dir, 'modules'), { recursive: true })
    const s = new WorkStore(dir)
    s.lock()
    try {
      if (existsSync(join(dir, 'journal.jsonl'))) throw new Error('work already exists')
      const c = emptyWork(workId, title)
      const h = s.writeSnapshot(c)
      s.append({ seq: 0, kind: 'init', from: null, to: h, at: new Date().toISOString(), origin: 'tool:create', label: 'create work' })
      s.head = { workId, branch: 'main', revision: 0, hash: h }
      s.writeHead()
      return s
    } catch (err) { s.close(); throw err }
  }

  /** Reopen: replay the journal, verify every snapshot hash and the module registry. */
  /**
   * Open a work. A missing or corrupt snapshot refuses the open (tampering is never accepted), and the
   * message says what a recovery would do. `recover` (a person's decision: host --recover) opens at the last
   * revision that verifies instead; unreadable records are moved to side files, not deleted.
   */
  static open(dir: string, opts: { recover?: boolean } = {}): WorkStore {
    const s = new WorkStore(dir)
    s.lock()
    try {
      const jp = join(dir, 'journal.jsonl')
      const all: JournalEntry[] = []
      readJsonl<JournalEntry>(jp, e => all.push(e))
      // every revision the history can return to must exist and verify, not only the head. If a snapshot
      // is missing or corrupt (disk damage), open at the last revision before it: the unreadable tail of the
      // journal is moved, not deleted, to journal.recovered-<time>.jsonl, and the person is told.
      let k = 0
      for (; k < all.length; k++) {
        const e = all[k]!
        if (!e || e.seq !== k || typeof e.to !== 'string' || !/^[0-9a-f]{64}$/.test(e.to) ||
            (k === 0 ? e.kind !== 'init' || e.from !== null :
              e.from !== all[k - 1]!.to || !['commit', 'undo', 'redo'].includes(e.kind)) ||
            (e.delta && (e.kind !== 'commit' || !Array.isArray(e.ops)))) {
          throw new Error(`journal discontinuity at revision ${k}`)
        }
        const earlier = s.deltaOf.get(e.to)
        if (e.delta) s.deltaOf.set(e.to, e)
        try { s.load(e.to) } catch {
          if (earlier) s.deltaOf.set(e.to, earlier)
          else s.deltaOf.delete(e.to)
          break
        }
        s.replay(e)
      }
      if (k === 0) throw new Error(`snapshot of the first revision is corrupt or missing: no revision of this work can be read`)
      if (k < all.length) {
        if (!opts.recover) throw new Error(`snapshot ${all[k]!.to.slice(0, 12)}… of revision ${all[k]!.seq} is corrupt or missing; the work was not opened. Opening with recovery (host --recover) continues from revision ${all[k - 1]!.seq}: the ${all.length - k} unreadable journal record(s) are moved to a side file, not deleted.`)
        // Keep the damaged bytes, but free this content address for the same edit after recovery.
        const broken = join(dir, 'snapshots', `${all[k]!.to}.json`)
        if (existsSync(broken)) {
          renameSync(broken, `${broken}.damaged-${Date.now()}`)
          fsyncDir(dirname(broken))
        }
        s.recovered = { ...moveTail(jp, k), from_revision: all[k]!.seq, entries: all.length - k, versions: [] }
      }
      const pp = join(dir, 'pending.jsonl')
      if (existsSync(pp)) readJsonl<PendingLine>(pp, e => s.replayPending(e))
      // a stop between an adoption's commit and its "resolve" record: the journal says it was adopted
      for (const e of all.slice(0, k)) if (e.adopts && s.pendingById.get(e.adopts.pending)?.status === 'pending') {
        s.appendPending({ kind: 'resolve', id: e.adopts.pending, decision: 'adopted', at: e.at, ops: e.adopts.ops, revision: e.seq })
      }
      const vp = join(dir, 'versions.jsonl')
      if (existsSync(vp)) {
        const broken: SavedVersion[] = []
        readJsonl<SavedVersion>(vp, v => { try { s.load(v.hash); s.versionList.push(v) } catch { broken.push(v) } })
        if (broken.length) {
          if (!opts.recover) throw new Error(`snapshot of saved version "${broken[0]!.label}" is corrupt or missing; the work was not opened. Opening with recovery (host --recover) sets ${broken.length} unreadable version(s) aside in a side file.`)
          // set the unreadable versions aside once (moved, not deleted), so the list and later opens are clean
          const file = `versions.recovered-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`
          atomicWrite(join(dir, file), broken.map(v => JSON.stringify(v)).join('\n') + '\n')
          atomicWrite(vp, s.versionList.map(v => JSON.stringify(v) + '\n').join(''))
          s.recovered = { ...(s.recovered ?? { file: '', from_revision: -1, entries: 0 }), versions: broken.map(v => v.label), versions_file: file }
        }
      }
      const last = s.journal.at(-1)
      if (!last) throw new Error('empty journal')
      const c = s.load(last.to)
      s.head = { workId: c.workId, branch: 'main', revision: last.seq, hash: last.to }
      // stopped in the middle of a continuous change: its last state is written at the next step or close
      if (s.deltaOf.has(last.to) && !existsSync(join(dir, 'snapshots', `${last.to}.json`))) s.unwritten.add(last.to)
      s.writeHead()
      return s
    } catch (e) {
      s.close()
      throw e
    }
  }

  private lock(): void {
    const key = resolve(this.dir)
    if (OPEN.has(key)) throw new Error('work is already open in this process')
    try {
      writeFileSync(this.lockPath, String(process.pid), { flag: 'wx' })
    } catch {
      const pid = Number(readFileSync(this.lockPath, 'utf8'))
      if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('work lock is incomplete')
      let alive = true
      try { process.kill(pid, 0) } catch (err) { alive = (err as NodeJS.ErrnoException).code !== 'ESRCH' }
      if (alive) throw new Error(`work is open in process ${pid}`)
      writeFileSync(this.lockPath, String(process.pid))
    }
    OPEN.add(key)
  }

  close(): void {
    if (this.closed) return
    try { this.settleHead() } catch { /* a close never fails on this: the journal can rebuild it */ }
    this.closed = true
    OPEN.delete(resolve(this.dir))
    rmSync(this.lockPath, { force: true })
  }

  private writeSnapshot(c: WorkContent): string {
    if (this.closed) throw new Error('work store is closed')
    const h = contentHash(c)
    const p = join(this.dir, 'snapshots', `${h}.json`)
    if (!existsSync(p)) atomicWrite(p, JSON.stringify(c))
    this.unwritten.delete(h)
    this.runSteps = 0
    this.remember(h, c)
    return h
  }
  /** The head's snapshot written if it is a delta step's (the end of a continuous change). */
  private settleHead(): void {
    if (this.head && this.unwritten.has(this.head.hash)) this.writeSnapshot(this.load(this.head.hash))
  }
  /** Snapshots kept in memory: the most recently used ones (a miss re-reads and re-verifies the file). */
  static CACHE_SIZE = 256
  private remember(h: string, c: WorkContent): void {
    this.cache.delete(h); this.cache.set(h, c)
    while (this.cache.size > WorkStore.CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!)
  }

  load(hash: string): WorkContent {
    const hit = this.cache.get(hash)
    if (hit) { this.remember(hash, hit); return hit }
    // A drag can return to the same value. Follow decreasing revision numbers, never a
    // hash-to-hash graph (A -> B -> A). Also works for pre-fix journals after eviction.
    const path: JournalEntry[] = []
    let key = hash, step = this.deltaOf.get(hash), c: WorkContent | undefined
    for (;;) {
      c = this.cache.get(key)
      if (c) break
      const file = join(this.dir, 'snapshots', `${key}.json`)
      if (!step?.delta || existsSync(file)) {
        const snapshot: WorkContent = JSON.parse(readFileSync(file, 'utf8'))
        if (contentHash(snapshot) !== key) throw new Error(`snapshot ${key} is corrupt`)
        c = snapshot
        break
      }
      path.push(step)
      key = step.from!
      step = this.journal[step.seq - 1]
    }
    for (const e of path.reverse()) {
      c = applyOps(c, e.ops!, this.registry, e.origin).next
      if (contentHash(c) !== e.to) throw new Error(`revision ${e.seq} does not rebuild to its hash (delta step)`)
    }
    this.remember(hash, c)
    return c
  }

  /** Snapshots currently held in memory (for tests). */
  get cachedSnapshots(): number { return this.cache.size }

  private append(e: JournalEntry): void {
    if (this.closed) throw new Error('work store is closed')
    // anything but the next step of a continuous change ends it: its last state is written
    if (!e.delta && !this.inRun) this.settleHead()
    this.inRun = false
    appendLine(join(this.dir, 'journal.jsonl'), e)
    if (e.delta) { this.deltaOf.set(e.to, e); this.unwritten.add(e.to); this.runSteps++ }
    this.replay(e)
  }

  private appendPending(e: PendingLine): void {
    if (this.closed) throw new Error('work store is closed')
    appendLine(join(this.dir, 'pending.jsonl'), e)
    this.replayPending(e)
  }

  private replayPending(e: PendingLine): void {
    if (e.kind === 'pending') {
      const c: PendingCandidate = { ...structuredClone(e.cand), status: 'pending' }
      this.pendingById.set(c.id, c)
      this.pendingByCommand.set(c.commandId, c)
      this.pendingByPayload.set(payloadHash(c.origin, c.ops), c)
    } else {
      const c = this.pendingById.get(e.id)
      if (!c || c.status !== 'pending') throw new Error(`pending journal: resolve of unknown or resolved ${e.id}`)
      c.status = e.decision
      c.resolved = { decision: e.decision, at: e.at, ...(e.ops ? { ops: e.ops } : {}), ...(e.revision !== undefined ? { revision: e.revision } : {}) }
    }
  }

  private writeHead(): void {
    atomicWrite(join(this.dir, 'work.json'), JSON.stringify(this.head, null, 1))
  }

  /** Apply a journal entry to the in-memory history (used live and on reopen: one code path). */
  private replay(e: JournalEntry): void {
    this.journal.push(e)
    if (e.commandId) this.byCommand.set(e.commandId, e)
    if (e.kind === 'commit') {
      const top = this.undoStack.at(-1)
      const prev = this.journal.at(-2)
      if (top && e.coalesceKey && top.coalesceKey === e.coalesceKey && top.origin === e.origin && prev && top.lastSeq === prev.seq && prev.kind === 'commit') {
        top.to = e.to
        top.lastSeq = e.seq
      } else {
        this.undoStack.push({ from: e.from!, to: e.to, label: e.label, origin: e.origin, ...(e.coalesceKey ? { coalesceKey: e.coalesceKey } : {}), lastSeq: e.seq, firstSeq: e.seq })
      }
      this.redoStack = []
    } else if (e.kind === 'undo') {
      const s = this.undoStack.pop()
      if (!s || s.to !== e.from || s.from !== e.to) throw new Error(`journal undo at ${e.seq} does not match history`)
      this.redoStack.push({ ...s, moved: e.origin })
    } else if (e.kind === 'redo') {
      const s = this.redoStack.pop()
      if (!s || s.from !== e.from || s.to !== e.to) throw new Error(`journal redo at ${e.seq} does not match history`)
      this.undoStack.push({ ...s, lastSeq: e.seq, moved: e.origin })
    }
  }

  get current(): { head: WorkHead; content: WorkContent } {
    return { head: { ...this.head }, content: this.load(this.head.hash) }
  }

  history(): { undo: { label: string; origin: string; first: number; last: number }[]; redo: { label: string; origin: string }[]; journal: JournalEntry[] } {
    const v = (s: Step) => ({ label: s.label, origin: s.origin, first: s.firstSeq, last: s.lastSeq })
    return { undo: this.undoStack.map(v), redo: this.redoStack.map(v), journal: this.journal.slice(-200) }
  }

  issues(): { errors: Issue[]; warnings: Issue[] } {
    return validate(this.current.content, this.registry)
  }

  /** Validate and compute a command's result without writing anything. */
  preview(cmd: Command): { ok: true; next: WorkContent; changed: string[] } | { ok: false; code: string; message: string; at?: string } {
    const { head } = this.current
    if (cmd.expectedRevision !== head.revision || cmd.expectedHash !== head.hash) {
      return { ok: false, code: 'stale', message: `command expects revision ${cmd.expectedRevision}; work is at ${head.revision}` }
    }
    if (!Array.isArray(cmd.ops) || cmd.ops.length === 0 || cmd.ops.length > 500) return { ok: false, code: 'invalid-command', message: 'a command carries 1..500 ops' }
    try {
      const { next, changed } = applyOps(this.current.content, cmd.ops, this.registry, cmd.origin)
      const v = validate(next, this.registry)
      if (v.errors.length) return { ok: false, code: v.errors[0]!.code, message: v.errors[0]!.message }
      return { ok: true, next, changed: [...changed] }
    } catch (e) {
      if (e instanceof OpError) return { ok: false, code: e.code, message: e.message, ...(e.at ? { at: e.at } : {}) }
      throw e
    }
  }

  commit(cmd: Command): CommitResult {
    return this.commitWith(cmd)
  }


  private commitWith(cmd: Command, adopts?: JournalEntry['adopts']): CommitResult {
    if (typeof cmd.commandId !== 'string' || !/^[A-Za-z0-9_.:-]{1,80}$/.test(cmd.commandId)) {
      return { ok: false, code: 'invalid-command', message: 'commandId required', head: this.current.head }
    }
    let commandHash: string
    try { commandHash = createHash('sha256').update(canonical({ ops: cmd.ops, origin: cmd.origin, label: cmd.label })).digest('hex') } catch (e) {
      // not representable as I-JSON (NaN, Infinity, …): refuse, do not throw
      return { ok: false, code: 'invalid-command', message: `command is not valid JSON data: ${(e as Error).message}`, head: this.current.head }
    }
    const seen = this.byCommand.get(cmd.commandId)
    if (seen && seen.commandHash && seen.commandHash !== commandHash) {
      return { ok: false, code: 'command-id-reused', message: 'commandId was already used for a different command', head: this.current.head }
    }
    if (seen) {
      // retried delivery of an accepted command: same result, no second application
      return { ok: true, head: { ...this.head, revision: seen.seq, hash: seen.to }, changed: seen.changed ?? [], reused: true }
    }
    const p = this.preview(cmd)
    if (!p.ok) return { ok: false, code: p.code, message: p.message, head: this.current.head }
    // the middle of a continuous change (it joins the undo step before it): keep its ops, not a whole snapshot,
    // until the next recovery checkpoint; anything else first writes the change's last state
    const prev = this.journal.at(-1)
    const continues = !adopts && !!cmd.coalesceKey && prev?.kind === 'commit' && prev.coalesceKey === cmd.coalesceKey && prev.origin === cmd.origin && prev.to === this.head.hash
    const delta = continues && this.runSteps < CHECKPOINT_STEPS - 1 && Buffer.byteLength(canonical(cmd.ops)) <= DELTA_MAX_BYTES
    // a checkpoint inside the change needs no write of the state before it (the journal rebuilds that)
    this.inRun = continues
    let to: string
    if (delta) { to = contentHash(p.next); this.remember(to, p.next) } else to = this.writeSnapshot(p.next)
    const seq = this.head.revision + 1
    this.append({
      seq, kind: 'commit', from: this.head.hash, to, at: new Date().toISOString(), origin: cmd.origin, label: cmd.label,
      commandId: cmd.commandId, commandHash, ...(cmd.coalesceKey ? { coalesceKey: cmd.coalesceKey } : {}), changed: p.changed,
      ...(adopts ? { adopts } : {}), ...(delta ? { delta: true as const, ops: cmd.ops } : {}),
    })
    this.head = { ...this.head, revision: seq, hash: to }
    this.writeHead()
    return { ok: true, head: { ...this.head }, changed: p.changed }
  }

  // ------------------------------------------------------------- Override & Pin: conflict-pending

  /**
   * Commit; if a non-human command conflicts with the work (CONFLICT_CODES), keep it as a candidate
   * instead of dropping it. Human commands and malformed commands behave exactly like commit().
   * Re-sending the same commandId returns the same candidate (idempotent, like commit).
   */
  commitOrQuarantine(cmd: Command): QuarantineResult {
    const known = this.pendingByCommand.get(cmd.commandId)
    if (known && cmd.origin !== 'human') {
      const h = createHash('sha256').update(canonical({ ops: cmd.ops, origin: cmd.origin, label: cmd.label })).digest('hex')
      if (h !== known.commandHash) return { ok: false, code: 'command-id-reused', message: 'commandId was already used for a different command', head: this.current.head }
      return { ok: false, code: 'conflict-pending', message: `kept as conflict-pending candidate ${known.id} (${known.status})`, pending: known.id, reason: known.reason, head: this.current.head }
    }
    // an offer (V2-IMPL-89): an agent's change that must not land until the person adopts it — checked as a
    // commit would be, then kept as a candidate (listen to it, adopt it, or reject it)
    const offer = cmd.origin !== 'human' && (cmd as { offer?: unknown }).offer === true
    let r: CommitResult
    if (offer) {
      const pv = this.preview(cmd)
      if (!pv.ok) return { ok: false, code: pv.code, message: pv.message, ...(pv.at ? { at: pv.at } : {}), head: this.current.head } as unknown as QuarantineResult
      const why = (cmd as { rationale?: unknown }).rationale
      r = { ok: false, code: 'offered', message: typeof why === 'string' && why ? why.slice(0, 400) : 'offered by the AI: not applied until the person adopts it', head: this.current.head }
    } else r = this.commit(cmd)
    if (r.ok || cmd.origin === 'human' || !(offer || CONFLICT_CODES.has(r.code))) return r as QuarantineResult
    if (!Array.isArray(cmd.ops) || cmd.ops.length === 0 || cmd.ops.length > 500) return r
    // the same conflict proposed again (new commandId, same proposer and ops) while it still waits:
    // no second candidate — the human sees it once
    const same = this.pendingByPayload.get(payloadHash(cmd.origin, cmd.ops))
    if (same && same.status === 'pending') {
      return { ok: false, code: 'conflict-pending', message: `same change already waits as candidate ${same.id}`, pending: same.id, reason: same.reason, head: this.current.head, duplicate: true }
    }
    const id = `pc-${createHash('sha256').update(cmd.commandId).digest('hex').slice(0, 12)}`
    const at = (r as { at?: string }).at
    const cand = {
      id, origin: cmd.origin, label: String(cmd.label ?? ''), commandId: cmd.commandId,
      commandHash: createHash('sha256').update(canonical({ ops: cmd.ops, origin: cmd.origin, label: cmd.label })).digest('hex'),
      ops: structuredClone(cmd.ops), base: { revision: cmd.expectedRevision, hash: cmd.expectedHash },
      reason: { code: r.code, message: r.message, ...(at ? { at } : {}) }, created: new Date().toISOString(),
    }
    this.appendPending({ kind: 'pending', cand })
    return { ok: false, code: 'conflict-pending', message: `not applied (${r.code}: ${r.message}); kept as conflict-pending candidate ${id} for a human to adopt or reject`, pending: id, reason: cand.reason, head: this.current.head, offered: offer }
  }

  pending(all = false): PendingCandidate[] {
    const { content } = this.current
    return [...this.pendingById.values()].filter(c => all || c.status === 'pending').map(c => {
      const x = structuredClone(c)
      if (x.status === 'pending') {
        // nodes/edges the candidate itself adds count as present for its later ops (and are their needs)
        const addedN = new Map<string, number>(), addedE = new Map<string, number>()
        const needs: Record<number, number[]> = {}
        const orphaned = x.ops.flatMap((op, i) => {
          const t = opTargets(op)
          const dep = new Set<number>()
          for (const n of t.nodes) if (!content.nodes[n] && addedN.has(n)) dep.add(addedN.get(n)!)
          for (const e of t.edges) if (!content.edges[e] && addedE.has(e)) dep.add(addedE.get(e)!)
          if (dep.size) needs[i] = [...dep].sort((a, b) => a - b)
          const lost = t.nodes.some(n => !content.nodes[n] && !addedN.has(n)) || t.edges.some(e => !content.edges[e] && !addedE.has(e))
          if (op.op === 'addNode') addedN.set(op.node.id, i)
          if (op.op === 'connect') addedE.set(op.edge.id, i)
          return lost ? [i] : []
        })
        if (orphaned.length) x.orphaned = orphaned
        if (Object.keys(needs).length) x.needs = needs
      }
      return x
    })
  }

  /**
   * A human adopts a candidate, whole or the chosen op indices, against the current head. The result is
   * an ordinary human revision (undoable) that records which candidate and proposer it came from. If the
   * ops no longer apply (e.g. a protected value: unprotect it first, by hand), nothing changes and the
   * candidate stays pending.
   */
  adoptPending(id: string, by: Origin, expected: { revision: number; hash: string }, ops?: number[]): CommitResult {
    const head = this.current.head
    if (by !== 'human') return { ok: false, code: 'forbidden', message: 'only a human resolves a conflict-pending candidate', head }
    const c = this.pendingById.get(id)
    if (!c) return { ok: false, code: 'unknown-pending', message: `no candidate ${id}`, head }
    if (c.status !== 'pending') return { ok: false, code: 'already-resolved', message: `candidate ${id} is ${c.status}`, head }
    const pick = ops ?? c.ops.map((_, i) => i)
    if (!pick.length || pick.some(i => !Number.isSafeInteger(i) || i < 0 || i >= c.ops.length) || new Set(pick).size !== pick.length) {
      return { ok: false, code: 'invalid-command', message: `ops must be distinct indices in 0..${c.ops.length - 1}`, head }
    }
    const chosen = [...pick].sort((a, b) => a - b)
    // a chosen op that relies on an unchosen one of this candidate: say which, do not add it silently
    const need = this.pending(true).find(x => x.id === id)?.needs ?? {}
    const missing = [...new Set(chosen.flatMap(i => (need[i] ?? []).filter(j => !chosen.includes(j))))].sort((a, b) => a - b)
    if (missing.length) return { ok: false, code: 'needs-ops', message: `the chosen ops rely on op(s) ${missing.join(', ')} of this candidate (they create what is used); choose them too`, head, needs: missing } as CommitResult
    const r = this.commitWith({
      commandId: `adopt-${id}-${chosen.join('.')}`.slice(0, 80), expectedRevision: expected.revision, expectedHash: expected.hash,
      origin: 'human', label: `adopt ${c.origin}: ${c.label}${chosen.length < c.ops.length ? ` (${chosen.length}/${c.ops.length} ops)` : ''}`,
      ops: chosen.map(i => c.ops[i]!),
    }, { pending: id, proposer: c.origin, ops: chosen })
    if (!r.ok) return r
    this.appendPending({ kind: 'resolve', id, decision: 'adopted', at: new Date().toISOString(), ops: chosen, revision: r.head.revision })
    return r
  }

  rejectPending(id: string, by: Origin): { ok: boolean; code?: string; message?: string } {
    if (by !== 'human') return { ok: false, code: 'forbidden', message: 'only a human resolves a conflict-pending candidate' }
    const c = this.pendingById.get(id)
    if (!c) return { ok: false, code: 'unknown-pending', message: `no candidate ${id}` }
    if (c.status !== 'pending') return { ok: false, code: 'already-resolved', message: `candidate ${id} is ${c.status}` }
    this.appendPending({ kind: 'resolve', id, decision: 'rejected', at: new Date().toISOString() })
    return { ok: true }
  }

  // ------------------------------------------------------------- selective revert (V1 D7, adapted)

  /**
   * Revert one earlier step (anyone's) without undoing what came after it, as a new human revision
   * (undoable). Only the things that step changed are put back. If a later step changed the same thing,
   * nothing happens and the later steps are listed (revert-conflict); passing `includeLater` reverts
   * them together, newest first. Refused when an undo/redo happened after the step (the history then is
   * not a straight line from it), when a reverted item no longer matches what that step left (nothing
   * is guessed), or when the result would not validate.
   */
  revertStep(seq: number, by: Origin, expected: { revision: number; hash: string }, includeLater = false, through = seq): RevertResult {
    const head = this.current.head
    if (by !== 'human') return { ok: false, code: 'forbidden', message: 'only a human can revert a past step selectively (an AI or tool may undo its own last step)', head }
    if (expected.revision !== head.revision || expected.hash !== head.hash) return { ok: false, code: 'stale', message: 'work changed; re-read before reverting', head }
    const target = this.journal.find(e => e.seq === seq)
    if (!target || target.kind !== 'commit') return { ok: false, code: 'not-revertible', message: `revision ${seq} is not a committed step`, head }
    const after = this.journal.filter(e => e.seq > seq)
    if (after.some(e => e.kind !== 'commit')) return { ok: false, code: 'not-revertible', message: 'an undo or redo happened after that step; use undo/redo instead', head }
    if (!target.changed?.length || target.changed.includes('*')) return { ok: false, code: 'not-revertible', message: 'that step records no revertible changes', head }
    // which later steps touch what it changed (transitively when they are included)
    const steps = [target]
    let keys = new Set(target.changed)
    const later: { seq: number; label: string; origin: string; keys: string[] }[] = []
    for (const e of after) {
      // commits merged into the same undo step (a knob drag) belong to it
      if (e.seq <= through) { steps.push(e); for (const k of e.changed ?? ['*']) keys.add(k); continue }
      const hit = (e.changed ?? ['*']).filter(k => [...keys].some(t => keysOverlap(k, t)))
      if (!hit.length) continue
      later.push({ seq: e.seq, label: e.label, origin: e.origin, keys: hit })
      if (includeLater) { steps.push(e); for (const k of e.changed ?? ['*']) keys.add(k) }
    }
    if (later.length && !includeLater) {
      return { ok: false, code: 'revert-conflict', message: `${later.length} later step(s) changed the same things; revert them too or leave it`, head, later }
    }
    if ([...keys].includes('*')) return { ok: false, code: 'not-revertible', message: 'a later step records no change keys', head }
    // put back, newest step first; each item must still be exactly what that step left
    const cur = this.current.content
    const next = structuredClone(cur)
    for (const e of [...steps].reverse()) {
      const before = this.load(e.from!), left = this.load(e.to)
      for (const k of e.changed!) {
        // items a later included step changed are checked against that step instead
        const owner = [...steps].reverse().find(x => x.seq > e.seq && x.changed!.some(y => keysOverlap(y, k)))
        if (!owner && !sameItem(next, left, k)) return { ok: false, code: 'not-revertible', message: `${k} no longer matches what step ${e.seq} left; nothing was changed`, head }
        restoreKey(next, before, k)
      }
    }
    const v = validate(next, this.registry)
    if (v.errors.length) return { ok: false, code: v.errors[0]!.code, message: `reverting would leave the work invalid: ${v.errors[0]!.message}`, head }
    const to = this.writeSnapshot(next)
    if (to === head.hash) return { ok: false, code: 'nothing-to-revert', message: 'the work already looks like that', head }
    const reverts = steps.map(e => e.seq).sort((a, b) => a - b)
    const label = `revert: ${target.label}${reverts.length > 1 ? ` (+${reverts.length - 1} later)` : ''}`
    const s2 = head.revision + 1
    this.append({ seq: s2, kind: 'commit', from: head.hash, to, at: new Date().toISOString(), origin: 'human', label,
      commandId: `revert-${reverts.join('.')}-${s2}`, commandHash: createHash('sha256').update(canonical({ reverts, from: head.hash })).digest('hex'),
      changed: [...keys], reverts })
    this.head = { ...this.head, revision: s2, hash: to }
    this.writeHead()
    return { ok: true, head: { ...this.head }, changed: [...keys] }
  }

  // ------------------------------------------------------------- versions (V1 BRANCH-01, adapted)

  /**
   * Keep the current state under a name (cheap: snapshots are content-addressed). The work goes on;
   * later the version can be compared (re-rendered) or brought back in whole or in part.
   */
  saveVersion(label: string, origin: Origin): SavedVersion {
    if (this.closed) throw new Error('work store is closed')
    this.settleHead() // a saved version stands on its own snapshot, not on the journal
    const { head } = this.current
    const v: SavedVersion = { id: `v${this.versionList.length + 1}-${head.hash.slice(0, 8)}`, label: String(label).slice(0, 120) || `r${head.revision}`, hash: head.hash, revision: head.revision, at: new Date().toISOString(), origin }
    appendLine(join(this.dir, 'versions.jsonl'), v)
    this.versionList.push(v)
    return v
  }

  versions(): SavedVersion[] { return this.versionList.map(v => ({ ...v })) }

  /**
   * Bring a saved version back as a candidate: the typed commands that turn the current work into it
   * (diffOps), shown and adopted (wholly or partly) by a human like any other candidate. Nothing changes
   * until then. Same proposal twice → the same candidate.
   */
  offerVersion(id: string, by: Origin): QuarantineResult {
    const head = this.current.head
    const v = this.versionList.find(x => x.id === id)
    if (!v) return { ok: false, code: 'unknown-version', message: `no version ${id}`, head }
    const ops = diffOps(this.current.content, this.load(v.hash))
    if (!ops.length) return { ok: false, code: 'nothing-to-revert', message: 'the work already matches that version', head }
    if (ops.length > 500) return { ok: false, code: 'invalid-command', message: `bringing it back takes ${ops.length} commands (max 500)`, head }
    const origin = `tool:version(${v.id})`
    const same = this.pendingByPayload.get(payloadHash(origin, ops))
    if (same && same.status === 'pending') return { ok: false, code: 'conflict-pending', message: `already offered as candidate ${same.id}`, pending: same.id, reason: same.reason, head, duplicate: true }
    const commandId = `version-${v.id}-r${head.revision}`
    const cid = `pc-${createHash('sha256').update(commandId).digest('hex').slice(0, 12)}`
    const cand = {
      id: cid, origin, label: `back to "${v.label}" (r${v.revision})`, commandId,
      commandHash: createHash('sha256').update(canonical({ ops, origin, label: v.label })).digest('hex'),
      ops, base: { revision: head.revision, hash: head.hash },
      reason: { code: 'version', message: `${ops.length} change(s) from now back to the version saved at r${v.revision} by ${v.origin}${by !== v.origin ? ` (offered by ${by})` : ''}` },
      created: new Date().toISOString(),
    }
    this.appendPending({ kind: 'pending', cand })
    return { ok: false, code: 'conflict-pending', message: `offered as candidate ${cid}: adopt all or part of it`, pending: cid, reason: cand.reason, head }
  }

  private move(kind: 'undo' | 'redo', origin: string): CommitResult {
    const stack = kind === 'undo' ? this.undoStack : this.redoStack
    const s = stack.at(-1)
    if (!s) return { ok: false, code: `nothing-to-${kind}`, message: `nothing to ${kind}`, head: this.current.head }
    const from = kind === 'undo' ? s.to : s.from
    const to = kind === 'undo' ? s.from : s.to
    if (from !== this.head.hash) return { ok: false, code: 'history-mismatch', message: 'head is not the history top', head: this.current.head }
    // an AI or tool may only undo/redo its own step; a human may undo anything
    if (origin !== 'human' && s.origin !== origin) {
      return { ok: false, code: 'forbidden', message: `only a human or ${s.origin} can ${kind} "${s.label}"`, head: this.current.head }
    }
    // …and not over a person's decision: a step a human undid stays undone, one a human redid stays (only a human moves it back)
    if (origin !== 'human' && s.moved !== undefined && s.moved !== origin) {
      return { ok: false, code: 'forbidden', message: `${s.moved} ${kind === 'redo' ? 'undid' : 'redid'} "${s.label}"; only a human can ${kind} it now`, head: this.current.head }
    }
    try { this.load(to) } catch (e) { return { ok: false, code: 'snapshot-corrupt', message: (e as Error).message, head: this.current.head } }
    const seq = this.head.revision + 1
    this.append({ seq, kind, from, to, at: new Date().toISOString(), origin, label: `${kind}: ${s.label}` })
    this.head = { ...this.head, revision: seq, hash: to }
    this.writeHead()
    return { ok: true, head: { ...this.head }, changed: ['*'] }
  }

  undo(origin = 'human'): CommitResult {
    return this.move('undo', origin)
  }

  redo(origin = 'human'): CommitResult {
    return this.move('redo', origin)
  }
}

/**
 * Working side by side (V2-IMPL-76): a command made on an earlier revision, carried onto the head when nothing it
 * changes was changed since — a person moving one part while the AI tunes another. Two changes meet when they touch the
 * same thing, or one touches a whole node another touches a part of (`node:x` and `node:x#gain`); a layout move meets
 * only a move of the same node. After this the command meets the same rules as a fresh one (validation, protection).
 * Pure: over a store's head, content and journal (the TypeScript and the Rust store alike). Never for a command from
 * the future, one whose base is not in the journal given, or across a change that records no parts.
 */
export function rebaseCommand(cmd: Command, head: { revision: number; hash: string }, content: WorkContent, journal: JournalEntry[], registry: Registry):
    { ok: true; cmd: Command; over: number } | { ok: false; code: 'stale'; message: string; conflicts: string[] } {
  const no = (message: string, conflicts: string[] = []) => ({ ok: false as const, code: 'stale' as const, message, conflicts })
  if (cmd.expectedRevision === head.revision && cmd.expectedHash === head.hash) return { ok: true, cmd, over: 0 }
  if (cmd.expectedRevision > head.revision) return no('command expects a revision this work has not reached')
  const base = journal.find(j => j.seq === cmd.expectedRevision)
  if (!base || base.to !== cmd.expectedHash) return no("command base is not in this work's recent history")
  const since = journal.filter(j => j.seq > cmd.expectedRevision && j.seq <= head.revision)
  if (since.length !== head.revision - cmd.expectedRevision) return no('the history since then is not all here')
  if (since.some(j => !j.changed || j.changed.includes('*'))) return no('a change since then records no changed parts')
  let mine: string[]
  try { mine = [...applyOps(content, cmd.ops, registry, cmd.origin).changed] } catch (e) { return no(`does not apply on the head: ${(e as Error).message}`) }
  const meets = (a: string, b: string) => a === b || a.startsWith(b + '#') || b.startsWith(a + '#')
  const theirs = since.flatMap(j => j.changed!)
  const conflicts = [...new Set(mine.filter(k => theirs.some(t => k.startsWith('layout:') || t.startsWith('layout:') ? k === t : meets(k, t))))]
  if (conflicts.length) return no(`changed since by another hand: ${conflicts.slice(0, 6).join(', ')}`, conflicts)
  return { ok: true, cmd: { ...cmd, expectedRevision: head.revision, expectedHash: head.hash }, over: since.length }
}
