// The capability report (V2-IMPL-102): what each claimed author brought, how far it got, how long it took, why the
// rest failed, kept apart by origin (development session vs RENAT AI), and surviving a reopen.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { Session } from '../src/host/session.ts'
import { files, makeModule, sig, tmp } from './helpers.ts'

const FOLD = `import numpy as np
class Fold:
    def init(self, p, seed):
        self.d = float(p["drive"]); return {"ready": True}
    def step(self, inputs, n, rate_hz):
        x = inputs.get("in", np.zeros(n))
        return {"out": np.sin(self.d * np.pi / 2 * x)}
`
const fold = (dir: string) => makeModule(dir, {
  id: 'ai.fold_report', cls: 'Fold', code: FOLD,
  ports: [sig('in', 'in', '1', { time_domain: 'audio', optional: true }), sig('out', 'out', '1', { time_domain: 'audio' })],
  params: [{ id: 'drive', type: 'number', default: 1, range: [0, 20], update: 'rebuild' }],
  fixture: { id: 'ai.fold_report', cases: [{ id: 'bounded', params: {}, n: 64, rate_hz: 48000, expect: { out: [{ check: 'finite' }] } }] },
})

test('the capability report keeps the development session and RENAT AI apart, with outcomes and causes', async t => {
  const work = tmp(t)
  let s = Session.create(work, 'report')
  const bundle = files(fold(join(tmp(t), 'fold')), ['module.json', 'module.py', 'fixture.json'])
  const a = await s.propose({ intent: 'fold', origin: 'ai:dev-session', files: bundle, suggest: { node: { id: 'fx' } } })
  assert.equal(a.status, 'validated')
  assert.ok((await s.trialProposal(a.id, {})).ok)
  const h = s.store.current.head
  assert.ok(s.apply(a.id, 'human', { revision: h.revision, hash: h.hash }).ok)
  const b = await s.propose({ intent: 'fold, but forgot tests', origin: 'ai:renat', files: { 'module.json': bundle['module.json']!, 'module.py': bundle['module.py']! } })
  assert.equal(b.status, 'rejected')
  const c = await s.propose({ intent: 'fold again', origin: 'ai:renat', files: bundle })
  assert.equal(c.status, 'validated')
  const r1 = s.capabilityReport()
  assert.deepEqual([r1.origins['ai:dev-session']!.proposed, r1.origins['ai:dev-session']!.tried, r1.origins['ai:dev-session']!.applied], [1, 1, 1])
  assert.deepEqual([r1.origins['ai:renat']!.proposed, r1.origins['ai:renat']!.validated, r1.origins['ai:renat']!.rejected, r1.origins['ai:renat']!.applied], [2, 1, 1, 0])
  assert.match(Object.keys(r1.origins['ai:renat']!.failures).join(), /fixture/)
  assert.ok(r1.origins['ai:dev-session']!.median_seconds_to_applied! >= 0)
  s.close()
  s = Session.open(work); t.after(() => s.close())
  assert.deepEqual(s.capabilityReport().origins, r1.origins, 'the report survives a reopen (it is read from proposals.jsonl)')
})
