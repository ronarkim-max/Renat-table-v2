/**
 * Commit cost of the two work stores (same work, same commands): `node scripts/store-bench.ts [nodes] [commits]`.
 * The TypeScript WorkStore in this process, and the Rust store (rust/renat-core) through the synchronous
 * bridge the host uses (the default where the engine is built). Each commit is durable (fsync) in both.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkStore } from '../src/core/store.ts'
import { RustWorkStore } from '../src/host/rust-store.ts'
import type { Op } from '../src/core/types.ts'

const N = Number(process.argv[2] ?? 40), C = Number(process.argv[3] ?? 300)
const out: Record<string, unknown> = { nodes: N, commits: C }
for (const [name, make] of [['ts', (d: string) => WorkStore.create(d, 'b')], ['rust', (d: string) => RustWorkStore.create(d, 'b')]] as const) {
  if (name === 'rust' && !RustWorkStore.available()) { out.rust = 'not built'; continue }
  const dir = mkdtempSync(join(tmpdir(), 'renat-sb-'))
  const s = make(dir) as WorkStore | RustWorkStore
  const H = s.registry.native('renat.prim.oscillator').manifest.module.hash
  let k = 0
  const commit = (ops: Op[]) => { const h = s.current.head; const r = s.commit({ commandId: `c${k++}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'b', ops }); if (!r.ok) throw new Error(JSON.stringify(r)) }
  commit([{ op: 'pinModule', pin: s.registry.pinOf(H) }, ...Array.from({ length: N }, (_, i) => ({ op: 'addNode', node: { id: `o${i}`, module: H, label: 'o', params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }) as Op)])
  const t: number[] = []
  for (let i = 0; i < C; i++) { const t0 = performance.now(); commit([{ op: 'setParam', node: `o${i % N}`, param: 'freq', value: 100 + i }]); t.push(performance.now() - t0) }
  t.sort((a, b) => a - b)
  const u0 = performance.now(); for (let i = 0; i < 20; i++) s.undo('human'); const undoMs = (performance.now() - u0) / 20
  out[name] = { commit_ms_median: +t[Math.floor(C / 2)]!.toFixed(2), commit_ms_p95: +t[Math.floor(C * 0.95)]!.toFixed(2), undo_ms_mean: +undoMs.toFixed(2), head: s.current.head.revision }
  s.close(); rmSync(dir, { recursive: true, force: true })
}
console.log(JSON.stringify(out))
