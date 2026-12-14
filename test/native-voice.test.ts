import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Session } from '../src/host/session.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { encodeWav } from '../src/core/wav.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

const built = RustEngine.locate()

// A Plaits voice struck by a pulse, rung through a Rings body, exported by both paths: the Rust realtime plan and
// the TypeScript batch (which asks the Rust engine for the whole piece). Both must sound, repeat, and agree in level.
async function render(dir: string, rust: boolean) {
  const was = process.env.RENAT_RUST
  process.env.RENAT_RUST = rust ? '1' : '0'
  try {
    const s = Session.create(dir, 'voice')
    try {
      const reg = s.store.registry
      const pin = (key: string) => reg.pinOf(reg.native('renat.prim.' + key).manifest.module.hash)
      const voice = pin('macro_voice'), body = pin('resonator'), speaker = pin('audio_out')
      const ops: Op[] = [
        { op: 'pinModule', pin: voice }, { op: 'pinModule', pin: body }, { op: 'pinModule', pin: speaker },
        { op: 'setClock', rate_hz: 100, duration_s: .5, audio_hz: 48000 },
      ]
      const base = (id: string) => ({ id, label: id, seed: 3, protected: [], state: null, at: { x: 0, y: 0 } })
      ops.push({ op: 'addNode', node: { ...base('v'), module: voice.hash,
        params: { engine: 'modal', note: 57, harmonics: .4, timbre: .6, morph: .5, decay: .6 } } })
      ops.push({ op: 'addNode', node: { ...base('r'), module: body.hash,
        params: { model: 'modal', tonic: 45, structure: .3, brightness: .6, damping: .6, position: .3 } } })
      ops.push({ op: 'addNode', node: { ...base('spk'), module: speaker.hash, params: { gain: 1 } } })
      const wire = (id: string, a: string, ap: string, b: string, bp: string) =>
        ops.push({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
      wire('e1', 'v', 'out', 'r', 'in'); wire('e2', 'r', 'out', 'spk', 'left'); wire('e3', 'v', 'out', 'spk', 'right')
      const made = s.commit({ commandId: 'a', expectedRevision: 0, expectedHash: s.store.current.head.hash,
        label: 'voice', origin: 'human', ops })
      assert.ok(made.ok, JSON.stringify(made))
      const w = await s.exportWav({ bits: 32 })
      assert.ok(w.ok, (w as any).message)
      return { bytes: Buffer.from(w.bytes), engine: s.lastAudioEngine.engine }
    } finally { s.close() }
  } finally { if (was === undefined) delete process.env.RENAT_RUST; else process.env.RENAT_RUST = was }
}

function rms(wav: Buffer, ch: number) {
  let at = 12
  while (wav.toString('ascii', at, at + 4) !== 'data') at += 8 + wav.readUInt32LE(at + 4)
  const len = wav.readUInt32LE(at + 4)
  const f = new Float32Array(wav.buffer.slice(wav.byteOffset + at + 8, wav.byteOffset + at + 8 + len))
  let e = 0, n = 0
  for (let i = ch; i < f.length; i += 2) { const v = f[i]!; if (Number.isFinite(v)) { e += v * v; n++ } }
  return Math.sqrt(e / Math.max(1, n))
}

test('macro_voice and resonator sound, repeat and agree between the realtime plan and the batch path',
  { skip: !built && 'renat-engine not built' }, async t => {
    const a = await render(tmp(t), true), b = await render(tmp(t), true), c = await render(tmp(t), false)
    assert.equal(a.engine, 'rust')
    assert.deepEqual(a.bytes, b.bytes)
    for (const ch of [0, 1]) {
      const ra = rms(a.bytes, ch), rc = rms(c.bytes, ch)
      assert.ok(ra > 1e-3, `channel ${ch} silent in the plan: ${ra}`)
      assert.ok(rc > 1e-3, `channel ${ch} silent in the batch: ${rc}`)
      assert.ok(Math.abs(20 * Math.log10(ra / rc)) < 0.05, `plan ${ra} vs batch ${rc}`)
    }
  })

test('encodeWav refuses bit depths it cannot write', () => {
  assert.throws(() => encodeWav([new Float32Array(4)], 48000, 24 as any))
})
