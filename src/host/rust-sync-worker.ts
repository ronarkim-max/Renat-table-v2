/**
 * The worker side of RustSync: owns the renat-engine child process, passes each request line to it and
 * each reply back on the port, then wakes the waiting main thread (Atomics.notify).
 */
import { spawn } from 'node:child_process'
import { workerData } from 'node:worker_threads'
import type { MessagePort } from 'node:worker_threads'

const { path, port, flag } = workerData as { path: string; port: MessagePort; flag: SharedArrayBuffer }
const f = new Int32Array(flag)
const p = spawn(path, [], { stdio: ['pipe', 'pipe', 'inherit'] })
if (p.pid) Atomics.store(f, 1, p.pid) // the main thread can stop a hung engine itself
let buf = ''
const reply = (m: unknown) => { port.postMessage(m); Atomics.store(f, 0, 1); Atomics.notify(f, 0) }
p.stdout.setEncoding('utf8')
p.stdout.on('data', (d: string) => {
  buf += d
  let i: number
  while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) reply({ line }) }
})
p.on('exit', code => reply({ dead: `rust engine exited (${code})` }))
p.on('error', e => reply({ dead: String(e) }))
port.on('message', (m: { line?: string; kill?: boolean }) => { if (m.kill) p.kill('SIGKILL'); else p.stdin.write(m.line + '\n') })
