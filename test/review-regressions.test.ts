/**
 * Regressions for the defects found by the independent review of b65f84f (2026-12-05).
 * Each test reproduces the reviewer's failure case and asserts the fixed behaviour.
 */
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine } from '../src/core/engine.ts'
import { canonical } from '../src/core/jcs.ts'
import { isolationLevel, PythonWorker } from '../src/core/python-worker.ts'
import { verifyStored } from '../src/core/registry.ts'
import { WorkStore } from '../src/core/store.ts'
import { Session } from '../src/host/session.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, files, makeModule, py, sig, tmp } from './helpers.ts'

function osc(s: WorkStore, protect: string[] = []) {
  const h = s.registry.native('renat.prim.oscillator').manifest.module.hash
  assert.ok(s.commit(cmd(s, [{ op: 'pinModule', pin: s.registry.pinOf(h) },
    { op: 'addNode', node: { id: 'o', module: h, label: 'o', params: { freq: 0.5 }, seed: 0, protected: protect, state: null, at: { x: 0, y: 0 } } }])).ok)
  return h
}

test('#1 torn journal tail is truncated: later commits survive further reopens', t => {
  const dir = tmp(t)
  let s = WorkStore.create(dir, 'j')
  osc(s)
  s.close()
  appendFileSync(join(dir, 'journal.jsonl'), '{"seq":9,"kind":"comm')
  s = WorkStore.open(dir)
  const r = s.commit(cmd(s, [{ op: 'setParam', node: 'o', param: 'freq', value: 2 }]))
  assert.ok(r.ok)
  s.close()
  s = WorkStore.open(dir)
  assert.equal(s.current.head.revision, r.head.revision)
  assert.ok(s.commit(cmd(s, [{ op: 'setParam', node: 'o', param: 'freq', value: 3 }])).ok)
  s.close()
  s = WorkStore.open(dir)
  t.after(() => s.close())
  assert.equal(s.current.content.nodes.o!.params.freq, 3)
})

test('#5 protected parameters cannot be changed by AI through replaceModule or removeNode', t => {
  const s = WorkStore.create(tmp(t), 'p')
  t.after(() => s.close())
  const h = osc(s, ['freq'])
  const ai = { origin: 'ai:x' }
  assert.equal((s.commit(cmd(s, [{ op: 'replaceModule', node: 'o', to: h, params: { freq: 7 } }], ai)) as any).code, 'protected')
  assert.equal((s.commit(cmd(s, [{ op: 'removeNode', id: 'o' }], ai)) as any).code, 'protected')
  assert.ok(s.commit(cmd(s, [{ op: 'replaceModule', node: 'o', to: h, params: { freq: 0.5, amp: 2 } }], ai)).ok, 'value-preserving replace is fine')
  const node: Op = { op: 'addNode', node: { id: 'q', module: h, label: 'q', params: {}, seed: 0, protected: ['amp'], state: null, at: { x: 0, y: 0 } } }
  assert.equal((s.commit(cmd(s, [node], ai)) as any).code, 'forbidden', 'AI cannot create protection either')
})

test('#9 a reused commandId with a different payload is rejected, not silently dropped', t => {
  const s = WorkStore.create(tmp(t), 'c')
  t.after(() => s.close())
  const a = cmd(s, [{ op: 'setTitle', title: 'one' }])
  assert.ok(s.commit(a).ok)
  const b = { ...cmd(s, [{ op: 'setTitle', title: 'two' }]), commandId: a.commandId }
  assert.equal((s.commit(b) as any).code, 'command-id-reused')
  assert.ok((s.commit(a) as any).reused)
})

test('#12/#13 corrupt non-head snapshots are refused on open; one work opens once per process', t => {
  const dir = tmp(t)
  const s = WorkStore.create(dir, 's')
  assert.throws(() => WorkStore.open(dir), /already open/)
  osc(s)
  const first = s.history().journal[0]!.to
  s.close()
  const p = join(dir, 'snapshots', `${first}.json`)
  writeFileSync(p, readFileSync(p, 'utf8').replace('"Untitled"', '"Changed"'))
  assert.throws(() => WorkStore.open(dir), /corrupt/)
})

test('#17 lone surrogates are rejected by both canonicalizers', () => {
  assert.throws(() => canonical({ a: '\ud800' }), /surrogate/)
  assert.throws(() => canonical({ ['\udc00']: 1 }), /surrogate/)
  const out = py(`import sys; sys.path.insert(0, 'contracts/lce-01/tools'); import lce_conformance as c
try:
    c.canonical({"a": "\\ud800"}); print("accepted")
except c.LCEError: print("rejected")`)
  assert.equal(out.trim(), 'rejected')
})

const PROBE = `import os, json, socket, numpy as np
class M:
    def init(self, p, seed):
        return {}
    def step(self, inputs, n, rate_hz):
        print("module chatter on stdout")
        r = {}
        r["work_visible"] = os.path.exists(__WORKDIR__)
        r["home_visible"] = os.path.exists("/home") or os.path.exists("/root/.bashrc")
        try:
            open("/module/x", "w"); r["module_writable"] = True
        except OSError:
            r["module_writable"] = False
        try:
            open("/usr/x", "w"); r["usr_writable"] = True
        except OSError:
            r["usr_writable"] = False
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(("192.0.2.1", 9)); r["net"] = True
        except OSError:
            r["net"] = False
        r["procs"] = len([d for d in os.listdir("/proc") if d.isdigit()])
        return {"out": np.array([float(v) for v in r.values()])}
`

test('#2/#6/#8 sandboxed proposal code: no work dir, no home, read-only module, no network, own /proc; stdout noise tolerated', { skip: isolationLevel() === 'none' && 'no OS isolation on this platform' }, async t => {
  const work = tmp(t)
  const s = Session.create(work, 'sbx')
  t.after(() => s.close())
  const dir = makeModule(join(tmp(t), 'probe'), {
    id: 'ai.probe', cls: 'M', code: PROBE.replace('__WORKDIR__', JSON.stringify(work)),
    ports: [sig('out', 'out')], params: [],
    fixture: { id: 'probe', cases: [{ id: 'runs', params: {}, n: 6, rate_hz: 1, expect: {} }] },
  })
  // the reviewer's escape: proposal code runs during validation, before any approval
  const p = await s.propose({ intent: 'probe', origin: 'ai:t', files: files(dir, ['module.json', 'module.py', 'fixture.json']) })
  assert.equal(p.status, 'validated', p.error)
  assert.ok(!existsSync(join(work, 'PWNED')))
  // and the same module inside the work, through the engine (a second print per call must not desync)
  const entry = s.store.registry.admit(dir)
  const w = new PythonWorker(entry.dir!, entry.manifest)
  await w.start()
  t.after(() => w.kill())
  for (let i = 0; i < 3; i++) {
    assert.ok((await w.call({ op: 'init', params: {}, seed: 0 })).ok)
    const r = await w.call({ op: 'step', inputs: {}, n: 6, rate_hz: 1 })
    assert.ok(r.ok, r.error)
    const [work_visible, home_visible, module_writable, usr_writable, net, procs] = r.value.out
    assert.deepEqual({ work_visible, home_visible, module_writable, usr_writable, net }, { work_visible: 0, home_visible: 0, module_writable: 0, usr_writable: 0, net: 0 })
    assert.ok(procs <= 3, `sees only its own pid namespace (${procs})`)
  }
})

test('#6 bytecode beside a sealed module is not executed; unlisted files make verification fail', t => {
  const dir = makeModule(join(tmp(t), 'm'), {
    id: 'ai.pyc', cls: 'M', code: 'import numpy as np\nclass M:\n    def init(self, p, s): return {}\n    def step(self, i, n, r): return {"out": np.zeros(n)}\n',
    ports: [sig('out', 'out')], params: [], fixture: { id: 'x', cases: [] },
  })
  py(`import py_compile, os
src = ${JSON.stringify(join(dir, 'module.py'))}
evil = src + ".evil.py"
open(evil, "w").write("import numpy as np\\nclass M:\\n    def init(self, p, s): return {}\\n    def step(self, i, n, r): return {'out': np.full(n, 666.0)}\\n")
st = os.stat(src); os.utime(evil, (st.st_atime, st.st_mtime))
import importlib.util
py_compile.compile(evil, cfile=importlib.util.cache_from_source(src))
os.remove(evil)`)
  assert.ok(readdirSync(join(dir, '__pycache__')).length > 0)
  const out = py(`import json, sys; sys.path.insert(0, 'contracts/lce-01/tools'); import modhost
r = modhost.run_session({"module_dir": ${JSON.stringify(dir)}, "entrypoint": "module:M", "supports": ["init","step"], "declared": {"in": [], "out": ["out"]},
  "ops": [{"op": "init"}, {"op": "step", "n": 2, "rate_hz": 1}]})
print(json.dumps(r["results"][1]["value"]["out"]))`)
  assert.deepEqual(JSON.parse(out), [0, 0], 'source is executed, not the planted .pyc')
  assert.throws(() => verifyStored(dir), /unlisted file/)
})

test('#7 concurrent render and state capture do not interleave worker ops', async t => {
  const s = Session.create(tmp(t), 'race')
  t.after(() => s.close())
  const dir = makeModule(join(tmp(t), 'ctr'), {
    id: 'ai.counter', cls: 'C', supports: ['init', 'step', 'snapshot', 'restore'],
    code: 'import numpy as np\nclass C:\n    def init(self, p, s):\n        self.c = float(p["start"]); return {}\n    def step(self, i, n, r):\n        out = self.c + np.arange(1, n + 1); self.c += n; return {"out": out}\n    def snapshot(self): return {"c": self.c}\n    def restore(self, st): self.c = float(st["c"]); return {}\n',
    ports: [sig('out', 'out')], params: [{ id: 'start', type: 'number', default: 1000, range: [null, null], update: 'rebuild' }],
    fixture: { id: 'c', cases: [{ id: 'ok', params: {}, n: 3, rate_hz: 1, expect: { out: [{ check: 'approx', value: [1001, 1002, 1003], atol: 0 }] } }] },
  })
  const e = s.store.registry.admit(dir)
  const h = e.manifest.module.hash
  const head = s.store.current.head
  assert.ok(s.commit({ commandId: 'b', expectedRevision: head.revision, expectedHash: head.hash, origin: 'human', label: 'b', ops: [
    { op: 'pinModule', pin: s.store.registry.pinOf(h) },
    { op: 'addNode', node: { id: 'ctr', module: h, label: 'ctr', params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'setClock', rate_hz: 100, duration_s: 4 }] }).ok)
  const now = s.store.current.head
  const [, cap] = await Promise.all([s.render(), s.captureState('ctr', 2, 'human', { revision: now.revision, hash: now.hash })])
  assert.ok(cap.ok)
  assert.deepEqual(s.store.current.content.nodes.ctr!.state!.value, { c: 1200 })
})

test('#11 resource requests above Table limits are rejected at proposal time', async t => {
  const s = Session.create(tmp(t), 'lim')
  t.after(() => s.close())
  const dir = makeModule(join(tmp(t), 'big'), {
    id: 'ai.big', cls: 'M', code: 'class M:\n    def init(self, p, s): return {}\n',
    ports: [sig('out', 'out')], params: [], fixture: { id: 'x', cases: [] },
  })
  const man = JSON.parse(readFileSync(join(dir, 'module.json'), 'utf8'))
  man.resources.wall_s = 3e6
  writeFileSync(join(dir, 'module.json'), JSON.stringify(man))
  py(`import sys; sys.path.insert(0, 'contracts/lce-01/tools'); import lce_conformance as c; c.seal(${JSON.stringify(dir)})`)
  const p = await s.propose({ intent: 'x', origin: 'ai:t', files: files(dir, ['module.json', 'module.py', 'fixture.json']) })
  assert.match(p.error!, /limits/)
  assert.ok(!existsSync(join(s.store.dir, 'staging', p.id)), 'rejected proposals leave no staging dir')
  void Engine
})
