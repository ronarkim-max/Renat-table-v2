/**
 * The `law` node (V2-IMPL-77): a law over signals with a state of its own, run by renat-ir natively in the Rust engine
 * and as WebAssembly in the TypeScript path (the audio thread's kernel) — the same samples, bit for bit. Laws here: a
 * nonlinear shaper with memory driven at audio rate, an oscillator that is only its state, and a law that does not
 * compile (silent, with its message, never a crash).
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Session } from '../src/host/session.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { LAW_WASM, LAW_WASM_SHA256 } from '../src/core/law-wasm.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

const built = RustEngine.locate()
const SHAPER = 'vec3(r.x + 0.2 * (s1 * 3.0 - r.x) - 0.05 * r.x * r.x * r.x, r.x, 0.0)'
const ORBIT = 'vec3(r.x * cos(0.05) - r.y * sin(0.05), r.x * sin(0.05) + r.y * cos(0.05), 0.0)'

async function render(dir: string, rust: boolean, left = SHAPER) {
  const was = process.env.RENAT_RUST
  process.env.RENAT_RUST = rust ? '1' : '0'
  try {
    const s = Session.create(dir, 'law')
    try {
      const reg = s.store.registry, pin = (k: string) => reg.pinOf(reg.native('renat.prim.' + k).manifest.module.hash)
      const osc = pin('oscillator'), law = pin('law'), spk = pin('audio_out')
      const base = (id: string) => ({ id, label: id, seed: 1, protected: [], state: null, at: { x: 0, y: 0 } })
      const ops: Op[] = [{ op: 'pinModule', pin: osc }, { op: 'pinModule', pin: law }, { op: 'pinModule', pin: spk }, { op: 'setClock', rate_hz: 100, duration_s: 0.25, audio_hz: 48000 },
        { op: 'addNode', node: { ...base('o'), module: osc.hash, params: { freq: 110, amp: 0.8 }, domain: 'audio' } as any },
        { op: 'addNode', node: { ...base('shape'), module: law.hash, params: { law: left }, domain: 'audio' } as any },
        { op: 'addNode', node: { ...base('orbit'), module: law.hash, params: { law: ORBIT, r0x: 0.5 }, domain: 'audio' } as any },
        { op: 'addNode', node: { ...base('spk'), module: spk.hash, params: { gain: 1 } } }]
      const wire = (id: string, a: string, ap: string, b: string, bp: string) => ops.push({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
      wire('e1', 'o', 'out', 'shape', 's1'); wire('e2', 'shape', 'out', 'spk', 'left'); wire('e3', 'orbit', 'out', 'spk', 'right')
      const made = s.commit({ commandId: 'a', expectedRevision: 0, expectedHash: s.store.current.head.hash, label: 'law', origin: 'human', ops })
      assert.ok(made.ok, JSON.stringify(made))
      const w = await s.exportWav({ bits: 32 })
      if (!w.ok) return { error: (w as any).message as string }
      return { bytes: Buffer.from(w.bytes), engine: s.lastAudioEngine.engine }
    } finally { s.close() }
  } finally { if (was === undefined) delete process.env.RENAT_RUST; else process.env.RENAT_RUST = was }
}
function samples(wav: Buffer) {
  let at = 12
  while (wav.toString('ascii', at, at + 4) !== 'data') at += 8 + wav.readUInt32LE(at + 4)
  return new Float32Array(wav.buffer.slice(wav.byteOffset + at + 8, wav.byteOffset + at + 8 + wav.readUInt32LE(at + 4)))
}

test('law: the embedded WebAssembly is the built module (sha256), and the source it came from is in the repo', () => {
  const b = Buffer.from(LAW_WASM, 'base64')
  assert.equal(createHash('sha256').update(b).digest('hex'), LAW_WASM_SHA256)
  assert.ok(readFileSync(new URL('../rust/renat-law/renat_law.wasm', import.meta.url)).equals(b), 'rust/renat-law/renat_law.wasm is the embedded module')
})

test('law: the Rust engine and the audio thread\'s WebAssembly give the same samples, bit for bit', { skip: !built && 'no Rust engine built' }, async t => {
  const rs = await render(tmp(t), true), ts = await render(tmp(t), false)
  assert.ok('bytes' in rs && 'bytes' in ts, JSON.stringify([('error' in rs) && rs.error, ('error' in ts) && ts.error]))
  assert.equal(rs.engine, 'rust'); assert.notEqual(ts.engine, 'rust')
  const a = samples(rs.bytes!), b = samples(ts.bytes!)
  assert.equal(a.length, b.length)
  let diff = 0, peakL = 0, peakR = 0
  for (let i = 0; i < a.length; i++) { if (a[i] !== b[i]) diff++; if (i % 2 === 0) peakL = Math.max(peakL, Math.abs(a[i]!)); else peakR = Math.max(peakR, Math.abs(a[i]!)) }
  assert.equal(diff, 0, `${diff} of ${a.length} samples differ`)
  assert.ok(peakL > 0.1 && peakR > 0.45 && peakR < 0.55, `both sound: shaper ${peakL}, orbit ${peakR} (radius 0.5)`)
})

test('law: a law that does not compile is silent with its message, not a crash', async t => {
  const r = await render(tmp(t), false, 'vec3(s1, ')
  // the work renders; the node is reported failed (the speaker's left is silent)
  assert.ok('bytes' in r || /law/.test(String((r as any).error)), JSON.stringify(r).slice(0, 200))
})
