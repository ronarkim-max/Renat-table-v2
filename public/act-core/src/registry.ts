// Metadata-only registry adapter for the standalone Act release.
// No module loading, filesystem access, subprocesses or kernel execution.
import {checkManifestShape} from './contract.ts'
import type {Manifest, ModulePin} from './types.ts'
export interface ModuleEntry {manifest: Manifest; kind: 'native' | 'stored'; archived?: boolean}
export class Registry {
  #entries = new Map<string, ModuleEntry>()
  constructor(entries: readonly ModuleEntry[]) {
    for (const entry of entries) {
      const m = entry.manifest
      checkManifestShape(m)
      if (m.module.id === 'renat.prim.faust') throw new Error('Faust requires the full Table host; unavailable in Act Core')
      if (this.#entries.has(m.module.hash)) throw new Error('duplicate manifest hash')
      this.#entries.set(m.module.hash, structuredClone(entry))
    }
  }
  get(hash: string): ModuleEntry | undefined {
    const e = this.#entries.get(hash)
    return e ? structuredClone(e) : undefined
  }
  list(): ModuleEntry[] { return [...this.#entries.values()].map(e => structuredClone(e)) }
  pinOf(hash: string): ModulePin {
    const e = this.get(hash)
    if (!e) throw new Error('unknown module hash')
    const {id,version} = e.manifest.module
    return {id,version,hash,runtime:e.manifest.source.runtime}
  }
}
