/** A draft that can still play must not pass final delivery or measurement. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lowerAct } from '../src/core/act.ts'
import { Session } from '../src/host/session.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { startServer } from '../src/host/server.ts'
import { tmp } from './helpers.ts'

function make(s: Session, connected: boolean) {
  const h = s.store.current.head
  const r = lowerAct(s.store.current.content, s.store.registry,
    'clock rate=120 duration=0.5 audio=48000\ngood = oscillator(freq=220, amp=0.1) @audio\n' +
    'bad = faust(code="process = os.osc(;")\nspk = audio_out(gain=0.4)\ngood -> spk.left' +
    (connected ? '\nbad.out1 -> spk.right' : ''))
  assert.ok(r.ok, JSON.stringify(r))
  assert.ok(s.commit({ commandId: 'mix', expectedHash: h.hash, expectedRevision: h.revision, origin: 'human', label: 'parts', ops: r.ops }).ok)
}

for (const rust of [false, true]) {
  test((rust ? 'Rust' : 'TS') + ' keeps audition diagnostics separate from a final file',
    { skip: rust && !RustEngine.locate() && 'renat-engine not built' }, async t => {
      const prev = process.env.RENAT_RUST
      process.env.RENAT_RUST = rust ? '1' : '0'
      t.after(() => { if (prev === undefined) delete process.env.RENAT_RUST; else process.env.RENAT_RUST = prev })
      const s = Session.create(tmp(t), 'incomplete')
      t.after(() => s.close())
      make(s, true)
      const { server, token, ready } = startServer(s, 0)
      const { url } = await ready
      t.after(() => server.close())
      const status = async (path: string) => {
        const reply = await fetch(url + path, { headers: { 'x-renat-token': token } })
        await reply.arrayBuffer()
        return reply.status
      }
      const outcomes = [await status('/api/export.wav'), await status('/api/loudness')]
      assert.deepEqual(outcomes, [409, 409])
      const audition = await s.audio()
      assert.equal(s.lastAudioEngine.engine, rust ? 'rust' : 'ts')
      assert.ok(audition.left.some(x => x !== 0))
      assert.ok(audition.problems.some(p => p.node === 'bad'))
      const wav = await s.exportWav()
      assert.ok(!wav.ok && wav.message.includes('bad'))
      await assert.rejects(() => s.loudness(), /bad/)
      const unused = Session.create(tmp(t), 'unused')
      t.after(() => unused.close())
      make(unused, false)
      assert.ok((await unused.exportWav()).ok)
      assert.notEqual((await unused.loudness()).integrated_lufs, null)
    })
}
