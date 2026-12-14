/** WAV files: 32-bit float (exact for the engine's float output) or 16-bit PCM (clipped to ±1, rounded). */
export function encodeWav(channels: ArrayLike<number>[], rate: number, bits: 16 | 32 = 32): { bytes: Uint8Array; clipped: number } {
  // (a bit depth outside 16 | 32 wrote a mismatched header and a channel of noise when called past the type: refuse it)
  if (bits !== 16 && bits !== 32) throw new Error(`a WAV of ${bits} bits is not written here (16 or 32)`)
  const ch = channels.length, n = ch ? channels[0]!.length : 0, bps = bits / 8
  const data = n * ch * bps
  const buf = new ArrayBuffer(44 + data), v = new DataView(buf)
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
  str(0, 'RIFF'); v.setUint32(4, 36 + data, true); str(8, 'WAVE')
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, bits === 32 ? 3 : 1, true); v.setUint16(22, ch, true)
  v.setUint32(24, rate, true); v.setUint32(28, rate * ch * bps, true); v.setUint16(32, ch * bps, true); v.setUint16(34, bits, true)
  str(36, 'data'); v.setUint32(40, data, true)
  let o = 44, clipped = 0
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) {
    const x = channels[c]![i]!
    if (Math.abs(x) > 1) clipped++
    if (bits === 32) { v.setFloat32(o, x, true); o += 4 }
    else { v.setInt16(o, Math.round(Math.max(-1, Math.min(1, x)) * 32767), true); o += 2 }
  }
  return { bytes: new Uint8Array(buf), clipped }
}

/** Read back what encodeWav wrote (tests, and checking a file before handing it over). */
export function decodeWav(bytes: Uint8Array): { rate: number; bits: number; channels: Float64Array[] } {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (o: number) => String.fromCharCode(...bytes.subarray(o, o + 4))
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || tag(12) !== 'fmt ' || tag(36) !== 'data') throw new Error('not a WAV file written by encodeWav')
  const fmt = v.getUint16(20, true), ch = v.getUint16(22, true), rate = v.getUint32(24, true), bits = v.getUint16(34, true), data = v.getUint32(40, true)
  const n = data / (ch * (bits / 8)), out = Array.from({ length: ch }, () => new Float64Array(n))
  let o = 44
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) {
    if (fmt === 3) { out[c]![i] = v.getFloat32(o, true); o += 4 } else { out[c]![i] = v.getInt16(o, true) / 32767; o += 2 }
  }
  return { rate, bits, channels: out }
}
