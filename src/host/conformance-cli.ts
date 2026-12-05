/**
 * `npm run conformance [fixture dirs...] [--out report.json]`
 * Runs every shared LCE-01 fixture through Table's runtime and through the reference host, then
 * compares pass/fail, per-case failures and output digests (the joint compatibility criterion).
 */
import { readdirSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { referenceConformance, tableConformance } from '../core/conformance.ts'
import { isolationLevel } from '../core/python-worker.ts'

const args = process.argv.slice(2)
const outAt = args.indexOf('--out')
const out = outAt >= 0 ? args.splice(outAt, 2)[1] : null
const root = fileURLToPath(new URL('../../contracts/lce-01/fixtures', import.meta.url))
const dirs = args.length ? args : readdirSync(root).map(d => join(root, d)).filter(d => existsSync(join(d, 'fixture.json'))).sort()

const rows = []
for (const d of dirs) {
  const table = await tableConformance(d)
  const ref = referenceConformance(d)
  // digests are comparable where both runtimes passed the case; an unisolated reference run of an
  // isolation-only fixture fails by design and is reported, not compared
  const both = table.cases.filter(c => c.ok && ref.cases.find(x => x.id === c.id)?.ok)
  const digestsMatch = both.every(c => JSON.stringify(ref.cases.find(x => x.id === c.id)!.digest) === JSON.stringify(c.digest))
  rows.push({
    fixture: table.fixture,
    table: { passed: table.passed, isolation: [...new Set(table.cases.map(c => c.isolation))], fails: table.cases.flatMap(c => c.fails), wall_ms: table.cases.map(c => c.wall_ms) },
    reference: { passed: ref.passed, isolation: [...new Set(ref.cases.map(c => c.isolation))], fails: ref.cases.flatMap(c => c.fails) },
    digests_compared: both.length,
    digests_match: digestsMatch,
  })
}
const summary = { isolation_available: isolationLevel(), all_table_passed: rows.every(r => r.table.passed), all_digests_match: rows.every(r => r.digests_match), rows }
if (out) writeFileSync(out, JSON.stringify(summary, null, 1))
console.log(JSON.stringify(summary, null, 1))
process.exitCode = summary.all_table_passed && summary.all_digests_match ? 0 : 1
