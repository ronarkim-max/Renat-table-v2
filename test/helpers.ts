import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { TestContext } from 'node:test'
import { CONFORMANCE_TOOL } from '../src/core/registry.ts'
import { PYTHON } from '../src/core/python-worker.ts'
import type { WorkStore } from '../src/core/store.ts'
import type { Command, Op } from '../src/core/types.ts'

export const FIXTURES = fileURLToPath(new URL('../contracts/lce-01/fixtures', import.meta.url))

export function tmp(t: TestContext, prefix = 'renat-test-'): string {
  const d = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(d, { recursive: true, force: true }))
  return d
}

export function py(code: string, input?: string): string {
  // UTF-8 both ways whatever the system's code page (Windows: cp949 would garble non-ASCII text)
  const r = spawnSync(PYTHON, ['-c', code], { encoding: 'utf8', input, timeout: 60_000, env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  if (r.status !== 0) throw new Error(r.stderr)
  return r.stdout
}

/** Write and seal a python3 module with the shared tool (author side). */
export function makeModule(dir: string, o: { id: string; title?: string; code: string; cls: string; ports: any[]; params: any[]; supports?: string[]; fixture: any; trust?: string; permissions?: any }): string {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'module.py'), o.code)
  const man = {
    lce: '01-draft.2',
    module: { id: o.id, version: '0.1.0', hash: '0'.repeat(64), title: o.title ?? o.id },
    source: { files: [{ path: 'module.py', sha256: '0'.repeat(64) }], entrypoint: `module:${o.cls}`, runtime: 'python3', abi: 'renat-module-py/0' },
    capabilities: ['test'], project_revision: null,
    dependencies: { lock: [{ name: 'numpy', version: '>=1.26', platform: 'any', sha256: null, license: 'BSD-3-Clause' }] },
    rights: { license: 'LicenseRef-owner-pending', author: 'test', provenance: 'test', trust: o.trust ?? 'ai-generated' },
    permissions: o.permissions ?? { network: false, filesystem: 'none', subprocess: false, devices: [] },
    resources: { cpu_s: 5, mem_mb: 512, wall_s: 3 }, side_effects: [],
    ports: o.ports, parameters: o.params,
    lifecycle: { supports: o.supports ?? ['init', 'step'], modes: ['batch'], deterministic: true, seed: 'unused', state_migration: 'reset' },
    tests: [{ id: 'fixture.json', kind: 'conformance' }], evidence: [],
  }
  writeFileSync(join(dir, 'module.json'), JSON.stringify(man, null, 1))
  writeFileSync(join(dir, 'fixture.json'), JSON.stringify(o.fixture, null, 1))
  py(`import sys; sys.path.insert(0, ${JSON.stringify(join(CONFORMANCE_TOOL, '..'))}); import lce_conformance as c; c.seal(${JSON.stringify(dir)})`)
  return dir
}

export function files(dir: string, names: string[]): Record<string, string> {
  return Object.fromEntries(names.map(n => [n, readFileSync(join(dir, n), 'utf8')]))
}

let n = 0
export function cmd(s: { current: { head: { revision: number; hash: string } } }, ops: Op[], extra: Partial<Command> = {}): Command {
  const h = s.current.head
  return { commandId: `t${process.pid}-${n++}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'test', ops, ...extra }
}

export const sig = (id: string, direction: 'in' | 'out', unit = '1', extra = {}) =>
  ({ id, direction, type: 'signal', unit, time_domain: 'control', timestamp: 'sample-index', latency_s: 0, buffering: 'block', ...extra })
