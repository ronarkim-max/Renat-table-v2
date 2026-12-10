/**
 * Versions: the host uses a Rust engine only when its handshake (protocol, expression language, work
 * schema, native ABI) matches src/core/versions.ts; otherwise it says why and stays on TypeScript.
 */
import assert from 'node:assert/strict'
import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { engineMismatch, VERSIONS } from '../src/core/versions.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { tmp } from './helpers.ts'

test('engine handshake: a matching engine is used; another protocol or language is refused with the reason', { skip: process.platform === 'win32' && 'shell script engine' }, t => {
  assert.equal(engineMismatch({ protocol: VERSIONS.engine_protocol, ir: VERSIONS.ir, work_schema: VERSIONS.work_schema, native_abi: VERSIONS.native_abi }), null)
  assert.match(engineMismatch({ protocol: 'renat-engine/0', ir: VERSIONS.ir, work_schema: VERSIONS.work_schema, native_abi: VERSIONS.native_abi })!, /protocol renat-engine\/0 where the host speaks renat-engine\/1/)
  assert.match(engineMismatch({})!, /expression language \(none\)/)
  const dir = tmp(t), fake = join(dir, 'old-engine')
  writeFileSync(fake, `#!/bin/sh\necho '{"id":1,"ok":true,"engine":"renat-dsp","protocol":"renat-engine/1","ir":"renat-ir/0.0","work_schema":"renat.work/0.1","native_abi":"renat-native/0"}'\n`)
  chmodSync(fake, 0o755)
  const before = process.env.RENAT_ENGINE
  t.after(() => { if (before === undefined) delete process.env.RENAT_ENGINE; else process.env.RENAT_ENGINE = before })
  process.env.RENAT_ENGINE = fake
  assert.equal(RustEngine.locate(), null, 'an engine with another expression language is not used')
  assert.match(RustEngine.whyNot!, /expression language renat-ir\/0\.0 where the host speaks renat-ir\/0\.1/)
  process.env.RENAT_ENGINE = join(dir, 'nothing')
  assert.equal(RustEngine.locate(), null); assert.match(RustEngine.whyNot!, /does not exist/)
  delete process.env.RENAT_ENGINE
  if (RustEngine.locate() !== null) assert.equal(RustEngine.whyNot, null, 'the built engine fits')
})
