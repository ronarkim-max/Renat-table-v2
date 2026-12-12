/** Offline endurance check: simulated time, no device. Run with node scripts/history-soak.ts. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RtGraph } from '../src/core/rtgraph.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { LiveGraph } from '../src/core/rtswap.ts'
import { WorkStore } from '../src/core/store.ts'
import { RustWorkStore } from '../src/host/rust-store.ts'
import type { Op } from '../src/core/types.ts'

const root = mkdtempSync(join(tmpdir(), 'table-soak-'))
const seconds = Number(process.argv[2] ?? 3600)
assert.ok(Number.isInteger(seconds) && seconds >= 10 && seconds <= 86400 && seconds % 5 === 0)
const stores = RustWorkStore.available() ? [WorkStore, RustWorkStore] : [WorkStore]

function run(Store: typeof WorkStore | typeof RustWorkStore) {
  const dir = join(root, Store.name), start = performance.now()
  let s = Store.create(dir, 'soak', 'Soak')
  const hash = createHash('sha256'), live = new LiveGraph()
  const out = [new Float32Array(128), new Float32Array(128)]
  let callbacks = 0, peak = 0, swaps = 0, reopens = 0, largestHeap = 0
  function commit(ops: Op[], key?: string) {
    const h = s.current.head
    const result = s.commit({ commandId: 'step-' + h.revision, label: 'edit', origin: 'human',
      expectedRevision: h.revision, expectedHash: h.hash, ops, coalesceKey: key })
    assert.ok(result.ok)
    return result.head.hash
  }
  try {
    const module = (kind: string) => s.registry.native('renat.prim.' + kind).manifest.module.hash
    const graph: Op[] = [{ op: 'setClock', rate_hz: 100, duration_s: 8, audio_hz: 48000 }]
    for (const [id, kind, params] of [['saw', 'oscillator', { freq: 110, shape: 'saw', amp: .3 }],
      ['lp', 'filter', { freq: 950, q: 1 }], ['out', 'audio_out', { gain: .5 }]] as const) {
      const h = module(kind)
      graph.push({ op: 'pinModule', pin: s.registry.pinOf(h) }, { op: 'addNode', node: {
        id, module: h, params, label: id, seed: 0, protected: [], state: null, at: { x: 0, y: 0 },
        ...(id === 'out' ? {} : { domain: 'audio' as const }) } })
    }
    for (const [node, to, port] of [['saw', 'lp', 'in'], ['lp', 'out', 'left'], ['lp', 'out', 'right']] as const) {
      graph.push({ op: 'connect', edge: { id: 'feed-' + port, from: { node, port: 'out' }, to: { node: to, port } } })
    }
    commit(graph)
    for (let i = 0; i < seconds / 5; i++) {
      const value = 500 + (i % 4 === 3 ? i - 2 : i)
      const current = commit([{ op: 'setParam', node: 'lp', param: 'freq', value }], 'drag-' + Math.floor(i / 20))
      if ((i + 1) % 60 === 0) {
        s.saveVersion('five minutes ' + i, 'human')
        assert.ok(s.undo().ok && s.redo().ok)
        s.close()
        s = Store.open(dir)
        assert.equal(s.current.head.hash, current)
        reopens++
      }
      const plan = buildRtPlan(s.current.content, s.registry, null, true)
      assert.notEqual(live.set(new RtGraph(plan, 128)).kind, 'error')
      swaps++
      let energy = 0
      for (let block = 0; block < 1875; block++) {
        live.process(out, 128)
        callbacks++
        for (let k = 0; k < 128; k++) {
          const x = out[0]![k]!
          if (!Number.isFinite(x) || x !== out[1]![k]) throw new Error('nonfinite or stereo mismatch')
          peak = Math.max(peak, Math.abs(x))
          energy += x * x
        }
        hash.update(out[0]!)
      }
      assert.ok(energy > 0 && peak < 1)
      largestHeap = Math.max(largestHeap, process.memoryUsage().heapUsed)
    }
    assert.equal(callbacks * 128, 48000 * seconds)
    for (const v of s.versions()) assert.equal(s.load(v.hash).workId, 'soak')
    const result = { seconds, callbacks, swaps, reopens, audio: hash.digest('hex'), head: s.current.head.hash, peak }
    console.log(JSON.stringify({ store: Store.name, ...result, largestHeap, wallMs: Math.round(performance.now() - start) }))
    return result
  } finally { s.close() }
}

try {
  const results = stores.map(run)
  if (results.length === 2) assert.deepEqual(results[0], results[1])
} finally { rmSync(root, { recursive: true, force: true }) }
