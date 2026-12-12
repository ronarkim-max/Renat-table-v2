/**
 * The Faust compiler in the host (@grame/faustwasm: libfaust built to WebAssembly, LGPL-2.1, no native install).
 * A program text is compiled once to a small self-contained WebAssembly module (no imports) that the `faust`
 * primitive runs in the batch render and the AudioWorklet alike (src/core/kernels.ts `Faust`). Compiling is
 * never done in a realtime callback: the engine awaits it before a render, and a realtime plan carries the bytes.
 */
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { faustControls, setFaustCompiler, type FaustCompiled } from '../core/kernels.ts'

let compiler: Promise<any> | null = null
async function theCompiler(): Promise<any> {
  compiler ??= (async () => {
    const pkg = dirname(createRequire(import.meta.url).resolve('@grame/faustwasm/package.json'))
    // the package's main is a browser IIFE; its ES module build is under dist/esm
    const fw: any = await import('@grame/faustwasm/dist/esm/index.js')
    const mod = await fw.instantiateFaustModuleFromFile(join(pkg, 'libfaust-wasm/libfaust-wasm.js'))
    return new fw.FaustCompiler(new fw.LibFaust(mod))
  })()
  return compiler
}

/** Compile a Faust program; its messages come back as the error (the compiler's own words). */
/** Limits for a program anyone with a token can send: its text, and the memory its DSP asks for (delay lines). */
export const FAUST_MAX_CODE = 65536, FAUST_MAX_MEMORY = 64 * 1024 * 1024
export async function compileFaust(code: string): Promise<FaustCompiled> {
  if (code.length > FAUST_MAX_CODE) throw new Error(`Faust: the program is longer than ${FAUST_MAX_CODE} characters`)
  const c = await theCompiler()
  // -ftz 2: denormals flushed by bit masks (the same in every WebAssembly engine)
  let f: any
  try { f = await c.createMonoDSPFactory('table', code, '-ftz 2') } catch (e) { throw new Error(`Faust: ${String((e as Error).message ?? e).trim()}`) }
  if (!f) throw new Error(`Faust: ${String(c.getErrorMessage?.() ?? 'does not compile').trim()}`)
  const meta = JSON.parse(f.json)
  if (!(meta.size <= FAUST_MAX_MEMORY)) throw new Error(`Faust: the program needs ${(meta.size / 1048576).toFixed(1)} MB of memory (at most ${FAUST_MAX_MEMORY / 1048576} MB)`)
  return { bytes: new Uint8Array(f.code), meta: { size: meta.size, inputs: meta.inputs, outputs: meta.outputs, controls: faustControls(meta) } }
}

/** Give the engine this compiler (once per process). */
let installed = false
export function installFaust(): void { if (!installed) { setFaustCompiler(compileFaust); installed = true } }
