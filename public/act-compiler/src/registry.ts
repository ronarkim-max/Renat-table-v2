/** In-memory manifest-only adapter. No module execution, file loading or native kernels. */
import { checkManifestShape } from './contract.ts'
import type { Manifest, ModulePin } from './types.ts'
export interface ModuleEntry { manifest: Manifest; kind: 'native'|'stored'; archived?: boolean }
export class Registry {
  private entries = new Map<string,ModuleEntry>()
  constructor(manifests: Manifest[]) {
    for (const man of manifests) {
      checkManifestShape(man)
      if (this.entries.has(man.module.hash)) throw new Error('Duplicate module hash')
      if (man.module.id === 'renat.prim.faust') throw new Error('Faust requires the full Table runtime')
      this.entries.set(man.module.hash,{manifest:structuredClone(man),kind:'stored'})
    }
  }
  list(): ModuleEntry[] { return [...this.entries.values()] }
  get(hash:string): ModuleEntry|undefined { return this.entries.get(hash) }
  pinOf(hash:string): ModulePin {
    const e=this.get(hash)
    if(!e) throw new Error('Unknown module hash')
    const m=e.manifest
    return {id:m.module.id,version:m.module.version,hash:m.module.hash,runtime:m.source.runtime}
  }
}
