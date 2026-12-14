/**
 * The math functions a Faust program imports from `env` (sinf, tanf, powf, …), from one WebAssembly module built
 * from Rust libm (rust/renat-fmath) that the Rust host links too: the same instructions in both, so a Faust node's
 * samples are identical in TS and Rust (JS Math functions are not specified bit for bit). Pure functions: one
 * instance serves every program in this realm.
 */
import { FMATH_WASM } from './fmath-wasm.ts'

export const FMATH_NAMES = ['_acosf', '_acoshf', '_asinf', '_asinhf', '_atan2f', '_atanf', '_atanhf', '_cosf', '_coshf', '_expf',
  '_fmodf', '_log10f', '_logf', '_powf', '_remainderf', '_roundf', '_sinf', '_sinhf', '_tanf', '_tanhf',
  '_acos', '_acosh', '_asin', '_asinh', '_atan', '_atan2', '_atanh', '_cos', '_cosh', '_exp', '_fmod', '_log', '_log10', '_pow', '_remainder', '_round', '_sin', '_sinh', '_tan', '_tanh'] as const

function bytes(b64: string): Uint8Array {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', v = new Uint8Array(128)
  for (let i = 0; i < 64; i++) v[A.charCodeAt(i)] = i
  const s = b64.replace(/=+$/, ''), out = new Uint8Array((s.length * 3) >> 2)
  for (let i = 0, o = 0; i < s.length; i += 4) {
    const n = (v[s.charCodeAt(i)]! << 18) | (v[s.charCodeAt(i + 1)]! << 12) | ((v[s.charCodeAt(i + 2)] ?? 0) << 6) | (v[s.charCodeAt(i + 3)] ?? 0)
    out[o++] = n >> 16; if (o < out.length) out[o++] = (n >> 8) & 255; if (o < out.length) out[o++] = n & 255
  }
  return out
}

let env: Record<string, WebAssembly.ExportValue> | null = null
/** The `env` imports for a Faust program (made once). */
export function fmathEnv(): Record<string, WebAssembly.ExportValue> {
  if (env) return env
  const inst = new WebAssembly.Instance(new WebAssembly.Module(bytes(FMATH_WASM) as BufferSource), {})
  const e: Record<string, WebAssembly.ExportValue> = {}
  for (const n of FMATH_NAMES) { const f = inst.exports[n]; if (typeof f !== 'function') throw new Error(`fmath module lacks ${n}`); e[n] = f }
  return (env = e)
}
