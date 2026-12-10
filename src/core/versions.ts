/**
 * The versions this Table build speaks, in one place: the work file format, the shared module contract
 * (LCE-01, contracts/lce-01), the native kernel ABI, the Creative IR expression language (rust/renat-ir)
 * and the Rust engine's protocol. The host checks the engine against these at start (a mismatch: the
 * TypeScript path, and it says why); `npm run versions` prints them with the contract files' hashes, the
 * list RENAT AI's copy (UPSTREAM.json) is compared with.
 */
export const VERSIONS = {
  work_schema: 'renat.work/0.1',
  lce: '01-draft.2',
  native_abi: 'renat-native/0',
  ir: 'renat-ir/0.1',
  engine_protocol: 'renat-engine/1',
} as const

/** Does an engine's handshake (its `version` answer) fit this host? null = yes, else why not. */
export function engineMismatch(v: { protocol?: string; ir?: string; work_schema?: string; native_abi?: string }): string | null {
  const want: [string, string | undefined, string][] = [['protocol', v.protocol, VERSIONS.engine_protocol], ['expression language', v.ir, VERSIONS.ir], ['work schema', v.work_schema, VERSIONS.work_schema], ['native ABI', v.native_abi, VERSIONS.native_abi]]
  const bad = want.filter(([, got, w]) => got !== w)
  return bad.length ? bad.map(([what, got, w]) => `${what} ${got ?? '(none)'} where the host speaks ${w}`).join('; ') : null
}
