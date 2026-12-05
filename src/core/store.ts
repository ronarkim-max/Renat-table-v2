/**
 * Work store: the single mechanism for save, revision, undo/redo, reopen and crash recovery.
 *
 *   <work>/snapshots/<sha256>.json   immutable content snapshots (content-addressed, deduplicated)
 *   <work>/journal.jsonl             append-only, fsync'd: every commit / undo / redo
 *   <work>/work.json                 head pointer (atomic rename); the journal wins if they disagree
 *   <work>/modules/<module.hash>/    project module registry (see registry.ts)
 *
 * Every accepted command is durable before it is acknowledged. Undo is a new revision whose content
 * is an earlier snapshot, so undo/redo survive reopen and AI and human edits share one history.
 */
import { createHash } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { resolve } from 'node:path'
import { canonical } from './jcs.ts'
import { join } from 'node:path'
import { applyOps, contentHash, emptyWork, OpError, validate } from './document.ts'
import { Registry } from './registry.ts'
import type { Command, CommitResult, Issue, WorkContent, WorkHead } from './types.ts'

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
      const jp = join(dir, 'journal.jsonl')
      const raw = readFileSync(jp, 'utf8')
      const lines = raw.split('\n')
      let goodBytes = 0
      for (const [i, line] of lines.entries()) {
        if (!line.trim()) { goodBytes += Buffer.byteLength(line) + (i < lines.length - 1 ? 1 : 0); continue }
        let e: JournalEntry
        try {
          e = JSON.parse(line)
        } catch (err) {
          // a torn final line (crash mid-append) was never acknowledged: cut it off so later appends
          // start on a clean line; a bad line anywhere earlier is corruption
          if (i === lines.length - 1 || (i === lines.length - 2 && lines[lines.length - 1] === '')) break
          throw err
        }
        s.replay(e)
        goodBytes += Buffer.byteLength(line) + 1
      }
      if (goodBytes < Buffer.byteLength(raw)) {
        const fd = openSync(jp, 'r+')
        try { ftruncateSync(fd, goodBytes); fsyncSync(fd) } finally { closeSync(fd) }
      }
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
    const fd = openSync(join(this.dir, 'journal.jsonl'), 'a')
    try {
      writeSync(fd, JSON.stringify(e) + '\n')
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    this.replay(e)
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
    })
    this.head = { ...this.head, revision: seq, hash: to }
    this.writeHead()
    return { ok: true, head: { ...this.head }, changed: p.changed }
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
