/**
 * Every pinned version of mesh_view keeps its motion's sound (independent review 2026-12-10, A1): the physics
 * runs in rust/renat-ir motion.rs, outside the hash-locked TypeScript kernels, switched by version flags; a
 * change there could silently alter old works. Here each version 0.1.6..current renders the same small form with
 * every motion feature it has (solid, bounce, a moving solid, friction, a crowd), and the digests of what it
 * gives sound-wise (hits, impact, centre) are compared with test/fixtures/motion-golden.json.
 * A deliberate change of a version's motion is a new version; to re-record after one: RENAT_UPDATE_GOLDEN=1.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { ARCHIVE } from '../src/core/primitives-archive/index.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { Session } from '../src/host/session.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

const FIX = fileURLToPath(new URL('./fixtures/motion-golden.json', import.meta.url))
const digest = (v: unknown) => v instanceof Float64Array ? createHash('sha256').update(Buffer.from(v.buffer, v.byteOffset, v.byteLength)).digest('hex').slice(0, 24) : null

test('mesh_view: each version\'s motion sounds as recorded (hits, impact, centre)', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const s = Session.create(join(tmp(t), 'w'), 'mg', 'Motion golden'); t.after(() => s.close())
  const reg = s.store.registry
  const cur = reg.native('renat.prim.mesh_view').manifest
  const versions = [...ARCHIVE.filter(a => a.manifest.module.id === 'renat.prim.mesh_view').map(a => a.manifest), cur]
    .filter(m => { const [, b, c] = m.module.version.split('.').map(Number); return b! > 1 || c! >= 6 })
  const H = (m: string) => reg.native(`renat.prim.${m}`).manifest.module.hash
  const ops: Op[] = [...['sweep_tube', 'oscillator'].map(m => ({ op: 'pinModule', pin: reg.pinOf(H(m)) }) as Op),
    ...versions.map(m => ({ op: 'pinModule', pin: reg.pinOf(m.module.hash) }) as Op),
    { op: 'setClock', rate_hz: 200, duration_s: 2 } as Op,
    { op: 'addNode', node: { id: 'form', module: H('sweep_tube'), label: 'form', params: { segments: 12, sides: 8, radius: 0.6, turns: 1, height: 0.8, tube: 0.15, depth: 0 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'addNode', node: { id: 'lfo', module: H('oscillator'), label: 'lfo', params: { freq: 0.7, amp: 0.5 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }]
  let k = 0
  for (const m of versions) {
    const has = (p: string) => m.parameters.some(x => x.id === p)
    const params: Record<string, unknown> = { motion: 'vec3(s1, 0.0, -9.8) + l * 4.0', motion_hz: 240, damping: 0.4 }
    if (has('solid')) params.solid = 'p.z + 0.6 - 0.6 * (p.x * p.x + p.y * p.y) - s2 * 0.2' // a bowl: sliding (friction) changes the contacts
    if (has('bounce')) params.bounce = 0.4
    if (has('friction')) params.friction = 0.1
    if (has('spacing')) params.spacing = 0.12
    const id = `v${k++}`
    ops.push({ op: 'addNode', node: { id, module: m.module.hash, label: m.module.version, params: params as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
      { op: 'connect', edge: { id: `m${id}`, from: { node: 'form', port: 'mesh' }, to: { node: id, port: 'mesh' } } },
      { op: 'connect', edge: { id: `a${id}`, from: { node: 'lfo', port: 'out' }, to: { node: id, port: 's1' } } },
      { op: 'connect', edge: { id: `b${id}`, from: { node: 'lfo', port: 'out' }, to: { node: id, port: 's2' } } })
  }
  const h = s.store.current.head
  const r0 = s.commit({ commandId: 'mg', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'versions', ops })
  assert.ok(r0.ok, JSON.stringify(r0))
  const r = await s.render()
  const got: Record<string, Record<string, string | null>> = {}
  versions.forEach((m, i) => {
    const n = r.nodes[`v${i}`]!
    assert.equal(n.status, 'ok', `${m.module.version}: ${n.error}`)
    got[m.module.version] = Object.fromEntries(['hits', 'impact', 'centre_x', 'centre_y', 'centre_z'].filter(p => p in n.outputs).map(p => [p, digest(n.outputs[p])]))
  })
  // the record is meaningful: the versions with a solid do collide
  const hitsOf = (i: number) => (r.nodes[`v${i}`]!.outputs['hits'] as Float64Array | undefined)?.reduce((a, b) => a + b, 0) ?? 0
  assert.ok(versions.some((_, i) => hitsOf(i) > 10), 'the form hits the solid')
  if (process.env.RENAT_UPDATE_GOLDEN === '1' || !existsSync(FIX)) {
    if (!existsSync(FIX) && process.env.RENAT_UPDATE_GOLDEN !== '1') assert.fail(`no ${FIX}: record it with RENAT_UPDATE_GOLDEN=1`)
    writeFileSync(FIX, JSON.stringify(got, null, 1) + '\n'); return
  }
  const want = JSON.parse(readFileSync(FIX, 'utf8')) as typeof got
  for (const [v, d] of Object.entries(want)) assert.deepEqual(got[v], d, `mesh_view ${v}: its motion changed (a deliberate change is a new version)`)
})
