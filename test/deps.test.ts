/**
 * A generated module's own dependencies (V2-IMPL-91): licences read from the packages themselves, wheels only,
 * content-addressed and reused, mounted read-only in the module's sandbox. The network part is skipped offline.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { licenseOf, permissive, resolveDeps } from '../src/host/deps.ts'
import { depsDirFor, depsKey } from '../src/core/python-worker.ts'
import { tmp } from './helpers.ts'

test('licences: the declared expression, else the licence line, else the classifiers; copyleft is not permissive', () => {
  assert.equal(licenseOf('Name: a\nLicense-Expression: MIT\nLicense: whatever'), 'MIT')
  assert.equal(licenseOf('Name: a\nLicense: BSD-3-Clause'), 'BSD-3-Clause')
  assert.equal(licenseOf('Name: a\nClassifier: License :: OSI Approved :: Apache Software License'), 'Apache Software License')
  assert.equal(licenseOf('Name: a'), 'unknown')
  assert.ok(permissive('MIT') && permissive('BSD-3-Clause') && permissive('Apache-2.0'))
  assert.ok(!permissive('GPL-3.0-or-later') && !permissive('LGPLv3') && !permissive('unknown'))
  assert.equal(depsKey([{ name: 'B', version: '1' }, { name: 'a', version: '2' }]), depsKey([{ name: 'a', version: '2' }, { name: 'b', version: '1' }]))
})

test('a real dependency (six, MIT) resolves once into its own folder, is reused, and the worker finds it', { skip: process.platform === 'win32' && 'WSL path not built yet' }, async t => {
  process.env.RENAT_DEPS_ROOT = join(tmp(t), 'deps')
  const man = { dependencies: { lock: [{ name: 'numpy', version: '>=1.26', platform: 'any' }, { name: 'six', version: '==1.17.0', platform: 'any' }] } } as any
  const r = await resolveDeps(man)
  if (!r.ok && r.code === 'deps-failed' && /network|resolve|connection|index/i.test(r.message)) return t.skip('no package index reachable')
  assert.ok(r.ok, JSON.stringify(r))
  if (!r.ok) return
  assert.deepEqual(r.packages.map(p => [p.name, p.license]), [['six', 'MIT']])
  assert.ok(r.dir && existsSync(join(r.dir, 'six.py')), 'the wheel is unpacked in its own folder')
  assert.ok(!existsSync(join(r.dir!, 'numpy')), 'the base numpy is not copied')
  const again = await resolveDeps(man)
  assert.ok(again.ok && again.cached && again.dir === r.dir)
  // the folder is a pure function of the lock: the module's worker finds the same one to mount
  assert.equal(depsDirFor({ dependencies: man.dependencies } as any), r.dir)
})
