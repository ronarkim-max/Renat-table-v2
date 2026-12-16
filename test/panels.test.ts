// Panels a module ships for its purpose (V2-IMPL-92, 98): only the catalog, only its own numeric parameters,
// a widget only as a sealed .html page, and what that page may read only its own signal outputs.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validatePanels } from '../src/core/ui-spec.ts'

const man = {
  source: { files: [{ path: 'module.py' }, { path: 'view.html' }] },
  ports: [{ id: 'wind', direction: 'in', type: 'signal' }, { id: 'together', direction: 'out', type: 'signal' }, { id: 'mesh', direction: 'out', type: 'geometry.mesh' }],
  parameters: [{ id: 'alignment', type: 'number' }, { id: 'birds', type: 'integer' }, { id: 'mode', type: 'enum' }],
} as any
const spec = (panels: unknown[]) => ({ catalog: 'renat.panels/0.1', panels })

test('a widget: sealed page, numeric binds, its own signal outputs to read', () => {
  const ok = validatePanels(spec([{ kind: 'widget', title: 'v', file: 'view.html', binds: ['alignment'], reads: ['together'] }]), man)
  assert.deepEqual(ok.errors, [])
  assert.deepEqual(ok.panels[0], { kind: 'widget', title: 'v', file: 'view.html', binds: ['alignment'], reads: ['together'] })
  const bad = [
    [{ kind: 'widget', title: 'v', file: 'other.html', binds: ['alignment'] }, /sealed/],
    [{ kind: 'widget', title: 'v', file: '../view.html', binds: ['alignment'] }, /sealed/],
    [{ kind: 'widget', title: 'v', file: 'view.html', binds: ['mode'] }, /numeric/],
    [{ kind: 'widget', title: 'v', file: 'view.html', binds: [] }, /numeric/],
    [{ kind: 'widget', title: 'v', file: 'view.html', binds: ['alignment'], reads: ['wind'] }, /signal outputs/],
    [{ kind: 'widget', title: 'v', file: 'view.html', binds: ['alignment'], reads: ['mesh'] }, /signal outputs/],
    [{ kind: 'script', title: 'v' }, /not in the catalog/],
  ] as const
  for (const [p, re] of bad) {
    const r = validatePanels(spec([p]), man)
    assert.equal(r.panels.length, 0, JSON.stringify(p)); assert.match(r.errors.join(' '), re)
  }
})
