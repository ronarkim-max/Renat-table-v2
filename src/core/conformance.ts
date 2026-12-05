/**
 * Table-side LCE-01 conformance: the shared tool says WHAT to run (`plan`) and judges the result
 * (`score`); Table executes every op through its own managed worker and isolation. Checks and digests
 * therefore have one implementation, and the reference host and Table are compared on equal terms.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PythonWorker, PYTHON, WorkerError } from './python-worker.ts'
import { CONFORMANCE_TOOL, verifyStored } from './registry.ts'

export const TABLE_HOST_LABEL = 'renat-table-v2/python-worker(serve)'

function tool(args: string[]): any {
  const r = spawnSync(PYTHON, ['-I', CONFORMANCE_TOOL, ...args], { encoding: 'utf8', timeout: 120_000 })
  if (r.status !== 0) throw new Error(`shared tool ${args[0]} failed: ${(r.stderr || String(r.error)).slice(-800)}`)
  return JSON.parse(r.stdout)
}

export interface ConformanceReport {
  lce: string
  fixture: string
  host: string
  passed: boolean
  cases: { id: string; ok: boolean; fails: string[]; isolation: string | null; wall_ms: number | null; digest: Record<string, string> | null }[]
  load_error?: string
}

export async function tableConformance(moduleDir: string): Promise<ConformanceReport> {
  const plan = tool(['plan', moduleDir])
  const runs: Record<string, any> = {}
  let loadError: string | null = plan.load_error ?? null
  if (!loadError) {
    const man = verifyStored(moduleDir)
    for (const c of plan.cases) {
      const t0 = performance.now()
      let w: PythonWorker | null = null
      try {
        w = new PythonWorker(plan.module_dir, man)
        await w.start()
        const results = []
        for (const op of c.ops) results.push(await w.call(op))
        runs[c.id] = { results, isolation: w.isolation, wall_ms: Math.round(performance.now() - t0) }
      } catch (e) {
        const iso = e instanceof WorkerError && e.code === 'isolation-required' ? 'none' : (w?.isolation ?? 'none')
        runs[c.id] = { results: [], isolation: iso, fatal: (e as Error).message, wall_ms: Math.round(performance.now() - t0) }
      } finally {
        w?.kill()
      }
    }
  }
  const dir = mkdtempSync(join(tmpdir(), 'renat-conf-'))
  try {
    writeFileSync(join(dir, 'runs.json'), JSON.stringify({ runs, load_error: loadError }))
    return tool(['score', moduleDir, join(dir, 'runs.json'), '--host', TABLE_HOST_LABEL])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Reference-host report for the same fixture (unisolated reference CLI). */
export function referenceConformance(moduleDir: string): ConformanceReport {
  const dir = mkdtempSync(join(tmpdir(), 'renat-ref-'))
  try {
    const out = join(dir, 'ref.json')
    const r = spawnSync(PYTHON, ['-I', CONFORMANCE_TOOL, moduleDir, '--out', out], { encoding: 'utf8', timeout: 120_000 })
    if (r.status !== 0) throw new Error(r.stderr)
    return JSON.parse(readFileSync(out, 'utf8'))[0]
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
