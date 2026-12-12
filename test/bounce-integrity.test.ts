import assert from 'node:assert/strict'
import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Session } from '../src/host/session.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

for (const rust of [false, true]) {
  test((rust ? 'Rust' : 'TS') + ' bounce refuses bad connected takes, ignores unused ones and recovers in place',
    { skip: rust && !RustEngine.locate() && 'renat-engine not built' }, async t => {
      const was = process.env.RENAT_RUST
      process.env.RENAT_RUST = rust ? '1' : '0'
      t.after(() => { if (was === undefined) delete process.env.RENAT_RUST; else process.env.RENAT_RUST = was })
      const dir = tmp(t)
      let s = Session.create(dir, 'bounce')
      t.after(() => s.close())
      const take = Buffer.from(Float32Array.from({ length: 4800 }, (_, i) => .4 * Math.sin(i / 9)).buffer)
      const asset = s.saveAsset(take).hash, path = join(dir, 'assets', asset + '.f32')
      const reg = s.store.registry
      const pin = (key: string) => reg.pinOf(reg.native('renat.prim.' + key).manifest.module.hash)
      const sound = pin('take'), speaker = pin('audio_out')
      const ops: Op[] = [
        { op: 'pinModule', pin: sound }, { op: 'pinModule', pin: speaker },
        { op: 'setClock', rate_hz: 100, duration_s: .2, audio_hz: 48000 },
      ]
      for (const id of ['tk', 'unused', 'spk']) {
        const base = { id, label: id, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } }
        ops.push({ op: 'addNode', node: id === 'spk'
          ? { ...base, module: speaker.hash, params: { gain: 1 } }
          : { ...base, module: sound.hash, params: { asset: id === 'tk' ? asset : 'f'.repeat(64), rate_hz: 48000 }, domain: 'audio' } })
      }
      for (const port of ['left', 'right']) ops.push({ op: 'connect',
        edge: { id: port, from: { node: 'tk', port: 'out' }, to: { node: 'spk', port } } })
      const created = s.commit({ commandId: 'a', expectedRevision: 0, expectedHash: s.store.current.head.hash,
        label: 'play', origin: 'human', ops })
      assert.ok(created.ok)
      const original = await s.exportWav({ bits: 16 })
      assert.ok(original.ok && original.bytes.slice(128).some(v => v !== 0))
      assert.equal(s.lastAudioEngine.engine, rust ? 'rust' : 'ts')
      renameSync(path, path + '.offline')
      const missing = await s.exportWav()
      assert.ok(!missing.ok && /missing recording/.test(missing.message))
      writeFileSync(path, Buffer.alloc(take.length))
      const warm = await s.exportWav()
      assert.ok(!warm.ok && /corrupt/.test(warm.message))
      s.close()
      s = Session.open(dir)
      assert.equal((await s.render()).nodes['tk']!.status, 'failed')
      const cold = await s.exportWav()
      assert.ok(!cold.ok && /corrupt/.test(cold.message))
      s.saveAsset(take)
      assert.deepEqual(await s.exportWav({ bits: 16 }), original)
      assert.ok(['ok', 'cached'].includes((await s.render()).nodes['tk']!.status))
      assert.equal(s.store.current.head.hash, original.revisionHash)
    })
}
