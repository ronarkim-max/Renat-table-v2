/**
 * Live capability extension through the host API: a proposal (new module source + manifest + tests)
 * is validated in isolation, applied as one undoable transaction, edited directly, and survives reopen.
 * Also: the host's local-only access rules.
 */
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import { startServer } from '../src/host/server.ts'
import { Session } from '../src/host/session.ts'
import { files, makeModule, sig, tmp } from './helpers.ts'

const BALL = `import numpy as np
class Ball:
    """Ball under gravity bouncing on a floor with restitution; input = upward push (m/s^2)."""
    def init(self, p, seed):
        self.p = dict(p); self.h = float(p["height"]); self.v = 0.0
        return {"ready": True}
    def step(self, inputs, n, rate_hz):
        dt = 1.0 / rate_hz; g = self.p["gravity"]; e = self.p["restitution"]
        push = inputs.get("push", np.zeros(n)); out = np.empty(n)
        for i in range(n):
            self.v += (push[i] - g) * dt; self.h += self.v * dt
            if self.h < 0: self.h = -self.h * e; self.v = -self.v * e
            out[i] = self.h
        return {"height": out}
    def snapshot(self): return {"h": self.h, "v": self.v}
    def restore(self, s): self.h, self.v = float(s["h"]), float(s["v"]); return {"restored": True}
    def reset(self): self.h = float(self.p["height"]); self.v = 0.0; return {"reset": True}
`

function ballModule(dir: string, extra: { trust?: string; permissions?: any; fixtureExpect?: any } = {}) {
  return makeModule(dir, {
    id: 'ai.bouncing_ball', title: 'Bouncing ball', cls: 'Ball', code: BALL,
    supports: ['init', 'step', 'snapshot', 'restore', 'reset'],
    ports: [sig('push', 'in', 'm/s^2', { optional: true }), sig('height', 'out', 'm')],
    params: [
      { id: 'height', type: 'number', default: 2, range: [0, 100], unit: 'm', update: 'rebuild' },
      { id: 'gravity', type: 'number', default: 9.81, range: [0, 100], unit: 'm/s^2', update: 'live', modulatable: true },
      { id: 'restitution', type: 'number', default: 0.8, range: [0, 1], update: 'live' },
    ],
    fixture: {
      id: 'ai.bouncing_ball', cases: [
        { id: 'stays_above_floor', params: {}, n: 500, rate_hz: 100, expect: extra.fixtureExpect ?? { height: [{ check: 'bounds', min: 0, max: 2.0001 }, { check: 'finite' }] } },
        { id: 'resume', ops: [{ op: 'init', params: { height: 2, gravity: 9.81, restitution: 0.8 }, seed: 0 }, { op: 'step', inputs: {}, n: 200, rate_hz: 100 },
          { op: 'reset' }, { op: 'step', inputs: {}, n: 120, rate_hz: 100 }, { op: 'snapshot' }, { op: 'reset' }, { op: 'restore', from_op: 4 }, { op: 'step', inputs: {}, n: 80, rate_hz: 100 }],
          expect: { '@resume_equals_uninterrupted': { a: 0, b: [1, 2], port: 'height', atol: 1e-12 } } },
      ],
    },
    ...(extra.trust ? { trust: extra.trust } : {}),
    ...(extra.permissions ? { permissions: extra.permissions } : {}),
  })
}

const NAMES = ['module.json', 'module.py', 'fixture.json']

test('proposal → isolated validation → apply as one undoable step → direct edit → reopen', async t => {
  const work = tmp(t)
  let s = Session.create(work, 'live1')
  const osc = s.store.registry.native('renat.prim.oscillator').manifest.module.hash
  let h = s.store.current.head
  assert.ok(s.commit({ commandId: 'b1', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'push source', ops: [
    { op: 'pinModule', pin: s.store.registry.pinOf(osc) },
    { op: 'addNode', node: { id: 'push', module: osc, label: 'Push', params: { freq: 0.25, amp: 8, offset: 0 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
  ] }).ok)
  const before = s.store.current.head
  const p = await s.propose({
    intent: 'a ball that bounces and gets pushed by the oscillator', origin: 'ai:dev-planner(test)',
    files: files(ballModule(join(tmp(t), 'ball')), NAMES),
    suggest: { node: { id: 'ball', label: 'Ball', params: { restitution: 0.7 } }, connect: [{ from: { node: 'push', port: 'out' }, to: { node: '$new', port: 'push' } }],
      surface: { id: 'ball_panel', title: 'Bounce', controls: [{ kind: 'slider', id: 'r', bind: { node: '$new', param: 'restitution' } }] } },
  })
  assert.equal(p.status, 'validated', p.error)
  assert.equal(p.evidence.conformance!.passed, true)
  assert.deepEqual(s.store.current.head, before, 'validation never touches the work')
  assert.ok(p.preview!.controls.some(c => c.id === 'gravity' && c.unit === 'm/s^2'), 'UI generated from the module spec')

  const r = s.apply(p.id, 'human', { revision: before.revision, hash: before.hash })
  assert.ok(r.ok, JSON.stringify(r))
  const c = s.store.current.content
  assert.equal(c.nodes.ball!.params.restitution, 0.7)
  assert.ok(Object.values(c.edges).some(e => e.to.node === 'ball' && e.from.node === 'push'))
  assert.equal(c.surfaces.ball_panel!.controls[0]!.kind, 'slider')
  assert.equal(c.surfaces.ball_panel!.origin, 'ai:dev-planner(test)')
  const r1 = await s.render()
  assert.equal(r1.nodes.ball!.status, 'ok')
  const heights = r1.nodes.ball!.outputs.height as Float64Array
  assert.ok(Math.min(...heights) >= 0)

  // direct edit by a human on the AI-made node, then undo it, then undo the whole capability
  h = s.store.current.head
  assert.ok(s.commit({ commandId: 'e1', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'gravity', ops: [{ op: 'setParam', node: 'ball', param: 'gravity', value: 3 }] }).ok)
  const r2 = await s.render()
  assert.notDeepEqual(Array.from(r2.nodes.ball!.outputs.height as Float64Array), Array.from(heights))
  assert.ok(s.undo().ok)
  assert.ok(s.undo().ok)
  assert.equal(s.store.current.head.hash, before.hash, 'one undo removes the applied capability completely')
  assert.ok(s.redo().ok)
  const applied = s.store.current.head.hash
  s.close()

  // the work carries the module: reopen with no proposal, no AI, no network
  s = Session.open(work)
  t.after(() => s.close())
  assert.equal(s.store.current.head.hash, applied)
  const r3 = await s.render()
  assert.deepEqual(Array.from(r3.nodes.ball!.outputs.height as Float64Array), Array.from(heights))
})

test('proposals without tests, failing their tests, asking for network, or tampered are rejected', async t => {
  const s = Session.create(tmp(t), 'live2')
  t.after(() => s.close())
  const ok = ballModule(join(tmp(t), 'ok'))
  const noTests = files(ok, ['module.json', 'module.py'])
  assert.match((await s.propose({ intent: 'x', origin: 'ai:t', files: noTests })).error!, /fixture/)
  const failing = ballModule(join(tmp(t), 'fail'), { fixtureExpect: { height: [{ check: 'bounds', min: 5, max: 6 }] } })
  assert.match((await s.propose({ intent: 'x', origin: 'ai:t', files: files(failing, NAMES) })).error!, /failed its own fixture/)
  const net = ballModule(join(tmp(t), 'net'), { trust: 'first-party', permissions: { network: true, filesystem: 'none', subprocess: false, devices: [] } })
  assert.match((await s.propose({ intent: 'x', origin: 'ai:t', files: files(net, NAMES) })).error!, /permissions/)
  const tampered = files(ok, NAMES)
  tampered['module.py'] = tampered['module.py']! + '\nimport os\n'
  assert.match((await s.propose({ intent: 'x', origin: 'ai:t', files: tampered })).error!, /hash mismatch/)
  const escape = { ...files(ok, NAMES), '../evil.py': 'x' }
  assert.match((await s.propose({ intent: 'x', origin: 'ai:t', files: escape })).error!, /unsafe path/)
  assert.equal(s.store.current.head.revision, 0)
  assert.equal(s.store.registry.list().filter(e => e.kind === 'stored').length, 0, 'nothing admitted')
})

test('host API: localhost only, token required for changes, same command path', async t => {
  const s = Session.create(tmp(t), 'live3')
  const { server, token, url } = startServer(s, 0)
  await new Promise(r => server.once('listening', r))
  const port = (server.address() as any).port
  const base = `http://127.0.0.1:${port}`
  t.after(() => { server.close(); s.close() })
  assert.ok(url)
  const work = await (await fetch(`${base}/api/work`)).json()
  const body = JSON.stringify({ commandId: 'x1', expectedRevision: work.head.revision, expectedHash: work.head.hash, origin: 'human', label: 'title', ops: [{ op: 'setTitle', title: 'Hello' }] })
  assert.equal((await fetch(`${base}/api/commit`, { method: 'POST', body })).status, 403)
  const rebinding = await new Promise<number>((resolve, reject) => {
    const rq = request({ host: '127.0.0.1', port, path: '/api/commit', method: 'POST', headers: { host: 'evil.example', 'x-renat-token': token } }, res => { res.resume(); resolve(res.statusCode!) })
    rq.on('error', reject)
    rq.end(body)
  })
  assert.equal(rebinding, 421, 'DNS-rebinding Host header refused')
  assert.equal(s.store.current.content.title, 'Untitled')
  const ok = await fetch(`${base}/api/commit`, { method: 'POST', body, headers: { 'x-renat-token': token } })
  assert.equal(ok.status, 200)
  assert.equal(s.store.current.content.title, 'Hello')
  const intent = await fetch(`${base}/api/intent`, { method: 'POST', body: '{"text":"hi"}', headers: { 'x-renat-token': token } })
  assert.equal(intent.status, 503, 'no AI connected is an explicit state, not a failure of the work')
})
