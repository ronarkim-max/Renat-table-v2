/**
 * The invent → run → observe → revise loop before a person is asked: an agent proposes a module, tries it in
 * a copy of the work with different values, reads what each does to the speaker (loudness, brightness, pitch)
 * and to the new node's outputs, and only then the person applies one. Trying changes nothing: no revision,
 * no module admitted into the work's store, protections untouched.
 */
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Session } from '../src/host/session.ts'
import type { Op } from '../src/core/types.ts'
import { files, makeModule, sig, tmp } from './helpers.ts'

// a sine wavefolder: drive folds the wave back on itself (more drive, more upper partials)
const FOLD = `import numpy as np
class Fold:
    """Sine wavefolder: out = sin(drive * pi/2 * in)."""
    def init(self, p, seed):
        self.d = float(p["drive"]); return {"ready": True}
    def step(self, inputs, n, rate_hz):
        x = inputs.get("in", np.zeros(n))
        return {"out": np.sin(self.d * np.pi / 2 * x)}
    def snapshot(self): return {}
    def restore(self, s): return {"restored": True}
    def reset(self): return {"reset": True}
`
const NAMES = ['module.json', 'module.py', 'fixture.json']
const audio = (id: string, dir: 'in' | 'out', extra = {}) => sig(id, dir, '1', { time_domain: 'audio', ...extra })

function foldModule(dir: string) {
  return makeModule(dir, {
    id: 'ai.sine_fold', title: 'Sine fold', cls: 'Fold', code: FOLD,
    supports: ['init', 'step', 'snapshot', 'restore', 'reset'],
    ports: [audio('in', 'in', { optional: true }), audio('out', 'out')],
    params: [{ id: 'drive', type: 'number', default: 1, range: [0, 20], update: 'rebuild' }],
    fixture: { id: 'ai.sine_fold', cases: [{ id: 'bounded', params: {}, n: 256, rate_hz: 48000, expect: { out: [{ check: 'bounds', min: -1, max: 1 }, { check: 'finite' }] } }] },
  })
}

test('an agent tries its proposal with two values, reads the difference, and nothing in the work changes', async t => {
  const work = tmp(t)
  const s = Session.create(work, 'trial1')
  t.after(() => s.close())
  const reg = s.store.registry
  const osc = reg.native('renat.prim.oscillator').manifest.module.hash, spk = reg.native('renat.prim.audio_out').manifest.module.hash
  let h = s.store.current.head
  assert.ok(s.commit({ commandId: 'b', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'tone', ops: [
    { op: 'pinModule', pin: reg.pinOf(osc) }, { op: 'pinModule', pin: reg.pinOf(spk) }, { op: 'setClock', rate_hz: 100, duration_s: 1, audio_hz: 48000 } as Op,
    { op: 'addNode', node: { id: 'tone', module: osc, label: 'Tone', params: { freq: 220, amp: 0.8 }, seed: 0, protected: ['amp'], state: null, at: { x: 0, y: 0 }, domain: 'audio' } },
    { op: 'addNode', node: { id: 'spk', module: spk, label: 'Speaker', params: { gain: 0.5 }, seed: 0, protected: [], state: null, at: { x: 300, y: 0 } } },
    { op: 'connect', edge: { id: 'e0', from: { node: 'tone', port: 'out' }, to: { node: 'spk', port: 'left' } } },
  ] }).ok)
  h = s.store.current.head
  const p = await s.propose({
    intent: 'fold the tone so it brightens as drive rises', origin: 'ai:inventor(test)',
    files: files(foldModule(join(tmp(t), 'fold')), NAMES),
    suggest: { node: { id: 'fold', label: 'Fold' }, connect: [
      { from: { node: 'tone', port: 'out' }, to: { node: '$new', port: 'in' } },
      { from: { node: '$new', port: 'out' }, to: { node: 'spk', port: 'left' } },
    ] },
  })
  assert.equal(p.status, 'validated', p.error)
  const storeBefore = existsSync(join(work, 'modules')) ? readdirSync(join(work, 'modules')).length : 0

  const soft = await s.trialProposal(p.id, { params: { drive: 0.5 } })
  const hard = await s.trialProposal(p.id, { params: { drive: 6 } })
  assert.ok(soft.ok && hard.ok, JSON.stringify(soft.ok ? hard : soft))
  assert.equal(soft.error, null)
  // the speaker now vs with the proposal: the same tone without it, a brighter one with more drive
  assert.ok(soft.speaker.now && soft.speaker.with_proposal && hard.speaker.with_proposal)
  assert.equal(soft.speaker.now.pitch_hz && Math.round(soft.speaker.now.pitch_hz), 220)
  const cross = (x: any) => x.crossings_hz as number
  assert.ok(cross(hard.speaker.with_proposal) > 3 * cross(soft.speaker.with_proposal), `${cross(hard.speaker.with_proposal)} vs ${cross(soft.speaker.with_proposal)}`)
  assert.ok(Number.isFinite(hard.speaker.with_proposal.integrated_lufs))
  assert.ok((soft.outputs as any).out, 'the new node\'s own output is measured too')

  // nothing changed: same head, no module admitted, the proposal still waits for a person, protection kept
  assert.deepEqual(s.store.current.head, h)
  assert.equal(existsSync(join(work, 'modules')) ? readdirSync(join(work, 'modules')).length : 0, storeBefore)
  assert.equal(s.store.registry.get(p.module!.hash), undefined, 'the staged module is dropped from memory after the trial')
  assert.equal(s.proposals.get(p.id)!.status, 'validated')
  assert.deepEqual(s.store.current.content.nodes.tone!.protected, ['amp'])

  // listening to it before applying: a realtime plan with the fold node, and again nothing changes
  const plan = await s.proposalRealtimePlan(p.id, { drive: 6 })
  assert.ok(plan && !('error' in plan), JSON.stringify(plan))
  assert.ok(JSON.stringify(plan).includes('fold'))
  assert.deepEqual(s.store.current.head, h)
  assert.equal(s.store.registry.get(p.module!.hash), undefined)

  // the person applies it (with the agent's preferred value as a direct edit afterwards)
  const r = s.apply(p.id, 'human', { revision: h.revision, hash: h.hash })
  assert.ok(r.ok, JSON.stringify(r))
  const out = await s.render()
  assert.equal(out.nodes.fold!.status, 'ok')
})

test('a proposal that is not validated cannot be tried', async t => {
  const s = Session.create(tmp(t), 'trial2')
  t.after(() => s.close())
  const r = await s.trialProposal('p-none')
  assert.equal(r.ok, false)
})

test('approval during overlapping trials produces a durable, reopenable module not a staging pin', async t => {
  const work = tmp(t)
  const s = Session.create(work, 'overlap')
  t.after(() => s.close())
  const bundle = files(foldModule(join(tmp(t), 'fold')), NAMES)
  const p = await s.propose({ intent: 'listen', origin: 'ai:trial', files: bundle, suggest: { node: { id: 'fx' } } })
  assert.equal(p.status, 'validated', p.error)
  const hash = p.module!.hash
  const h = s.store.current.head
  const persistent = join(work, 'modules', hash, 'module.json')
  const staged = join(work, 'staging', p.id, 'module.json')
  const late = s.apply(p.id, 'human', { ...h, revision: 99 })
  assert.ok(!late.ok && late.code === 'stale')
  assert.ok(!existsSync(persistent), 'refusal does not install a module')
  const measured = s.trialProposal(p.id)
  const heard = s.proposalRealtimePlan(p.id)
  assert.equal(s.store.registry.get(hash), undefined, 'a preview is not visible to ordinary commits')
  const accepted = s.apply(p.id, 'human', h)
  assert.ok(accepted.ok, JSON.stringify(accepted))
  assert.ok(existsSync(persistent) && existsSync(staged), 'readers retain their staged copy')
  const [result, plan] = await Promise.all([measured, heard])
  assert.ok(result.ok && plan && !('error' in plan))
  assert.ok(!existsSync(staged))
  assert.equal(s.store.current.head.revision, h.revision + 1)
  s.close()
  const reopened = Session.open(work)
  t.after(() => reopened.close())
  assert.equal(reopened.store.current.head.hash, accepted.head.hash)
  assert.equal((await reopened.render()).nodes.fx!.status, 'ok')
  assert.ok(reopened.undo().ok)
  assert.equal(reopened.store.current.head.hash, h.hash)
  assert.ok(reopened.redo().ok)
  assert.equal(reopened.store.current.head.hash, accepted.head.hash)
})

test('a vanished replacement target is not implicitly a request to add a new node', async t => {
  const work = tmp(t)
  const s = Session.create(work, 'missing')
  t.after(() => s.close())
  const p = await s.propose({ intent: 'replace', origin: 'ai:trial', files: files(foldModule(join(tmp(t), 'fold')), NAMES),
    suggest: { replace: 'vanished', node: { id: 'fx' } } })
  const h = s.store.current.head
  const applied = s.apply(p.id, 'human', h)
  assert.ok(!applied.ok && applied.code === 'unknown-node')
  assert.deepEqual(s.store.current.head, h)
  assert.equal(s.store.registry.get(p.module!.hash), undefined)
  assert.ok(!existsSync(join(work, 'modules', p.module!.hash)))
  assert.equal((await s.trialProposal(p.id)).ok, false)
})

test('a proposal cannot change a protected value via a human approval or publish its preview', async t => {
  const work = tmp(t)
  const s = Session.create(work, 'protect')
  t.after(() => s.close())
  const bundle = files(foldModule(join(tmp(t), 'fold')), NAMES)
  const p = await s.propose({ intent: 'add', origin: 'ai:trial', files: bundle, suggest: { node: { id: 'fx', params: { drive: 2 } } } })
  const first = s.apply(p.id, 'human', s.store.current.head)
  assert.ok(first.ok)
  assert.ok(s.commit({ commandId: 'guard', origin: 'human', expectedRevision: first.head.revision, expectedHash: first.head.hash,
    label: 'protect drive', ops: [{ op: 'setProtected', node: 'fx', params: ['drive'] }] }).ok)
  const q = await s.propose({ intent: 'replace', origin: 'ai:trial', files: bundle,
    suggest: { replace: 'fx', node: { params: { drive: 9 } } } })
  const h = s.store.current.head
  const trial = await s.trialProposal(q.id)
  assert.ok(trial.ok)
  const applied = s.apply(q.id, 'human', h)
  assert.ok(!applied.ok && applied.code === 'protected', JSON.stringify(applied))
  assert.deepEqual(s.store.current.head, h)
  assert.equal(s.store.current.content.nodes.fx!.params.drive, 2)
  assert.deepEqual(s.store.current.content.nodes.fx!.protected, ['drive'])
})

test('declining while a proposal is being validated remains a decline', async t => {
  const s = Session.create(tmp(t), 'decline')
  t.after(() => s.close())
  const promise = s.propose({ intent: 'try', origin: 'ai:trial', files: files(foldModule(join(tmp(t), 'fold')), NAMES) })
  const id = [...s.proposals.keys()][0]!
  assert.ok(s.reject(id))
  const p = await promise
  assert.equal(p.status, 'rejected')
  assert.equal(p.error, 'declined')
  assert.equal(s.apply(id, 'human', s.store.current.head).ok, false)
  assert.equal(s.store.current.head.revision, 0)
})
