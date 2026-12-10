/**
 * Run every creative trial (scripts/trials/*.ts) on temporary works and report which ran through.
 *   node scripts/run-trials.ts          (npm run trials; a few minutes; the LCE trial needs Python isolation)
 * Each trial prints its own measurements; this only checks they still run on the current code.
 */
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = fileURLToPath(new URL('./trials/', import.meta.url))
const rows: { trial: string; ok: boolean; seconds: number; tail?: string }[] = []
for (const f of readdirSync(dir).filter(x => x.endsWith('.ts')).sort()) {
  const t = performance.now()
  const r = spawnSync(process.execPath, [join(dir, f), join(mkdtempSync(join(tmpdir(), 'renat-trial-')), 'w')], { encoding: 'utf8', timeout: 300_000 })
  const ok = r.status === 0
  rows.push({ trial: f, ok, seconds: +((performance.now() - t) / 1000).toFixed(1), ...(ok ? {} : { tail: (r.stderr || r.stdout || '').slice(-400) }) })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${f} (${rows.at(-1)!.seconds} s)`)
}
console.log(JSON.stringify({ passed: rows.every(r => r.ok), trials: rows.length, failed: rows.filter(r => !r.ok) }))
process.exit(rows.every(r => r.ok) ? 0 : 1)
