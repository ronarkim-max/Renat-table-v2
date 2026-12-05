/** Bundle the workspace UI into dist/ui (esbuild; no framework). */
import { build } from 'esbuild'
import { cpSync, mkdirSync } from 'node:fs'
const out = new URL('../dist/ui/', import.meta.url)
mkdirSync(out, { recursive: true })
await build({ entryPoints: [new URL('../src/ui/main.ts', import.meta.url).pathname], bundle: true, format: 'esm', target: 'es2022', outfile: new URL('app.js', out).pathname, sourcemap: true, minify: false, logLevel: 'warning' })
await build({ entryPoints: [new URL('../src/ui/audio-worklet.ts', import.meta.url).pathname], bundle: true, format: 'iife', target: 'es2022', outfile: new URL('worklet.js', out).pathname, logLevel: 'warning' })
for (const f of ['index.html', 'style.css']) cpSync(new URL(`../src/ui/${f}`, import.meta.url), new URL(f, out))
console.log('ui built')
