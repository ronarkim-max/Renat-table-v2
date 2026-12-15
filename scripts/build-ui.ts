/** Bundle the workspace UI into dist/ui (esbuild; no framework). */
import { build } from 'esbuild'
import { cpSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { vendorPatches } from './vendor-patches.ts'
const path = (u: URL) => fileURLToPath(u) // URL.pathname is /C:/... on Windows
const out = new URL('../dist/ui/', import.meta.url)
mkdirSync(out, { recursive: true })
await build({ entryPoints: [path(new URL('../src/ui/main.ts', import.meta.url))], bundle: true, format: 'esm', target: 'es2022', outfile: path(new URL('app.js', out)), sourcemap: true, minify: false, logLevel: 'warning', plugins: [vendorPatches()] })
await build({ entryPoints: [path(new URL('../src/ui/audio-worklet.ts', import.meta.url))], bundle: true, format: 'iife', target: 'es2022', outfile: path(new URL('worklet.js', out)), logLevel: 'warning' })
await build({ entryPoints: [path(new URL('../src/ui/seek-worker.ts', import.meta.url))], bundle: true, format: 'iife', target: 'es2022', outfile: path(new URL('seek-worker.js', out)), logLevel: 'warning' })
await build({ entryPoints: [path(new URL('../src/ui/gpu-bench.ts', import.meta.url))], bundle: true, format: 'esm', target: 'es2022', outfile: path(new URL('gpu-bench.js', out)), logLevel: 'warning', plugins: [vendorPatches()] })
for (const f of ['index.html', 'style.css', 'gpu-bench.html']) cpSync(new URL(`../src/ui/${f}`, import.meta.url), new URL(f, out))
// the denoiser's weights (assets/oidn: Open Image Denoise, Apache-2.0), served with the page
cpSync(new URL('../assets/oidn/', import.meta.url), new URL('oidn/', out), { recursive: true })
console.log('ui built')
