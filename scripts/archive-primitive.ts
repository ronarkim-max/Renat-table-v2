/**
 * Keep the current version of a native primitive before its kernel is changed:
 *   node scripts/archive-primitive.ts <name>        (e.g. filter, oscillator, sweep_tube)
 * Writes src/core/primitives-archive/<name>@<version>.ts with the exact manifest (module.hash included)
 * and the kernel class copied byte for byte from its source file (plus the helpers it needs), so the
 * pinned source sha256 still matches, and adds it to the archive index. Then change the kernel and run
 * scripts/lock-primitives.ts (which bumps the version). Works pinned to the old version keep running
 * the old code; a person upgrades a node with replaceModule.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { PRIMITIVE_DEFS, primitives, kernelSource } from '../src/core/primitives.ts'

const name = process.argv[2]
if (!name) { console.error('usage: node scripts/archive-primitive.ts <name>'); process.exit(2) }
const def = PRIMITIVE_DEFS.find(d => (d as any).name === name) as any
const mod = primitives().find(p => p.manifest.module.id === `renat.prim.${name}`)
if (!def || !mod) { console.error(`no native primitive ${name}`); process.exit(2) }
const man = mod.manifest
const version = man.module.version
const out = new URL(`../src/core/primitives-archive/${name}@${version}.ts`, import.meta.url)
if (existsSync(out)) { console.error(`${name}@${version} is already archived`); process.exit(1) }

const realtime = typeof def.kernel === 'string'
const className: string = realtime ? def.kernel : def.kernel.name
const file = new URL(realtime ? '../src/core/kernels.ts' : '../src/core/primitives.ts', import.meta.url)
const text = readFileSync(file, 'utf8')

/** The text of `[export ]class <Name> …{…}` with balanced braces (strings/comments in kernels are simple). */
function classText(src: string, cls: string): string {
  const m = new RegExp(`(^|\\n)(export )?class ${cls}\\b`).exec(src)
  if (!m) throw new Error(`class ${cls} not found`)
  const start = m.index + m[1]!.length + (m[2]?.length ?? 0)
  let i = src.indexOf('{', start), depth = 0
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1)
  }
  throw new Error(`unbalanced class ${cls}`)
}
const cls = classText(text, className)
// helpers a realtime kernel may use (the same text as in kernels.ts): TAU and blep
const blep = realtime ? (/export function blep[\s\S]*?\n}\n/.exec(text)?.[0] ?? '') : ''
const helpers = realtime ? `const TAU = 2 * Math.PI\n\n${blep}\n` : ''
// a native kernel's stub extends NativeVoice (primitives.ts): the base class goes along, as the archive needs it
const base = /extends NativeVoice\b/.test(cls) ? `// the kernel lives in the Rust plan; this stub is what the TypeScript side holds (as primitives.ts NativeVoice)\n${classText(text, 'NativeVoice')}\n` : ''
const sourceExpr = realtime ? `blep.toString() + '\\n' + ${className}.toString()` : `${className}.toString()`

const body = `/**
 * ${name}@${version} — archived ${new Date().toISOString().slice(0, 10)} by scripts/archive-primitive.ts before a kernel change.
 * Exact manifest and original kernel source of that version; do not edit (the pinned hashes would break).
 */
/* eslint-disable */
import type { Manifest } from '../types.ts'
${realtime ? "import type { RtKernel } from '../kernels.ts'\n" : "import type { Instance } from '../primitives.ts'\n"}
export const manifest = ${JSON.stringify(man, null, 1)} as unknown as Manifest

${helpers}${base}export ${cls}

export const source = ${sourceExpr}
export const realtime = ${realtime}
export const kernel = ${className}
`
writeFileSync(out, body)
// check before registering: the copied text must hash to the pinned sha
const pinned = man.source.files[0]!.sha256
const sha = createHash('sha256').update(kernelSource(def)).digest('hex')
if (sha !== pinned) { console.error(`current ${name} kernel text does not match its lock (run lock-primitives first?)`); process.exit(1) }
const idx = new URL('../src/core/primitives-archive/index.ts', import.meta.url)
const index = readFileSync(idx, 'utf8')
const ident = `${name.replace(/\W/g, '_')}_${version.replace(/\W/g, '_')}`
const withImport = index.replace("import type { Manifest } from '../types.ts'\n", `import type { Manifest } from '../types.ts'\nimport * as ${ident} from './${name}@${version}.ts'\n`)
const withEntry = withImport.replace('export const ARCHIVE: ArchivedPrimitive[] = [\n', `export const ARCHIVE: ArchivedPrimitive[] = [\n  { manifest: ${ident}.manifest, kernel: ${ident}.kernel, realtime: ${ident}.realtime, source: ${ident}.source },\n`)
writeFileSync(idx, withEntry)
console.log(`archived ${name}@${version} → ${out.pathname}; now change the kernel and run scripts/lock-primitives.ts`)
