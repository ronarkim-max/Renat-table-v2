/** Bundle the workspace UI into dist/ui (esbuild; no framework). */
import { build } from 'esbuild'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { vendorPatches } from './vendor-patches.ts'
const path = (u: URL) => fileURLToPath(u) // URL.pathname is /C:/... on Windows
const out = new URL('../dist/ui/', import.meta.url)
mkdirSync(out, { recursive: true })
await build({ entryPoints: [path(new URL('../src/ui/main.ts', import.meta.url))], bundle: true, format: 'esm', target: 'es2022', outfile: path(new URL('app.js', out)), sourcemap: true, minify: true, logLevel: 'warning', plugins: [vendorPatches()] })
// the start page (src/host/home.ts): its own small script, nothing of the workspace
await build({ entryPoints: [path(new URL('../src/ui/home-page.ts', import.meta.url))], bundle: true, format: 'esm', target: 'es2022', outfile: path(new URL('home.js', out)), minify: true, logLevel: 'warning' })
await build({ entryPoints: [path(new URL('../src/ui/audio-worklet.ts', import.meta.url))], bundle: true, format: 'iife', target: 'es2022', outfile: path(new URL('worklet.js', out)), logLevel: 'warning' })
await build({ entryPoints: [path(new URL('../src/ui/hand-worker.ts', import.meta.url))], bundle: true, format: 'iife', target: 'es2022', outfile: path(new URL('hand-worker.js', out)), logLevel: 'warning', plugins: [vendorPatches()] })
await build({ entryPoints: [path(new URL('../src/ui/voice-worker.ts', import.meta.url))], bundle: true, format: 'iife', target: 'es2022', outfile: path(new URL('voice-worker.js', out)), logLevel: 'warning' })
await build({ entryPoints: [path(new URL('../src/ui/voice-tap.ts', import.meta.url))], bundle: true, format: 'iife', target: 'es2022', outfile: path(new URL('voice-tap.js', out)), logLevel: 'warning' })
await build({ entryPoints: [path(new URL('../src/ui/seek-worker.ts', import.meta.url))], bundle: true, format: 'iife', target: 'es2022', outfile: path(new URL('seek-worker.js', out)), logLevel: 'warning' })
await build({ entryPoints: [path(new URL('../src/ui/gpu-bench.ts', import.meta.url))], bundle: true, format: 'esm', target: 'es2022', outfile: path(new URL('gpu-bench.js', out)), logLevel: 'warning', plugins: [vendorPatches()] })
// the MCP Apps SDK (@modelcontextprotocol/ext-apps, MIT) for module views that ask for it (panel sdk: "mcp-apps"):
// inlined into such a view's frame as the global McpApps, so a view need not carry its own copy (V2-IMPL-104)
{
  const r = await build({ stdin: { contents: "export * from '@modelcontextprotocol/ext-apps/app-with-deps'", resolveDir: path(new URL('..', import.meta.url)), loader: 'js' }, bundle: true, format: 'iife', globalName: 'McpApps', target: 'es2022', minify: true, write: false, logLevel: 'warning' })
  writeFileSync(new URL('mcp-apps-sdk.js', out), r.outputFiles[0]!.text.replace(/<\/script/gi, '<\\/script'))
}
// the design tokens as CSS (src/ui/tokens.json, one source with the style variables module views receive)
writeFileSync(new URL('tokens.css', out), (await import('../src/ui/tokens.ts')).tokenCss())
// the type: Pretendard Variable (OFL-1.1), its dynamic subsets (each range loads only when a page shows it)
{
  const pd = new URL('../node_modules/pretendard/dist/web/variable/', import.meta.url)
  mkdirSync(new URL('fonts/', out), { recursive: true })
  cpSync(new URL('pretendardvariable-dynamic-subset.css', pd), new URL('fonts/pretendardvariable-dynamic-subset.css', out))
  cpSync(new URL('woff2-dynamic-subset/', pd), new URL('fonts/woff2-dynamic-subset/', out), { recursive: true })
  cpSync(new URL('../node_modules/pretendard/dist/LICENSE.txt', import.meta.url), new URL('fonts/LICENSE-Pretendard.txt', out))
  // the views' type (a renamed Latin subset of Pretendard: assets/fonts/README.md), inlined into module views' frames
  cpSync(new URL('../assets/fonts/TableViewSans-latin.woff2', import.meta.url), new URL('fonts/TableViewSans-latin.woff2', out))
  cpSync(new URL('../assets/fonts/LICENSE-TableViewSans.txt', import.meta.url), new URL('fonts/LICENSE-TableViewSans.txt', out))
}
for (const f of ['index.html', 'style.css', 'gpu-bench.html']) cpSync(new URL(`../src/ui/${f}`, import.meta.url), new URL(f, out))
// Original Table frame, bundled locally. The home host serves no new paths.
const cover = readFileSync(new URL('../evidence/usable-2026-12-16/lumen-drift-traced-6s.jpg', import.meta.url))
writeFileSync(new URL('home.html', out), readFileSync(new URL('../src/ui/home.html', import.meta.url), 'utf8')
  .replace('LUMEN_FRAME', cover.toString('base64')))
// hand tracking (MediaPipe, Apache-2.0): its WASM runtime from the pinned package and the model from assets/mediapipe
// (sha256 checked), served with the page — nothing is fetched from elsewhere while working
mkdirSync(new URL('mediapipe/', out), { recursive: true })
for (const f of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']) cpSync(new URL(`../node_modules/@mediapipe/tasks-vision/wasm/${f}`, import.meta.url), new URL(`mediapipe/${f}`, out))
{
  const m = readFileSync(new URL('../assets/mediapipe/hand_landmarker.task', import.meta.url))
  if (createHash('sha256').update(m).digest('hex') !== 'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1') throw new Error('assets/mediapipe/hand_landmarker.task is not the pinned model')
  writeFileSync(new URL('mediapipe/hand_landmarker.task', out), m)
}
// the denoiser's weights (assets/oidn: Open Image Denoise, Apache-2.0), served with the page
cpSync(new URL('../assets/oidn/', import.meta.url), new URL('oidn/', out), { recursive: true })
console.log('ui built')
