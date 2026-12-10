/** The realtime callback allocates nothing in steady state (heap growth per callback ~0), measured with --expose-gc in a child process. */
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'

test('steady-state realtime paths do not grow the heap (clusters, ahead reads, repeat with fade, monitor, guard, a jump in progress)', () => {
  const r = spawnSync(process.execPath, ['--expose-gc', fileURLToPath(new URL('./probes/alloc-probe.ts', import.meta.url))], { encoding: 'utf8', timeout: 120_000 })
  assert.equal(r.status, 0, r.stderr)
  const { paths } = JSON.parse(r.stdout.trim().split('\n').at(-1)!)
  for (const [name, bytes] of Object.entries(paths as Record<string, number>)) assert.ok(bytes < 1, `${name}: ${bytes.toFixed(2)} bytes per callback`)
})
