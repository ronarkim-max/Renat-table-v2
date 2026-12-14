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
async function render(dir: string, rust: boolean, spectral = '') {
  const was = process.env.RENAT_RUST
  process.env.RENAT_RUST = rust ? '1' : '0'
  try {
    const s = Session.create(dir, 'voice')
    try {
      const reg = s.store.registry
      const pin = (key: string) => reg.pinOf(reg.native('renat.prim.' + key).manifest.module.hash)
      const voice = pin('macro_voice'), body = pin('resonator'), speaker = pin('audio_out'), spec = pin('spectral_field')
      const ops: Op[] = [
        { op: 'pinModule', pin: voice }, { op: 'pinModule', pin: body }, { op: 'pinModule', pin: speaker }, { op: 'pinModule', pin: spec },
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
      wire('e1', 'v', 'out', 'r', 'in')
      if (spectral) {
        // the resonator's sound through a spectral field, its two channels to the two sides
        ops.push({ op: 'addNode', node: { ...base('f'), module: spec.hash, params: { law: spectral, size: 1024 } } })
        wire('e4', 'r', 'out', 'f', 'in1'); wire('e5', 'v', 'out', 'f', 'in2'); wire('e2', 'f', 'out', 'spk', 'left'); wire('e3', 'f', 'aux', 'spk', 'right')
      } else { wire('e2', 'r', 'out', 'spk', 'left'); wire('e3', 'v', 'out', 'spk', 'right') }
      const made = s.commit({ commandId: 'a', expectedRevision: 0, expectedHash: s.store.current.head.hash,
        label: 'voice', origin: 'human', ops })
      assert.ok(made.ok, JSON.stringify(made))
      const w = await s.exportWav({ bits: 32 })
      assert.ok(w.ok, (w as any).message)
      return { bytes: Buffer.from(w.bytes), engine: s.lastAudioEngine.engine }
    } finally { s.close() }
  } finally { if (was === undefined) delete process.env.RENAT_RUST; else process.env.RENAT_RUST = was }
}

function samples(wav: Buffer) {
  let at = 12
  while (wav.toString('ascii', at, at + 4) !== 'data') at += 8 + wav.readUInt32LE(at + 4)
  return new Float32Array(wav.buffer.slice(wav.byteOffset + at + 8, wav.byteOffset + at + 8 + wav.readUInt32LE(at + 4)))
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

test('a spectral field (a freeze and a cross-synthesis) plays the same samples in the realtime plan and the batch path',
  { skip: !built && 'renat-engine not built' }, async t => {
    // out: what the resonator rang, held after it fades; aux: the resonator's spectrum with the voice's magnitudes
    const law = 'vec3(max(p.x, r.x * 0.995), sqrt(p.x * p.y), 0.0)'
    const a = await render(tmp(t), true, law), c = await render(tmp(t), false, law)
    const x = samples(a.bytes), y = samples(c.bytes)
    assert.equal(x.length, y.length)
    let d = 0
    for (let i = 0; i < x.length; i++) d = Math.max(d, Math.abs(x[i]! - y[i]!))
    assert.ok(d < 1e-6, `plan and batch differ by ${d}`)
    for (const ch of [0, 1]) assert.ok(rms(a.bytes, ch) > 1e-3, `channel ${ch}: ${rms(a.bytes, ch)}`)
  })

test('encodeWav refuses bit depths it cannot write', () => {
  assert.throws(() => encodeWav([new Float32Array(4)], 48000, 24 as any))
})

test('latency compensation: a sound and its copy through a spectral field meet as one moment, in both engines',
  { skip: !built && 'renat-engine not built' }, async t => {
    const once = async (rust: boolean) => {
      const was = process.env.RENAT_RUST
      process.env.RENAT_RUST = rust ? '1' : '0'
      try {
        const s = Session.create(tmp(t), 'pdc')
        try {
          const reg = s.store.registry
          const pin = (key: string) => reg.pinOf(reg.native('renat.prim.' + key).manifest.module.hash)
          const osc = pin('oscillator'), spec = pin('spectral_field'), math = pin('math'), speaker = pin('audio_out')
          const ops: Op[] = [{ op: 'pinModule', pin: osc }, { op: 'pinModule', pin: spec }, { op: 'pinModule', pin: math }, { op: 'pinModule', pin: speaker },
            { op: 'setClock', rate_hz: 100, duration_s: .5, audio_hz: 48000 }]
          const base = (id: string) => ({ id, label: id, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } })
          ops.push({ op: 'addNode', node: { ...base('o'), module: osc.hash, domain: 'audio', params: { freq: 440, amp: 0.4 } } })
          ops.push({ op: 'addNode', node: { ...base('f'), module: spec.hash, params: { law: 'vec3(p.x, p.x, 0.0)', size: 1024 } } })
          ops.push({ op: 'addNode', node: { ...base('m'), module: math.hash, domain: 'audio', params: { op: 'add' } } })
          ops.push({ op: 'addNode', node: { ...base('spk'), module: speaker.hash, params: { gain: 1 } } })
          const wire = (id: string, a: string, ap: string, b: string, bp: string) => ops.push({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
          wire('e1', 'o', 'out', 'f', 'in1'); wire('e2', 'f', 'out', 'm', 'a'); wire('e3', 'o', 'out', 'm', 'b'); wire('e4', 'm', 'out', 'spk', 'left'); wire('e5', 'o', 'out', 'spk', 'right')
          const made = s.commit({ commandId: 'a', expectedRevision: 0, expectedHash: s.store.current.head.hash, label: 'pdc', origin: 'human', ops })
          assert.ok(made.ok, JSON.stringify(made))
          const w = await s.exportWav({ bits: 32 })
          assert.ok(w.ok, (w as any).message)
          return samples(Buffer.from(w.bytes))
        } finally { s.close() }
      } finally { if (was === undefined) delete process.env.RENAT_RUST; else process.env.RENAT_RUST = was }
    }
    const a = await once(true), b = await once(false)
    let d = 0; for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i]! - b[i]!))
    assert.ok(d < 1e-6, `plan and batch differ by ${d}`)
    // the file starts where time 0 is heard (the speaker's own lateness, 1024, cut off): left = the dry sine + the
    // field's copy, in phase, twice the sine; right = the sine alone, waiting for left
    const L = (i: number) => a[2 * i]!, R = (i: number) => a[2 * i + 1]!
    let e = 0, n = 0, eR = 0
    for (let i = 8000; i < 20000; i++) { const ref = 0.4 * Math.sin(2 * Math.PI * 440 * i / 48000); e += (L(i) - 2 * ref) ** 2; eR += (R(i) - ref) ** 2; n++ }
    assert.ok(Math.sqrt(e / n) < 0.05, `left is the aligned sum: residual ${Math.sqrt(e / n)}`)
    assert.ok(Math.sqrt(eR / n) < 1e-3, `right waits for left: residual ${Math.sqrt(eR / n)}`)
  })

test('time_lens: half speed keeps the pitch, +12 semitones doubles it; the plan and the batch agree',
  { skip: !built && 'renat-engine not built' }, async t => {
    const once = async (rust: boolean, rate: number, pitch: number) => {
      const was = process.env.RENAT_RUST
      process.env.RENAT_RUST = rust ? '1' : '0'
      try {
        const s = Session.create(tmp(t), 'lens')
        try {
          const reg = s.store.registry
          const pin = (key: string) => reg.pinOf(reg.native('renat.prim.' + key).manifest.module.hash)
          const osc = pin('oscillator'), lens = pin('time_lens'), speaker = pin('audio_out')
          const ops: Op[] = [{ op: 'pinModule', pin: osc }, { op: 'pinModule', pin: lens }, { op: 'pinModule', pin: speaker },
            { op: 'setClock', rate_hz: 100, duration_s: 1.5, audio_hz: 48000 }]
          const base = (id: string) => ({ id, label: id, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } })
          ops.push({ op: 'addNode', node: { ...base('o'), module: osc.hash, domain: 'audio', params: { freq: 440, amp: 0.4 } } })
          ops.push({ op: 'addNode', node: { ...base('l'), module: lens.hash, params: { rate, pitch, memory_s: 5 } } })
          ops.push({ op: 'addNode', node: { ...base('spk'), module: speaker.hash, params: { gain: 1 } } })
          const wire = (id: string, a: string, ap: string, b: string, bp: string) => ops.push({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
          wire('e1', 'o', 'out', 'l', 'in1'); wire('e2', 'o', 'out', 'l', 'in2'); wire('e3', 'l', 'out1', 'spk', 'left'); wire('e4', 'l', 'out2', 'spk', 'right')
          const made = s.commit({ commandId: 'a', expectedRevision: 0, expectedHash: s.store.current.head.hash, label: 'lens', origin: 'human', ops })
          assert.ok(made.ok, JSON.stringify(made))
          const w = await s.exportWav({ bits: 32 })
          assert.ok(w.ok, (w as any).message)
          return samples(Buffer.from(w.bytes))
        } finally { s.close() }
      } finally { if (was === undefined) delete process.env.RENAT_RUST; else process.env.RENAT_RUST = was }
    }
    const hz = (x: Float32Array) => { let c = 0; for (let i = 2 * 24000; i < 2 * 66000; i += 2) if (x[i - 2]! <= 0 && x[i]! > 0) c++; return c / (42000 / 48000) }
    const a = await once(true, 0.5, 0), b = await once(false, 0.5, 0)
    let d = 0; for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i]! - b[i]!))
    assert.ok(d < 1e-6, `plan and batch differ by ${d}`)
    assert.ok(Math.abs(hz(a) - 440) < 6, `half speed, the pitch kept: ${hz(a)}`)
    const up = await once(true, 1, 12)
    assert.ok(Math.abs(hz(up) - 880) < 10, `an octave up: ${hz(up)}`)
  })

test('a Faust program that calls the double-precision math (pow of integers) starts in both engines and agrees',
  { skip: !built && 'renat-engine not built' }, async t => {
    const once = async (rust: boolean) => {
      const was = process.env.RENAT_RUST
      process.env.RENAT_RUST = rust ? '1' : '0'
      try {
        const s = Session.create(tmp(t), 'f64')
        try {
          const reg = s.store.registry
          const pin = (key: string) => reg.pinOf(reg.native('renat.prim.' + key).manifest.module.hash)
          const fa = pin('faust'), speaker = pin('audio_out')
          const ops: Op[] = [{ op: 'pinModule', pin: fa }, { op: 'pinModule', pin: speaker }, { op: 'setClock', rate_hz: 100, duration_s: .2, audio_hz: 48000 }]
          const base = (id: string) => ({ id, label: id, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } })
          const code = 'import("stdfaust.lib");\nq = pow(2, 3 + int(ba.time / 2400) % 5);\nprocess = floor(os.osc(220) * q) / q, sin(os.osc(330) * 2);'
          ops.push({ op: 'addNode', node: { ...base('f'), module: fa.hash, params: { code } } })
          ops.push({ op: 'addNode', node: { ...base('spk'), module: speaker.hash, params: { gain: 1 } } })
          ops.push({ op: 'connect', edge: { id: 'a', from: { node: 'f', port: 'out1' }, to: { node: 'spk', port: 'left' } } })
          ops.push({ op: 'connect', edge: { id: 'b', from: { node: 'f', port: 'out2' }, to: { node: 'spk', port: 'right' } } })
          assert.ok(s.commit({ commandId: 'a', expectedRevision: 0, expectedHash: s.store.current.head.hash, label: 'f64', origin: 'human', ops }).ok)
          const w = await s.exportWav({ bits: 32 })
          assert.ok(w.ok, (w as any).message)
          return samples(Buffer.from(w.bytes))
        } finally { s.close() }
      } finally { if (was === undefined) delete process.env.RENAT_RUST; else process.env.RENAT_RUST = was }
    }
    const a = await once(true), b = await once(false)
    assert.deepEqual(a, b)
    let e = 0; for (const v of a) e += v * v
    assert.ok(Math.sqrt(e / a.length) > 0.1)
  })
