/**
 * Product-path smoke test for a real machine (used for the Windows/WSL2 check):
 *   node scripts/smoke-session.ts [--out report.json]
 * Creates a work in a temp dir, proposes the shared damped_spring module as a live capability
 * (shared-tool validation + isolated conformance), applies it as a human, edits, captures state,
 * reopens without any AI and compares outputs. No network, nothing outside the temp dir.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, platform } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Session } from '../src/host/session.ts'
import { isolationLevel } from '../src/core/python-worker.ts'

const fx = fileURLToPath(new URL('../contracts/lce-01/fixtures/damped_spring', import.meta.url))
const out = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : null
const dir = mkdtempSync(join(tmpdir(), 'renat-smoke-'))
const r: any = { platform: platform(), node: process.version, isolation: isolationLevel(), steps: {} }
const sig = (s: Session, id: string) => Array.from(((s as any).lastRender?.result.nodes[id]?.outputs.position as Float64Array) ?? [])
try {
  let s = Session.create(join(dir, 'w'), 'smoke')
  const osc = s.store.registry.native('renat.prim.oscillator').manifest.module.hash
  let h = s.store.current.head
  s.commit({ commandId: 'a', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'source', ops: [
    { op: 'pinModule', pin: s.store.registry.pinOf(osc) },
    { op: 'addNode', node: { id: 'push', module: osc, label: 'Push', params: { freq: 0.5, amp: 10 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }] })
  const files = Object.fromEntries(['module.json', 'module.py', 'fixture.json'].map(f => [f, readFileSync(join(fx, f), 'utf8')]))
  let t = performance.now()
  const p = await s.propose({ intent: 'spring driven by the push', origin: 'ai:smoke-test', files, suggest: { node: { id: 'spring' }, connect: [{ from: { node: 'push', port: 'out' }, to: { node: '$new', port: 'force' } }] } })
  r.steps.propose = { status: p.status, error: p.error, ms: Math.round(performance.now() - t), isolation: p.evidence.isolation, cases: p.evidence.conformance?.cases.map(c => c.ok) }
  h = s.store.current.head
  const a = s.apply(p.id, 'human', { revision: h.revision, hash: h.hash })
  t = performance.now()
  const r1 = await s.render()
  r.steps.apply_render = { ok: a.ok, status: r1.nodes.spring?.status, error: r1.nodes.spring?.error, ms: Math.round(performance.now() - t) }
  h = s.store.current.head
  s.commit({ commandId: 'b', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'stiffer', ops: [{ op: 'setParam', node: 'spring', param: 'stiffness', value: 90 }] })
  t = performance.now()
  await s.render()
  r.steps.edit_render_ms = Math.round(performance.now() - t)
  h = s.store.current.head
  const cap = await s.captureState('spring', 3, 'human', { revision: h.revision, hash: h.hash })
  const before = sig(s, 'spring')
  await s.render()
  const after = sig(s, 'spring')
  r.steps.capture = { ok: cap.ok }
  const head = s.store.current.head
  s.close()
  s = Session.open(join(dir, 'w'))
  await s.render()
  r.steps.reopen = { same_head: JSON.stringify(s.store.current.head) === JSON.stringify(head), same_output: JSON.stringify(sig(s, 'spring')) === JSON.stringify(after), outputs_changed_by_capture: JSON.stringify(before) !== JSON.stringify(after) }
  r.steps.undo = s.undo().ok
  s.close()
  r.passed = r.steps.propose.status === 'validated' && a.ok && r.steps.apply_render.status === 'ok' && cap.ok && r.steps.reopen.same_head && r.steps.reopen.same_output && r.steps.undo
} catch (e) {
  r.error = (e as Error).stack
  r.passed = false
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log(JSON.stringify(r, null, 1))
if (out) writeFileSync(out, JSON.stringify(r, null, 1))
process.exitCode = r.passed ? 0 : 1
