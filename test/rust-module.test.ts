/**
 * Module verification in Rust (rust/renat-core module.rs) = verifyStored (src/core/registry.ts): the sealed
 * fixture modules and tampered copies of them (a source changed, a file planted beside, the manifest changed
 * after sealing, a duplicate port or parameter, an invalid default, a path out of the directory, broken JSON,
 * no init) get the same answer — the manifest, or the same refusal code and message.
 */
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { verifyStored } from '../src/core/registry.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { FIXTURES, tmp } from './helpers.ts'

test('Rust module verification = TypeScript verifyStored, on sealed modules and tampered ones', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const eng = RustEngine.find()!
  t.after(() => eng.close())
  const ts = (dir: string) => { try { return { manifest: verifyStored(dir) } } catch (e) { return { refused: { code: (e as any).code, message: (e as Error).message } } } }
  const rust = async (dir: string) => { const r = await eng.request({ cmd: 'verify_module', dir }); return r.manifest ? { manifest: r.manifest } : { refused: r.refused } }
  const edits: [string, (d: string) => void][] = [
    ['as sealed', () => {}],
    ['a source changed', d => { const f = readdirSync(d).find(x => x.endsWith('.py'))!; writeFileSync(join(d, f), readFileSync(join(d, f), 'utf8') + '\n# x\n') }],
    ['a file planted beside', d => { mkdirSync(join(d, '__pycache__')); writeFileSync(join(d, '__pycache__', 'module.cpython-312.pyc'), 'x') }],
    ['the manifest changed after sealing', d => { const m = JSON.parse(readFileSync(join(d, 'module.json'), 'utf8')); m.module.title += ' (edited)'; writeFileSync(join(d, 'module.json'), JSON.stringify(m, null, 1)) }],
    ['a duplicate port', d => { const m = JSON.parse(readFileSync(join(d, 'module.json'), 'utf8')); m.ports.push(m.ports[0]); writeFileSync(join(d, 'module.json'), JSON.stringify(m)) }],
    ['a duplicate parameter', d => { const m = JSON.parse(readFileSync(join(d, 'module.json'), 'utf8')); if (m.parameters.length) m.parameters.push(m.parameters[0]); else m.parameters.push({ id: 'a', type: 'number', default: 1 }, { id: 'a', type: 'number', default: 1 }); writeFileSync(join(d, 'module.json'), JSON.stringify(m)) }],
    ['an invalid default', d => { const m = JSON.parse(readFileSync(join(d, 'module.json'), 'utf8')); m.parameters.push({ id: 'zz', type: 'integer', default: 1.5, update: 'live', modulatable: false }); writeFileSync(join(d, 'module.json'), JSON.stringify(m)) }],
    ['a path out of the directory', d => { const m = JSON.parse(readFileSync(join(d, 'module.json'), 'utf8')); m.source.files[0].path = '../outside.py'; writeFileSync(join(d, 'module.json'), JSON.stringify(m)) }],
    ['broken JSON', d => { writeFileSync(join(d, 'module.json'), readFileSync(join(d, 'module.json'), 'utf8') + ' x') }],
    ['a duplicate key', d => { writeFileSync(join(d, 'module.json'), readFileSync(join(d, 'module.json'), 'utf8').replace('{', '{"lce": "x", ')) }],
    ['no init', d => { const m = JSON.parse(readFileSync(join(d, 'module.json'), 'utf8')); m.lifecycle.supports = ['step']; writeFileSync(join(d, 'module.json'), JSON.stringify(m)) }],
    ['no module id', d => { const m = JSON.parse(readFileSync(join(d, 'module.json'), 'utf8')); m.module.id = ''; writeFileSync(join(d, 'module.json'), JSON.stringify(m)) }],
  ]
  let n = 0, refused = 0
  for (const fx of readdirSync(FIXTURES)) for (const [what, edit] of edits) {
    const d = join(tmp(t), `${fx}-${n++}`)
    cpSync(join(FIXTURES, fx), d, { recursive: true })
    edit(d)
    const [a, b] = [ts(d), await rust(d)]
    if (a.refused) refused++
    assert.deepEqual(b, a, `${fx}: ${what}`)
  }
  assert.ok(n >= 40 && refused >= n - 4, `${n} cases, ${refused} refused`)
})
