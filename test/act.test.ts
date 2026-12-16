/**
 * Act: a few lines of text lowered to the ordinary commands and committed as one revision. The same structure
 * reads back as Act text (round trip), a part of it can be viewed alone, errors name the line and apply
 * nothing, and an agent's Act meets the person's protection exactly like its typed commands do.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { actDigest, actGbnf, actSpec, lowerAct, renderAct } from '../src/core/act.ts'
import { applyOps } from '../src/core/document.ts'
import { Session } from '../src/host/session.ts'
import { tmp } from './helpers.ts'

const PIECE = `title "Act sketch"
clock rate=200 duration=1 audio=48000
spk = audio_out(gain=0.4)
lp.out -> spk.left, spk.right      # written before lp exists: the order of lines does not matter
osc = oscillator(freq=110, amp=0.6, shape=saw)
lfo = oscillator(freq=0.5, amp=1)
lp = filter(freq=800)
osc -> lp.in
lfo.out -> lp.cutoff_mod
`

test('a piece in a few Act lines: one revision, audio where it must be, it renders and sounds', async t => {
  const s = Session.create(tmp(t), 'act1'); t.after(() => s.close())
  const h = s.store.current.head
  const r = lowerAct(s.store.current.content, s.store.registry, PIECE)
  assert.ok(r.ok, JSON.stringify(r))
  const c0 = s.store.current.content
  const cr = s.commit({ commandId: 'a1', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act', ops: r.ops })
  assert.ok(cr.ok, JSON.stringify(cr))
  assert.equal(s.store.current.head.revision, h.revision + 1, 'one undo step')
  const c = s.store.current.content
  assert.equal(c.title, 'Act sketch')
  // the oscillator and the filter feed the speaker: audio rate; the LFO feeds only a modulation input of
  // the (now audio) filter, so it runs at audio rate too (joined through lp); nothing was written by hand
  assert.equal(c.nodes.osc!.domain, 'audio'); assert.equal(c.nodes.lp!.domain, 'audio')
  assert.deepEqual([c.nodes.osc!.params.freq, c.nodes.osc!.params.amp, c.nodes.osc!.params.shape], [110, 0.6, 'saw'])
  assert.equal(Object.keys(c.edges).length, 4)
  const digest = actDigest(c0, c)
  for (const w of ['+osc', '+lp', '+spk', '+lp.out->spk.left', 'title "Act sketch"']) assert.ok(digest.includes(w), digest)
  const out = await s.render()
  for (const [id, n] of Object.entries(out.nodes)) assert.equal(n.status, 'ok', `${id}: ${n.error}`)
  const L = out.nodes.spk!.outputs.out_left as Float64Array
  assert.ok(L.some(x => Math.abs(x) > 0.05), 'it sounds')
  assert.ok(s.undo().ok)
  assert.equal(Object.keys(s.store.current.content.nodes).length, 0)
})

test('round trip: the work written as Act rebuilds the same graph; a part of it can be viewed alone', async t => {
  const s = Session.create(tmp(t), 'act2'); t.after(() => s.close())
  let h = s.store.current.head
  const r = lowerAct(s.store.current.content, s.store.registry, PIECE)
  assert.ok(r.ok)
  assert.ok(s.commit({ commandId: 'a', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act', ops: r.ops }).ok)
  const c = s.store.current.content
  const text = renderAct(c, s.store.registry)
  assert.ok(text.length < 400, text)
  const s2 = Session.create(tmp(t), 'act2b'); t.after(() => s2.close())
  const r2 = lowerAct(s2.store.current.content, s2.store.registry, text)
  assert.ok(r2.ok, JSON.stringify(r2) + '\n' + text)
  const c2 = applyOps(s2.store.current.content, r2.ops, s2.store.registry, 'human').next
  for (const [id, n] of Object.entries(c.nodes)) {
    assert.deepEqual(c2.nodes[id]!.params, n.params, id)
    assert.equal(c2.nodes[id]!.domain, n.domain, id)
    assert.equal(c2.nodes[id]!.module, n.module, id)
  }
  const ek = (x: typeof c) => Object.values(x.edges).map(e => `${e.from.node}.${e.from.port}>${e.to.node}.${e.to.port}`).sort()
  assert.deepEqual(ek(c2), ek(c))
  assert.equal(renderAct(c2, s2.store.registry), text, 'and it writes back the same text')
  // the part around the LFO: it and the filter, the rest only counted
  const part = renderAct(c, s.store.registry, { around: ['lfo'], depth: 1 })
  assert.match(part, /^lfo = oscillator/m); assert.match(part, /^lp = filter/m)
  assert.doesNotMatch(part, /^osc =/m)
  assert.match(part, /# \d+ more connection/)
  h = s.store.current.head
  void h
})

test('errors name the line and nothing applies; selectors never guess', async t => {
  const s = Session.create(tmp(t), 'act3'); t.after(() => s.close())
  const reg = s.store.registry
  const bad = lowerAct(s.store.current.content, reg, 'a = oscillator(freq=220)\nb = oscillator(fre=3)\na.out -> nowhere.in')
  assert.equal(bad.ok, false)
  if (!bad.ok) {
    assert.deepEqual(bad.errors.map(e => e.line), [2, 3])
    assert.match(bad.errors[0]!.message, /no value fre \(it has freq/)
  }
  const h = s.store.current.head
  const two = lowerAct(s.store.current.content, reg, 'a = oscillator()\nb = oscillator()')
  assert.ok(two.ok)
  assert.ok(s.commit({ commandId: 'x', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'two', ops: two.ok ? two.ops : [] }).ok)
  const amb = lowerAct(s.store.current.content, reg, '[oscillator].freq = 3')
  assert.ok(!amb.ok && /matches 2 nodes: a, b/.test(amb.errors[0]!.message))
  const port = lowerAct(s.store.current.content, reg, 'spk = audio_out()\na -> spk')
  assert.ok(!port.ok && /which input\? spk.left, spk.right/.test(port.errors[0]!.message), JSON.stringify(port))
  const lab = lowerAct(s.store.current.content, reg, '"a".amp = 0.25')
  assert.ok(lab.ok)
})

test('an agent writing Act meets the protection like any command: a waiting candidate, the work unchanged', async t => {
  const s = Session.create(tmp(t), 'act4'); t.after(() => s.close())
  let h = s.store.current.head
  const r = lowerAct(s.store.current.content, s.store.registry, 'osc = oscillator(freq=220)\nprotect osc.freq')
  assert.ok(r.ok)
  assert.ok(s.commit({ commandId: 'p', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'p', ops: r.ops }).ok)
  assert.deepEqual(s.store.current.content.nodes.osc!.protected, ['freq'])
  h = s.store.current.head
  const ai = lowerAct(s.store.current.content, s.store.registry, 'osc.freq = 440')
  assert.ok(ai.ok)
  const cr = s.commit({ commandId: 'ai', expectedRevision: h.revision, expectedHash: h.hash, origin: 'ai:test', label: 'act', ops: ai.ok ? ai.ops : [] })
  assert.equal(cr.ok, false)
  assert.equal((cr as any).code, 'conflict-pending')
  assert.equal(s.store.current.content.nodes.osc!.params.freq, 220)
})

test('the lazy help is short: statements and names, details per module', () => {
  const s = Session.create(tmp({ after() {} } as any), 'act5')
  try {
    const top = actSpec(s.store.registry)
    assert.ok(top.length < 1200, String(top.length))
    assert.match(top, /oscillator/)
    const osc = actSpec(s.store.registry, 'oscillator')
    assert.match(osc, /^in: freq_mod\[Hz\]\? phase_mod\?/m)
    assert.match(osc, /shape="sine" \{sine\|triangle\|saw\|square\}/)
  } finally { s.close() }
})

// a sampler for the GBNF subset actGbnf writes (rules, |, groups, ? * + {m,n}, "literals", [classes])
function sampler(g: string, seed: number) {
  const rules = new Map<string, string>()
  for (const l of g.trim().split('\n')) { const i = l.indexOf(' ::= '); rules.set(l.slice(0, i), l.slice(i + 5)) }
  let x = seed >>> 0 || 1
  const rnd = (n: number) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
  type N = { k: 'lit'; v: string } | { k: 'cls'; neg: boolean; set: [number, number][] } | { k: 'ref'; v: string } | { k: 'alt'; v: N[][] } | { k: 'rep'; n: N; lo: number; hi: number }
  const parse = (s: string): N => {
    let i = 0
    const seq = (): N[] => {
      const out: N[] = []
      for (;;) {
        while (s[i] === ' ') i++
        if (i >= s.length || s[i] === '|' || s[i] === ')') return out
        let n: N
        if (s[i] === '"') { let v = ''; i++; while (s[i] !== '"') { if (s[i] === '\\') { i++; v += s[i] === 'n' ? '\n' : s[i]; } else v += s[i]; i++ } i++; n = { k: 'lit', v } }
        else if (s[i] === '[') { i++; const neg = s[i] === '^'; if (neg) i++; const set: [number, number][] = []; while (s[i] !== ']') { let a = s[i]!; if (a === '\\') { i++; a = s[i] === 'n' ? '\n' : s[i]! } i++; let b = a; if (s[i] === '-' && s[i + 1] !== ']') { i++; b = s[i]!; if (b === '\\') { i++; b = s[i] === 'n' ? '\n' : s[i]! } i++ } set.push([a.charCodeAt(0), b.charCodeAt(0)]) } i++; n = { k: 'cls', neg, set } }
        else if (s[i] === '(') { i++; const alts: N[][] = [seq()]; while (s[i] === '|') { i++; alts.push(seq()) } i++; n = { k: 'alt', v: alts } }
        else { const m = /^[a-z0-9-]+/.exec(s.slice(i))!; i += m[0].length; n = { k: 'ref', v: m[0] } }
        if (s[i] === '?') { i++; n = { k: 'rep', n, lo: 0, hi: 1 } } else if (s[i] === '*') { i++; n = { k: 'rep', n, lo: 0, hi: 3 } } else if (s[i] === '+') { i++; n = { k: 'rep', n, lo: 1, hi: 3 } }
        else if (s[i] === '{') { const m = /^\{(\d+),(\d+)\}/.exec(s.slice(i))!; i += m[0].length; n = { k: 'rep', n, lo: +m[1]!, hi: Math.min(+m[2]!, +m[1]! + 3) } }
        out.push(n)
      }
    }
    const alts: N[][] = [seq()]
    while (s[i] === '|') { i++; alts.push(seq()) }
    return { k: 'alt', v: alts }
  }
  const parsed = new Map([...rules].map(([k, v]) => [k, parse(v)]))
  let depth = 0 // deep in recursive rules: the first (shortest) choice, the fewest repeats
  const gen = (n: N): string => {
    switch (n.k) {
      case 'lit': return n.v
      case 'ref': { depth++; const o = gen(parsed.get(n.v)!); depth--; return o }
      case 'alt': return n.v[depth > 12 ? 0 : rnd(n.v.length)]!.map(gen).join('')
      case 'rep': { let o = ''; const k = depth > 12 ? n.lo : n.lo + rnd(n.hi - n.lo + 1); for (let j = 0; j < k; j++) o += gen(n.n); return o }
      case 'cls': {
        if (n.neg) { for (;;) { const c = 32 + rnd(95); if (!n.set.some(([a, b]) => c >= a && c <= b)) return String.fromCharCode(c) } }
        const [a, b] = n.set[rnd(n.set.length)]!; return String.fromCharCode(a + rnd(b - a + 1))
      }
    }
  }
  return (rule: string) => gen(parsed.get(rule)!)
}

test('the Act grammar: every node it lets a model write names a real module with real values of the right kind', () => {
  const s = Session.create(tmp({ after() {} } as any), 'act6')
  try {
    const g = actGbnf(s.store.registry)
    assert.match(g, /^root ::= /)
    assert.match(g, /"oscillator\(" \(arg-oscillator/)
    let ok = 0
    for (let k = 1; k <= 600; k++) {
      const line = sampler(g, k)('add')
      const r = lowerAct(s.store.current.content, s.store.registry, line)
      if (r.ok) { ok++; continue }
      // only a number outside its range may fail (the grammar does not know ranges)
      for (const e of r.errors) assert.match(e.message, /outside \[/, `${line}\n${JSON.stringify(r.errors)}`)
    }
    assert.ok(ok > 300, String(ok))
  } finally { s.close() }
})

test('the host: an agent reads the work as Act, writes Act (one revision, digest), a bad line changes nothing', async t => {
  const { startServer } = await import('../src/host/server.ts')
  const s = Session.create(tmp(t), 'act7'); t.after(() => s.close())
  const { server, token, ready } = startServer(s, 0)
  const { url: base } = await ready
  t.after(() => server.close())
  const H = { 'x-renat-token': token, 'content-type': 'application/json' }
  const head = () => s.store.current.head
  const post = async (body: object) => { const r = await fetch(`${base}/api/act`, { method: 'POST', headers: H, body: JSON.stringify({ origin: 'ai:test', expected: { revision: head().revision, hash: head().hash }, ...body }) }); return { status: r.status, body: await r.json() } }
  const spec = await (await fetch(`${base}/api/act/spec?module=filter`, { headers: H })).text()
  assert.match(spec, /^values: .*freq=/m)
  const w = await post({ text: 'osc = oscillator(freq=220)\nlp = filter(freq=900)\nosc -> lp.in' })
  assert.equal(w.status, 200, JSON.stringify(w.body))
  assert.match(w.body.digest, /\+osc .*\+lp .*\+osc\.out->lp\.in/)
  assert.equal(s.store.current.content.nodes.osc!.label, 'osc')
  const dry = await post({ text: 'lp.freq = 1200', dry: true })
  assert.equal(dry.body.digest, '~lp.freq=1200')
  // the change and a look at its result in one round: the would-be output, measured
  const dp = await post({ text: 'lp.freq = 1200', dry: true, probe: ['lp.out'] })
  assert.match(dp.body.probes[0], /^lp\.out /)
  assert.equal(s.store.current.content.nodes.lp!.params.freq, 900, 'dry changes nothing')
  const before = head()
  const bad = await post({ text: 'lp.freq = 1200\nlp.nope = 3' })
  assert.equal(bad.status, 422); assert.equal(bad.body.errors[0].line, 2)
  assert.deepEqual(head(), before)
  for (const path of ['/api/act?around=lp&depth=0', '/api/probe?node=lp&port=out', '/api/render']) {
    const response = await fetch(base + path, { headers: H })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('x-renat-revision'), String(head().revision))
    assert.equal(response.headers.get('x-renat-hash'), head().hash)
    await response.arrayBuffer()
  }
  const view = await (await fetch(`${base}/api/act?around=lp&depth=0`, { headers: H })).text()
  assert.equal(view, 'lp = filter(freq=900) @control\n# 1 more connection(s) to nodes outside this view\n'.replace(' @control', s.store.current.content.nodes.lp!.domain ? ` @${s.store.current.content.nodes.lp!.domain}` : ''))
  const g = await (await fetch(`${base}/api/act/grammar`, { headers: H })).text()
  assert.match(g, /^add ::= /m)
})

test('a person edits the text of a view and applies it: only what they changed changes, the rest is kept', async t => {
  const { reconcileAct, actScope } = await import('../src/core/act.ts')
  const s = Session.create(tmp(t), 'act8'); t.after(() => s.close())
  let h = s.store.current.head
  const r = lowerAct(s.store.current.content, s.store.registry, PIECE + 'protect lp.freq\n')
  assert.ok(r.ok)
  assert.ok(s.commit({ commandId: 'a', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'p', ops: r.ops }).ok)
  const c = s.store.current.content, reg = s.store.registry
  // unchanged text: nothing to do
  const same = reconcileAct(c, reg, renderAct(c, reg))
  assert.ok(same.ok && same.ops.length === 0, JSON.stringify(same))
  const sameP = reconcileAct(c, reg, renderAct(c, reg, { around: ['lfo'], depth: 1 }), actScope(c, ['lfo'], 1))
  assert.ok(sameP.ok && sameP.ops.length === 0, JSON.stringify(sameP))
  // the view around the LFO, edited: a new rate, the LFO replaced by a slower noise, a value of the filter
  const view = renderAct(c, reg, { around: ['lfo'], depth: 1 })
  const edited = view.replace(/^lfo = .*$/m, 'wob = noise(amp=0.2)').replace(/^lfo\.out -> lp\.cutoff_mod$/m, 'wob -> lp.cutoff_mod').replace(/freq=800/, 'freq=650')
  const rr = reconcileAct(c, reg, edited, actScope(c, ['lfo'], 1))
  assert.ok(rr.ok, JSON.stringify(rr))
  h = s.store.current.head
  assert.ok(s.commit({ commandId: 'b', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'edit', ops: rr.ok ? rr.ops : [] }).ok)
  const d = s.store.current.content
  assert.ok(!d.nodes.lfo && d.nodes.wob)
  assert.equal(d.nodes.lp!.params.freq, 650)
  assert.deepEqual(d.nodes.lp!.protected, ['freq'], 'the protection the text does not show is kept')
  assert.deepEqual(d.nodes.lp!.at, c.nodes.lp!.at, 'and its place')
  // connections from the part to nodes outside it (osc -> lp, lp -> spk) are still there, with their ids
  for (const e of Object.values(c.edges).filter(e => e.from.node !== 'lfo')) assert.ok(d.edges[e.id], e.id)
  assert.equal(Object.values(d.edges).filter(e => e.from.node === 'wob' && e.to.node === 'lp').length, 1)
})

test('loops: eight partials in four lines; errors keep the source line; a runaway loop is an error', async t => {
  const s = Session.create(tmp(t), 'act9'); t.after(() => s.close())
  const text = `spk = audio_out(gain=0.2)
mixer = mix()
for i in 1..8:
  p{i} = oscillator(freq={110 * i}, amp={1 / i})
  p{i}.out -> mixer.in{i}
mixer.out -> spk.left, spk.right   # {not substituted in a comment}`
  const r = lowerAct(s.store.current.content, s.store.registry, text)
  if (!r.ok) { const spec = actSpec(s.store.registry, 'mix'); assert.fail(JSON.stringify(r.errors) + '\n' + spec) }
  const c = applyOps(s.store.current.content, r.ops, s.store.registry, 'human').next
  assert.equal(c.nodes.p8!.params.freq, 880)
  assert.equal(c.nodes.p3!.params.amp, +(1 / 3).toPrecision(9))
  assert.equal(Object.values(c.edges).filter(e => e.to.node === 'mixer').length, 8)
  const one = lowerAct(s.store.current.content, s.store.registry, 'for i in 1..3: q{i} = oscillator(freq={i * 100)')
  assert.ok(!one.ok && one.errors[0]!.line === 1 && /not closed/.test(one.errors[0]!.message), JSON.stringify(one))
  const big = lowerAct(s.store.current.content, s.store.registry, 'for i in 1..100000: q{i} = oscillator()')
  assert.ok(!big.ok && /more than 4096/.test(big.errors[0]!.message))
})

test('the Act grammar has one-line loops; a loop over a module the grammar names expands and applies', async t => {
  const s = Session.create(tmp(t), 'act10'); t.after(() => s.close())
  const g = actGbnf(s.store.registry)
  assert.match(g, /^loop ::= "for " \(name " in " int/m)
  assert.match(g, /^ladd ::= lname ws "=" ws \("audio_out\(" \(larg-audio-out/m)
  // a sentence of the loop rule, with the loop name used where the grammar allows {…}
  const line = 'for i, f in [110, 220, 330]: v{i} = oscillator(freq={f}, amp={1 / i})'
  const r = lowerAct(s.store.current.content, s.store.registry, line)
  assert.ok(r.ok, JSON.stringify(r))
  let ok = 0
  for (let k = 1; k <= 300; k++) {
    const x = sampler(g, k)('loop')
    const rr = lowerAct(s.store.current.content, s.store.registry, x)
    if (rr.ok) { ok++; continue }
    // a loop line can still name what does not exist or use a name no loop gives (scope is the applier's)
    for (const e of rr.errors) assert.match(e.message, /outside \[|no loop name|no node|not an Act statement|no value|has no|which|already exists|not a finite|whole numbers|more than 4096|no (input|output)|no free/, `${x}\n${e.message}`)
  }
  void ok // random loop lines mostly name nodes that do not exist or repeat a name; what matters is the kind of error
})

test('time ranges in Act: written, read back as lines, the round trip keeps them, a person edits them in the text', async t => {
  const { reconcileAct } = await import('../src/core/act.ts')
  const s = Session.create(tmp(t), 'act11'); t.after(() => s.close())
  const h = s.store.current.head
  const r = lowerAct(s.store.current.content, s.store.registry, PIECE + 'lp.freq @ 0.25..0.5 = 2000\nlp.freq @ 0.5..1 ramp 2000..300 exp\nosc.amp @ 0..0.25 *= 0.5\n')
  assert.ok(r.ok, JSON.stringify(r))
  assert.match(actGbnf(s.store.registry), /^range ::= node "\." name " @ "/m)
  assert.ok(s.commit({ commandId: 'a', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'p', ops: r.ops }).ok)
  const c = s.store.current.content, reg = s.store.registry
  assert.deepEqual(c.nodes.lp!.regions!.freq, [{ from_s: 0.25, to_s: 0.5, mode: 'set', amount: 2000 }, { from_s: 0.5, to_s: 1, mode: 'ramp', amount: 2000, to: 300, curve: 'exp' }])
  const text = renderAct(c, reg)
  assert.match(text, /^lp\.freq @ 0\.5\.\.1 ramp 2000\.\.300 exp$/m)
  assert.ok((reconcileAct(c, reg, text) as any).ops.length === 0, 'unchanged text, nothing to do')
  const edited = text.replace('lp.freq @ 0.25..0.5 = 2000\n', '').replace('ramp 2000..300 exp', 'ramp 1500..300')
  const rr = reconcileAct(c, reg, edited)
  assert.ok(rr.ok)
  const after = applyOps(c, rr.ok ? rr.ops : [], reg, 'human').next
  assert.deepEqual(after.nodes.lp!.regions!.freq, [{ from_s: 0.5, to_s: 1, mode: 'ramp', amount: 1500, to: 300 }])
  assert.deepEqual(after.nodes.osc!.regions!.amp, c.nodes.osc!.regions!.amp)
  const out = await s.render()
  assert.equal(out.nodes.lp!.status, 'ok')
  // negative values in a ramp (as the grammar allows): an offset swinging below zero, read back the same
  const neg = lowerAct(c, reg, 'lfo.offset @ 0..1 ramp -0.5..-0.1\nlfo.offset @ 0..0.5 += -0.25\n')
  assert.ok(neg.ok, JSON.stringify(neg))
  const withNeg = applyOps(c, neg.ok ? neg.ops : [], reg, 'human').next
  assert.deepEqual(withNeg.nodes.lfo!.regions!.offset, [{ from_s: 0, to_s: 1, mode: 'ramp', amount: -0.5, to: -0.1 }, { from_s: 0, to_s: 0.5, mode: 'add', amount: -0.25 }])
  assert.match(renderAct(withNeg, reg), /^lfo\.offset @ 0\.\.1 ramp -0\.5\.\.-0\.1$/m)
})

test('one cause, named once: a line using a node whose own line failed points at that line', t => {
  const s = Session.create(tmp(t), 'w', 'w')
  try {
    const r = lowerAct(s.store.current.content, s.store.registry, 'a = oscillator(freq=2)\npitch = map_range(in_lo=0)\na -> pitch.in; pitch -> a.freq')
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.deepEqual(r.errors.map(e => e.line), [2, 3, 3])
    assert.match(r.errors[1]!.message, /^no node pitch \(its line 2 has an error\)$/)
    assert.match(r.errors[2]!.message, /^no node pitch \(its line 2 has an error\)$/)
    assert.ok(!r.errors.some(e => /not an Act statement/.test(e.message)))
  } finally { s.close() }
})

test('Act does not report refused or stale edits as a successful measurement, including a stale no-op', async t => {
  const { startServer } = await import('../src/host/server.ts')
  const s = Session.create(tmp(t), 'dry-refusal')
  t.after(() => s.close())
  const { server, token, ready } = startServer(s, 0)
  const { url } = await ready
  t.after(() => server.close())
  const old = s.store.current.head
  const l = lowerAct(s.store.current.content, s.store.registry, 'reed = oscillator(freq=220)\nprotect reed.freq')
  assert.ok(l.ok)
  assert.ok(s.commit({ commandId: 'maker', origin: 'human', expectedRevision: old.revision, expectedHash: old.hash, label: 'make', ops: l.ops }).ok)
  const fresh = s.store.current.head
  const post = async (text: string, expected: typeof old, dry = true) => {
    const res = await fetch(url + '/api/act', { method: 'POST', headers: { 'x-renat-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({ text, expected, origin: 'ai:test', dry, probe: ['reed.out'] }) })
    return { status: res.status, data: await res.json() }
  }
  const calls = t.mock.method(s, 'probe')
  for (const [text, expected, dry, code] of [
    ['reed.amp = 0.3', old, true, 'stale'],
    ['reed.freq = 330', fresh, true, 'protected'],
    ['# unchanged', old, false, 'stale'],
  ] as const) {
    const { status, data } = await post(text, expected, dry)
    assert.equal(status, 409)
    assert.equal(data.ok, false)
    assert.equal(data.code, code)
    if (dry) assert.equal(data.preview.code, code)
    assert.equal(data.probes, undefined)
  }
  assert.equal(calls.mock.callCount(), 0)
  assert.deepEqual(s.store.current.head, fresh)
  assert.deepEqual(s.store.pending(), [])
  const ok = await post('reed.amp = 0.2', fresh)
  assert.equal(ok.data.ok, true)
  assert.equal(ok.data.preview.ok, true)
  assert.equal(ok.data.probes.length, 1)
  assert.deepEqual(s.store.current.head, fresh)
})

test('a delayed Act acknowledgement identifies the original edit and a reused receipt carries no new probes', async t => {
  const { startServer } = await import('../src/host/server.ts')
  const s = Session.create(tmp(t), 'act-retry')
  t.after(() => s.close())
  const { server, token, ready } = startServer(s, 0)
  const { url } = await ready
  t.after(() => server.close())
  const post = async (text: string, expected: typeof s.store.current.head, commandId: string) => {
    const res = await fetch(url + '/api/act', { method: 'POST', headers: { 'x-renat-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({ text, expected, origin: 'ai:test', commandId, probe: ['reed.out'] }) })
    return res.json()
  }
  assert.ok((await post('reed = oscillator(freq=220)', s.store.current.head, 'start')).ok)
  const before = s.store.current.head
  const first = await post('reed.freq = 330', before, 'left')
  assert.ok(first.ok)
  assert.ok((await post('reed.freq = 440', s.store.current.head, 'right')).ok)
  const again = await post('reed.freq = 330', before, 'left')
  assert.equal(again.ok, true)
  assert.equal(again.reused, true)
  assert.equal(again.head.hash, first.head.hash)
  assert.equal(again.probes, undefined)
  assert.equal(s.store.current.content.nodes.reed!.params.freq, 440)
})

test('two connections into one input in the same text are refused with the fix, not settled silently', async t => {
  const s = Session.create(tmp(t), 'act-two'); t.after(() => s.close())
  const two = `a = oscillator(freq=220)\nb = oscillator(freq=330)\nspk = audio_out()\na.out -> spk.left\nb.out -> spk.left\n`
  const r = lowerAct(s.store.current.content, s.store.registry, two)
  assert.ok(!r.ok)
  assert.match(JSON.stringify(r.errors), /spk\.left gets two connections in this text \(a\.out, b\.out\).*mix/)
  // the same connection said twice is fine, and rewiring an existing input from the text still works
  const once = `a = oscillator(freq=220)\nspk = audio_out()\na.out -> spk.left\na.out -> spk.left\n`
  assert.ok(lowerAct(s.store.current.content, s.store.registry, once).ok)
})
