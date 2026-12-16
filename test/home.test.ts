import { test } from 'node:test'
import assert from 'node:assert/strict'
import { safeFolder } from '../src/host/home.ts'

test('a typed work name becomes a safe folder name, never a path', () => {
  assert.equal(safeFolder('밤의 소리'), '밤의 소리')
  assert.equal(safeFolder('  a/b\\c:d  '), 'a b c d')
  assert.equal(safeFolder('../../etc'), 'etc')
  assert.ok(!safeFolder('..')?.startsWith('.'))
  assert.equal(safeFolder('예제'), null)   // the examples' folder is not a name for a new work
  assert.equal(safeFolder('   '), null)
  assert.equal(safeFolder('night. '), 'night')
  assert.equal(safeFolder('CON'), null)
  assert.equal(safeFolder('x'.repeat(200))!.length, 80)
})
