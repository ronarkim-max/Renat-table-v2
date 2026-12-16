/**
 * A generated module's own dependencies (LCE, V2-IMPL-91): resolved once, when the module is proposed — never while
 * a work plays — into a content-addressed folder that the module's sandbox mounts read-only at /deps.
 *
 * - Wheels only (`--only-binary=:all:`): installing runs no package's build code on this machine.
 * - Rights: every installed distribution's licence is read from its own metadata. A licence outside the permissive
 *   list (or none) refuses the module with the names, for a person to review; nothing is half-installed.
 * - The base numpy is the interpreter's own: pinned so pip does not replace it, and not copied.
 * - Network is used here only (the host, at proposal time). Workers still have none.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Manifest } from '../core/types.ts'
import { BASE_PACKAGES, depsKey, depsRoot } from '../core/python-worker.ts'

export type ResolvedPackage = { name: string; version: string; license: string }
export type DepsResult = { ok: true; dir: string | null; packages: ResolvedPackage[]; seconds: number; cached: boolean; bytes: number }
  | { ok: false; code: 'deps-failed' | 'license-review' | 'deps-unsupported'; message: string; packages?: ResolvedPackage[]; seconds: number }

const PERMISSIVE = /\b(MIT|BSD|Apache|ISC|PSF|Python Software Foundation|MPL|Mozilla Public|Unlicense|Zlib|HPND|CC0|0BSD|BSL-1\.0|Boost)\b/i
const COPYLEFT = /\b(A?GPL|LGPL|General Public License|SSPL|EUPL|CC-BY-SA|Commons Clause)\b/i

function venvPython(): string {
  const v = join(process.env.HOME ?? '', '.renat-table', 'py', 'bin', 'python3')
  return existsSync(v) ? v : (process.env.RENAT_PYTHON ?? 'python3')
}

function run(cmd: string, args: string[], timeoutMs: number): Promise<{ code: number; out: string }> {
  return new Promise(res => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let out = ''
    p.stdout.on('data', d => { out += d }); p.stderr.on('data', d => { out += d })
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs)
    p.on('close', code => { clearTimeout(t); res({ code: code ?? -1, out: out.slice(-4000) }) })
  })
}

/** The licence a distribution declares (License-Expression, then License, then the licence classifiers). */
export function licenseOf(meta: string): string {
  const expr = /^License-Expression:\s*(.+)$/m.exec(meta)?.[1]?.trim()
  if (expr) return expr
  const lic = /^License:\s*(.+)$/m.exec(meta)?.[1]?.trim()
  const cls = [...meta.matchAll(/^Classifier:\s*License :: (.+)$/gm)].map(m => m[1]!.split(' :: ').pop()!.trim()).filter(c => c !== 'OSI Approved')
  // a short identifier beats classifiers; a licence *text* (scipy puts its whole BSD text there) does not
  if (lic && lic.length < 40 && !/copyright/i.test(lic) && lic !== 'UNKNOWN') return lic
  if (cls.length) return cls.join(' OR ')
  const text = meta.split(/\n\n/)[0] ?? ''
  if (/Redistribution and use in source and binary forms/i.test(text)) return 'BSD (from licence text)'
  if (/Permission is hereby granted, free of charge/i.test(text)) return 'MIT (from licence text)'
  return lic ? lic.slice(0, 80) : 'unknown'
}

export function permissive(license: string): boolean { return PERMISSIVE.test(license) && !COPYLEFT.test(license) }

/** Resolve a manifest's dependency lock (idempotent; a resolved lock is reused by every module that asks for it). */
export async function resolveDeps(man: Manifest, opts: { timeoutMs?: number } = {}): Promise<DepsResult> {
  const t0 = performance.now()
  const secs = () => +((performance.now() - t0) / 1000).toFixed(1)
  const lock = (man.dependencies?.lock ?? []).filter(d => !BASE_PACKAGES.has(d.name.toLowerCase()))
  if (!lock.length) return { ok: true, dir: null, packages: [], seconds: 0, cached: true, bytes: 0 }
  if (process.platform === 'win32') return { ok: false, code: 'deps-unsupported', message: 'resolving module dependencies inside WSL is not built yet on Windows', seconds: 0 }
  const dir = join(depsRoot(), depsKey(lock))
  const done = join(dir, '.resolved.json')
  if (existsSync(done)) { const r = JSON.parse(readFileSync(done, 'utf8')); return { ok: true, dir, packages: r.packages, seconds: secs(), cached: true, bytes: r.bytes } }
  const py = venvPython()
  const np = await run(py, ['-I', '-c', 'import numpy; print(numpy.__version__)'], 30_000)
  const part = `${dir}.part-${process.pid}`
  rmSync(part, { recursive: true, force: true }); mkdirSync(part, { recursive: true })
  const cons = join(part, '..', `constraints-${process.pid}.txt`)
  writeFileSync(cons, np.code === 0 ? `numpy==${np.out.trim()}\n` : '')
  const specs = lock.map(d => /^[<>=!~]/.test(d.version) ? `${d.name}${d.version}` : d.version && d.version !== '*' ? `${d.name}==${d.version}` : d.name)
  const r = await run(py, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '--only-binary=:all:', '--no-compile',
    '--target', part, '-c', cons, ...specs], opts.timeoutMs ?? 300_000)
  rmSync(cons, { force: true })
  if (r.code !== 0) { rmSync(part, { recursive: true, force: true }); return { ok: false, code: 'deps-failed', message: r.out.split('\n').filter(Boolean).slice(-6).join('\n'), seconds: secs() } }
  // the base numpy stays the interpreter's own
  for (const n of readdirSync(part)) if (/^numpy(-[\d.]+\.dist-info|\.libs)?$/.test(n)) rmSync(join(part, n), { recursive: true, force: true })
  const packages: ResolvedPackage[] = readdirSync(part).filter(n => n.endsWith('.dist-info')).map(n => {
    const meta = readFileSync(join(part, n, 'METADATA'), 'utf8')
    return { name: /^Name:\s*(.+)$/m.exec(meta)?.[1]?.trim() ?? n, version: /^Version:\s*(.+)$/m.exec(meta)?.[1]?.trim() ?? '?', license: licenseOf(meta) }
  })
  const bad = packages.filter(p => !permissive(p.license))
  if (bad.length) {
    rmSync(part, { recursive: true, force: true })
    return { ok: false, code: 'license-review', message: `licences to review before use: ${bad.map(p => `${p.name} ${p.version} (${p.license})`).join(', ')}`, packages, seconds: secs() }
  }
  const du = await run('du', ['-sb', part], 30_000)
  const bytes = Number(du.out.split(/\s/)[0]) || 0
  writeFileSync(join(part, '.resolved.json'), JSON.stringify({ lock, packages, bytes, resolved: new Date().toISOString() }, null, 1))
  rmSync(dir, { recursive: true, force: true })
  renameSync(part, dir)
  return { ok: true, dir, packages, seconds: secs(), cached: false, bytes }
}
