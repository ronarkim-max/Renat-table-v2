/**
 * GPU measurement on this machine's browser: `node scripts/gpu-bench.ts [--out file] [--port 4891]`
 * Serves dist/ui/gpu-bench.html on 127.0.0.1, waits for the page to POST its result, writes it, exits.
 * Open the printed URL in Chrome/Edge (WebGPU). Nothing is sent anywhere else.
 */
import { createServer } from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const out = args.includes('--out') ? args[args.indexOf('--out') + 1]! : 'gpu-bench.json'
const port = args.includes('--port') ? Number(args[args.indexOf('--port') + 1]) : 4891
const dir = new URL('../dist/ui/', import.meta.url)
const srv = createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/result') {
    let b = ''
    req.on('data', c => (b += c)).on('end', () => { writeFileSync(out, JSON.stringify(JSON.parse(b), null, 1)); res.end('ok'); console.log(b); srv.close(); process.exit(0) })
    return
  }
  const f = req.url === '/' ? 'gpu-bench.html' : (req.url ?? '').slice(1)
  if (!['gpu-bench.html', 'gpu-bench.js'].includes(f)) { res.writeHead(404); return res.end() }
  res.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'text/html' })
  res.end(readFileSync(new URL(f, dir)))
})
srv.listen(port, '127.0.0.1', () => console.log(`open http://127.0.0.1:${port}/`))
setTimeout(() => { console.error('timeout'); process.exit(2) }, 180_000)
