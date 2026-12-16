/** Standalone graph-compiler adapter: no DSP execution or Faust compilation. */
import { createHash } from 'node:crypto'
export const FAUST = new Map<string, {meta:{controls:{address:string}[]}}>()
export const FAUST_ERRORS = new Map<string,string>()
export function faustKey(code:string) { return createHash('sha256').update(code).digest('hex') }
export async function ensureFaust(code:string) {
  FAUST_ERRORS.set(faustKey(code),'Faust compilation requires the full Table runtime')
}
