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
import { closeSync, existsSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { resolve } from 'node:path'
import { canonical } from './jcs.ts'
import { join } from 'node:path'
import { applyOps, contentHash, emptyWork, OpError, validate } from './document.ts'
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
}

/** Failure codes that mean "conflicts with the work as it is", as opposed to a malformed command. */
export const CONFLICT_CODES = new Set(['stale', 'protected', 'forbidden'])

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
}

type PendingLine =
  | { kind: 'pending'; cand: Omit<PendingCandidate, 'status' | 'resolved'> }
  | { kind: 'resolve'; id: string; decision: 'adopted' | 'rejected'; at: string; ops?: number[]; revision?: number }

export type QuarantineResult = CommitResult | { ok: false; code: 'conflict-pending'; message: string; pending: string; reason: PendingCandidate['reason']; head: WorkHead; duplicate?: boolean }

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
  const raw = readFileSync(path, 'utf8')
  const lines = raw.split('\n')
  let goodBytes = 0
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) { goodBytes += Buffer.byteLength(line) + (i < lines.length - 1 ? 1 : 0); continue }
    let e: T
    try {
      e = JSON.parse(line)
    } catch (err) {
      if (i === lines.length - 1 || (i === lines.length - 2 && lines[lines.length - 1] === '')) break
      throw err
    }
    each(e)
    goodBytes += Buffer.byteLength(line) + 1
  }
  if (goodBytes < Buffer.byteLength(raw)) {
    const fd = openSync(path, 'r+')
    try { ftruncateSync(fd, goodBytes); fsyncSync(fd) } finally { closeSync(fd) }
  }
}

export function appendLine(path: string, obj: unknown): void {
  const fd = openSync(path, 'a')
  try {
    writeSync(fd, JSON.stringify(obj) + '\n')
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** Work directories open in this process (the pid lock cannot tell two opens in one process apart). */
const OPEN = new Set<string>()

interface Step { from: string; to: string; label: string; origin: string; coalesceKey?: string; lastSeq: number }

function atomicWrite(path: string, data: string): void {
  const tmp = `${path}.tmp-${process.pid}`
  const fd = openSync(tmp, 'w')
  try {
    writeSync(fd, data)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, path)
}

export class WorkStore {
  readonly registry: Registry
  private journal: JournalEntry[] = []
  private undoStack: Step[] = []
  private redoStack: Step[] = []
  private byCommand = new Map<string, JournalEntry>()
  private pendingById = new Map<string, PendingCandidate>()
  private pendingByCommand = new Map<string, PendingCandidate>()
  private pendingByPayload = new Map<string, PendingCandidate>()
  private cache = new Map<string, WorkContent>()
  private head!: WorkHead
  private lockPath: string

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
    const c = emptyWork(workId, title)
    const h = s.writeSnapshot(c)
    s.append({ seq: 0, kind: 'init', from: null, to: h, at: new Date().toISOString(), origin: 'tool:create', label: 'create work' })
    s.head = { workId, branch: 'main', revision: 0, hash: h }
    s.writeHead()
    return s
  }

  /** Reopen: replay the journal, verify every snapshot hash and the module registry. */
  static open(dir: string): WorkStore {
    const s = new WorkStore(dir)
    s.lock()
    try {
      readJsonl<JournalEntry>(join(dir, 'journal.jsonl'), e => s.replay(e))
      const pp = join(dir, 'pending.jsonl')
      if (existsSync(pp)) readJsonl<PendingLine>(pp, e => s.replayPending(e))
      // every revision the history can return to must exist and verify, not only the head
      for (const e of s.journal) s.load(e.to)
      const last = s.journal.at(-1)
      if (!last) throw new Error('empty journal')
      const c = s.load(last.to)
      s.head = { workId: c.workId, branch: 'main', revision: last.seq, hash: last.to }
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
      let alive = false
      try { process.kill(pid, 0); alive = pid !== process.pid } catch { alive = false }
      if (alive) throw new Error(`work is open in process ${pid}`)
      writeFileSync(this.lockPath, String(process.pid))
    }
    OPEN.add(key)
  }

  close(): void {
    OPEN.delete(resolve(this.dir))
    rmSync(this.lockPath, { force: true })
  }

  private writeSnapshot(c: WorkContent): string {
    const h = contentHash(c)
    const p = join(this.dir, 'snapshots', `${h}.json`)
    if (!existsSync(p)) atomicWrite(p, JSON.stringify(c))
    this.cache.set(h, c)
    return h
  }

  load(hash: string): WorkContent {
    const hit = this.cache.get(hash)
    if (hit) return hit
    const c: WorkContent = JSON.parse(readFileSync(join(this.dir, 'snapshots', `${hash}.json`), 'utf8'))
    if (contentHash(c) !== hash) throw new Error(`snapshot ${hash} is corrupt`)
    this.cache.set(hash, c)
    return c
  }

  private append(e: JournalEntry): void {
    appendLine(join(this.dir, 'journal.jsonl'), e)
    this.replay(e)
  }

  private appendPending(e: PendingLine): void {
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
        this.undoStack.push({ from: e.from!, to: e.to, label: e.label, origin: e.origin, ...(e.coalesceKey ? { coalesceKey: e.coalesceKey } : {}), lastSeq: e.seq })
      }
      this.redoStack = []
    } else if (e.kind === 'undo') {
      const s = this.undoStack.pop()
      if (!s || s.to !== e.from) throw new Error(`journal undo at ${e.seq} does not match history`)
      this.redoStack.push(s)
    } else if (e.kind === 'redo') {
      const s = this.redoStack.pop()
      if (!s || s.from !== e.from) throw new Error(`journal redo at ${e.seq} does not match history`)
      this.undoStack.push({ ...s, lastSeq: e.seq })
    }
  }

  get current(): { head: WorkHead; content: WorkContent } {
    return { head: { ...this.head }, content: this.load(this.head.hash) }
  }

  history(): { undo: { label: string; origin: string }[]; redo: { label: string; origin: string }[]; journal: JournalEntry[] } {
    const v = (s: Step) => ({ label: s.label, origin: s.origin })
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
    const commandHash = createHash('sha256').update(canonical({ ops: cmd.ops, origin: cmd.origin, label: cmd.label })).digest('hex')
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
    const to = this.writeSnapshot(p.next)
    const seq = this.head.revision + 1
    this.append({
      seq, kind: 'commit', from: this.head.hash, to, at: new Date().toISOString(), origin: cmd.origin, label: cmd.label,
      commandId: cmd.commandId, commandHash, ...(cmd.coalesceKey ? { coalesceKey: cmd.coalesceKey } : {}), changed: p.changed,
      ...(adopts ? { adopts } : {}),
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
    const r = this.commit(cmd)
    if (r.ok || cmd.origin === 'human' || !CONFLICT_CODES.has(r.code)) return r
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
    return { ok: false, code: 'conflict-pending', message: `not applied (${r.code}: ${r.message}); kept as conflict-pending candidate ${id} for a human to adopt or reject`, pending: id, reason: cand.reason, head: this.current.head }
  }

  pending(all = false): PendingCandidate[] {
    const { content } = this.current
    return [...this.pendingById.values()].filter(c => all || c.status === 'pending').map(c => {
      const x = structuredClone(c)
      if (x.status === 'pending') {
        // nodes/edges the candidate itself adds count as present for its later ops
        const addedN = new Set<string>(), addedE = new Set<string>()
        const orphaned = x.ops.flatMap((op, i) => {
          const t = opTargets(op)
          const lost = t.nodes.some(n => !content.nodes[n] && !addedN.has(n)) || t.edges.some(e => !content.edges[e] && !addedE.has(e))
          if (op.op === 'addNode') addedN.add(op.node.id)
          if (op.op === 'connect') addedE.add(op.edge.id)
          return lost ? [i] : []
        })
        if (orphaned.length) x.orphaned = orphaned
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
