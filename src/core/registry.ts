/**
 * Capability registry: one content-addressed table of modules, whatever their runtime.
 * - native primitives come from code (src/core/primitives.ts)
 * - stored modules live in `<work>/modules/<module.hash>/` (manifest + pinned sources), copied in on
 *   admission. A work therefore carries every module it uses: reopen needs no network, no RENAT AI
 *   and no external program. Adding a module never rebuilds or edits the core.
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkManifestShape, ContractError } from './contract.ts'
import { archivedPrimitives, manifestHash, primitives, type Instance } from './primitives.ts'
import { parseStrict } from './jcs.ts'
import { runTool } from './python-worker.ts'
import type { Manifest, ModulePin } from './types.ts'

export const CONFORMANCE_TOOL = fileURLToPath(new URL('../../contracts/lce-01/tools/lce_conformance.py', import.meta.url))

export interface ModuleEntry {
  manifest: Manifest
  kind: 'native' | 'stored'
  /** stored modules: directory holding module.json and sources */
  dir?: string
  /** native modules: kernel factory */
  create?: () => Instance
  source?: string
  /** native modules: realtime kernel key (`<Class>` or `<Class>@<version>` for an archived version) */
  kernelKey?: string
  /** an earlier native version kept for old pins: resolves by hash, not offered as new */
  archived?: boolean
}

const sha256File = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex')

/** Verify a stored module directory without Python: JCS manifest hash + every source file hash. */
export function verifyStored(dir: string): Manifest {
  let man: Manifest
  try { man = parseStrict(readFileSync(join(dir, 'module.json'), 'utf8')) as Manifest } catch (e) { throw new ContractError('manifest', (e as Error).message) }
  checkManifestShape(man)
  const root = resolve(dir)
  for (const f of man.source.files) {
    const p = resolve(dir, f.path)
    if (!p.startsWith(root + sep)) throw new ContractError('manifest', `source path escapes module dir: ${f.path}`)
    if (!existsSync(p) || sha256File(p) !== f.sha256) throw new ContractError('hash', `source file hash mismatch: ${f.path}`)
  }
  if (manifestHash(man) !== man.module.hash) throw new ContractError('hash', 'module.hash mismatch (manifest changed after sealing)')
  // nothing executable may sit beside the sealed files (e.g. a planted __pycache__/*.pyc)
  const allowed = new Set(['module.json', 'fixture.json', ...man.source.files.map(f => f.path)])
  const walk = (rel: string) => {
    for (const ent of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${ent.name}` : ent.name
      if (ent.isDirectory()) walk(r)
      else if (!allowed.has(r)) throw new ContractError('unlisted', `unlisted file in module dir: ${r}`)
    }
  }
  walk('')
  return man
}

/** Full contract validation by the shared tool (JSON Schema + hashes). Returns the error text or null. */
export function validateWithSharedTool(dir: string): { ok: true; plan: any } | { ok: false; error: string } {
  const r = runTool('plan', [dir])
  if (r.status !== 0) return { ok: false, error: `shared tool failed: ${(r.stderr || String(r.error)).slice(-800)}` }
  const plan = JSON.parse(r.stdout)
  if (plan.load_error) return { ok: false, error: plan.load_error }
  return { ok: true, plan }
}

export class Registry {
  private entries = new Map<string, ModuleEntry>()

  readonly storeDir: string | null

  constructor(storeDir: string | null, snapshot?: Registry) {
    this.storeDir = storeDir
    if (snapshot) {
      if (storeDir) throw new Error('trial registries cannot own a module store')
      this.entries = new Map(snapshot.entries)
      return
    }
    for (const p of [...primitives(), ...archivedPrimitives()]) {
      if (this.entries.has(p.manifest.module.hash)) continue // the current version wins a (never expected) tie
      this.entries.set(p.manifest.module.hash, { manifest: p.manifest, kind: 'native', create: p.create, source: p.source, kernelKey: p.kernelKey, ...(p.archived ? { archived: true } : {}) })
    }
    if (storeDir && existsSync(storeDir)) {
      for (const h of readdirSync(storeDir)) {
        if (!/^[0-9a-f]{64}$/.test(h)) continue
        const dir = join(storeDir, h)
        const man = verifyStored(dir)
        if (man.module.hash !== h) throw new ContractError('hash', `module store entry ${h} holds ${man.module.hash}`)
        this.entries.set(h, { manifest: man, kind: 'stored', dir })
      }
    }
  }

  get(hash: string): ModuleEntry | undefined {
    return this.entries.get(hash)
  }

  /** Never put a temporary directory into the live registry, even during an
   * asynchronous trial. Existing entries are shared, only the index is copied. */
  forProposal(dir: string, expectedHash: string): { registry: Registry; entry: ModuleEntry } {
    const manifest = verifyStored(dir)
    if (manifest.module.hash !== expectedHash) throw new ContractError('hash', 'proposal differs from the validated module')
    const registry = new Registry(null, this)
    const entry = this.get(expectedHash) ?? { manifest, kind: 'stored' as const, dir }
    registry.entries.set(expectedHash, entry)
    return { registry, entry }
  }

  list(): ModuleEntry[] {
    return [...this.entries.values()]
  }

  /** Latest native primitive by module id (for palettes and tests). */
  native(id: string): ModuleEntry {
    const e = this.list().find(x => x.kind === 'native' && !x.archived && x.manifest.module.id === id)
    if (!e) throw new Error(`no native primitive ${id}`)
    return e
  }

  pinOf(hash: string): ModulePin {
    const e = this.get(hash)
    if (!e) throw new ContractError('unknown-module', `module ${hash} not in registry`)
    const m = e.manifest
    return { id: m.module.id, version: m.module.version, hash: m.module.hash, runtime: m.source.runtime }
  }

  /**
   * Admit a sealed module directory: shared-tool validation, then a verified copy into the store.
   * The copy is staged next to the store and renamed into place (no half-written entries).
   */
  admit(srcDir: string, expectedHash?: string): ModuleEntry {
    if (!this.storeDir) throw new Error('registry has no module store')
    const v = validateWithSharedTool(srcDir)
    if (!v.ok) throw new ContractError('invalid-module', v.error)
    const man = verifyStored(srcDir)
    if (expectedHash !== undefined && man.module.hash !== expectedHash) throw new ContractError('hash', 'validated module changed')
    if (man.source.runtime !== 'python3') throw new ContractError('runtime', `runtime ${man.source.runtime} is not executable by this Table build yet`)
    const existing = this.get(man.module.hash)
    if (existing) return existing
    mkdirSync(this.storeDir, { recursive: true })
    const tmp = join(this.storeDir, `.admit-${process.pid}-${Date.now()}`)
    mkdirSync(tmp)
    try {
      cpSync(join(srcDir, 'module.json'), join(tmp, 'module.json'))
      for (const f of man.source.files) {
        mkdirSync(resolve(tmp, f.path, '..'), { recursive: true })
        cpSync(join(srcDir, f.path), join(tmp, f.path))
      }
      if (existsSync(join(srcDir, 'fixture.json'))) cpSync(join(srcDir, 'fixture.json'), join(tmp, 'fixture.json'))
      if (verifyStored(tmp).module.hash !== man.module.hash) throw new ContractError('hash', 'module changed during copy')
      const final = join(this.storeDir, man.module.hash)
      renameSync(tmp, final)
      const entry: ModuleEntry = { manifest: man, kind: 'stored', dir: final }
      this.entries.set(man.module.hash, entry)
      return entry
    } catch (e) {
      rmSync(tmp, { recursive: true, force: true })
      throw e
    }
  }
}
