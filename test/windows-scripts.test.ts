import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Windows PowerShell 5.1 reads a script without a byte-order mark in the system code page (cp949 on the test PC):
// one non-ASCII character can swallow a closing quote, and a hidden run then fails before writing any log
// (2026-12-12: film.ps1 never ran). The PC scripts stay ASCII, or start with a UTF-8 byte-order mark (then
// PowerShell reads them as UTF-8: the PC-only launcher run-branch.ps1 does).
test('PC scripts are ASCII or marked UTF-8 (PowerShell 5.1 reads unmarked ones in the system code page)', () => {
  const dir = join(import.meta.dirname, '..', 'scripts', 'windows')
  for (const f of readdirSync(dir).filter(x => /\.(ps1|vbs|cmd|bat)$/.test(x))) {
    const s = readFileSync(join(dir, f))
    if (s[0] === 0xef && s[1] === 0xbb && s[2] === 0xbf) continue // UTF-8 with its mark
    const bad = s.findIndex(b => b > 0x7f)
    assert.equal(bad, -1, `${f}: a non-ASCII byte at ${bad} (line ${s.subarray(0, bad).toString('latin1').split('\n').length})`)
  }
})
