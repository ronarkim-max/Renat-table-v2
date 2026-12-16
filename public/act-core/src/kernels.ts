// Explicit host boundary: no Faust/WASM/native kernel is bundled or run.
// Preserve the original compiler imports, not the execution engine.
export const FAUST = new Map<string, {meta:{controls:{address:string}[]}}>()
export const FAUST_ERRORS = new Map<string,string>()
export function faustKey(code: string): string { return code }
export async function ensureFaust(_code: string): Promise<never> {
  throw new Error('Faust requires the full Table host; unavailable in Act Core')
}
