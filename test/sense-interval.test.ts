import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lowerAct } from '../src/core/act.ts'
import { spectrogram } from '../src/core/features.ts'
import { decodeWav } from '../src/core/wav.ts'
import { sensePicture } from '../src/host/sense-picture.ts'
import { startServer } from '../src/host/server.ts'
import { Session } from '../src/host/session.ts'
import { tmp } from './helpers.ts'

test('a selected silent interval stays dark and identical when only its neighbours change', () => {
  const x = new Float64Array(48000)
  const blank = sensePicture(x, 48000, 12000, 24000, true)
  for (let i = 0; i < x.length; i++) if (i < 12000 || i >= 36000) x[i] = Math.cos(i * Math.PI / 10)
  const outside = sensePicture(x, 48000, 12000, 24000, true)
  assert.deepEqual(outside.png, blank.png)
  const db = spectrogram(x, 48000, 12000, 24000, 32, 64).db
  assert.ok(db.every(x => x <= -200))
  assert.throws(() => spectrogram(x, 48000, 12000, 36001, 10, 12), RangeError)
})

test('a bin-centred sinusoid has comparable absolute peak dBFS across takes', () => {
  for (const rate of [8000, 48000]) {
    const n = rate / 2
    for (const level of [1, .1, .0001]) {
      const x = Float64Array.from({ length: n }, (_, i) => level * Math.cos(2 * Math.PI * i / 16))
      const sp = spectrogram(x, rate, 0, n, 5, 128)
      const peak = Math.max(...sp.db.filter((_, i) => i % 5 === 2))
      assert.ok(Math.abs(peak - 20 * Math.log10(level)) < .01, String(peak))
    }
  }
})

test('look/listen reject empty or malformed intervals, bind the head and disclose exact samples', async t => {
  const s = Session.create(tmp(t), 'sample-instants')
  t.after(() => s.close())
  const h = s.store.current.head
  const r = lowerAct(s.store.current.content, s.store.registry, `clock rate=240 duration=1.001 audio=48000
tone = oscillator(freq=440, amp=0.5) @audio
lfo = oscillator(freq=1)`)
  assert.ok(r.ok)
  assert.ok(s.commit({ commandId: 'tone', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'start', ops: r.ops }).ok)
  const { server, token, ready } = startServer(s, 0)
  t.after(() => server.close())
  const { url } = await ready
  const request = (q: string) => fetch(url + '/api/' + q, { headers: { 'x-renat-token': token } })
  for (const q of ['from=.9&to=.1', 'from=2', 'to=0', 'to=4', 'from=bad', 'from=-1', 'to=', 'from=0&from=.5',
    'from=.250001&to=.250002', 'gain_db=Infinity', 'gain_db=121']) {
    const rep = await request('listen?node=tone&' + q)
    assert.equal(rep.status, 409, q)
    assert.equal((await rep.json()).ok, false)
  }
  const { head } = s.store.current
  for (const op of ['listen', 'look']) {
    const rep = await request(op + '?node=tone&from=.250001&to=.5&gain_db=40')
    assert.equal(rep.status, 200)
    assert.equal(rep.headers.get('x-renat-hash'), head.hash)
    assert.equal(rep.headers.get('x-renat-revision'), String(head.revision))
    const axes = JSON.parse(decodeURIComponent(rep.headers.get('x-renat-axes')!))
    assert.equal(axes.rate, 48000)
    assert.equal(axes.from_s, 12001 / 48000)
    assert.equal(axes.to_s, .5)
    assert.equal(axes.top_dbfs, -40)
    const body = new Uint8Array(await rep.arrayBuffer())
    if (op === 'listen') {
      const w = decodeWav(body)
      assert.equal(w.channels[0]!.length, 11999)
      assert.equal(w.rate, 48000)
      const normal = await request('listen?node=tone&from=.250001&to=.5')
      assert.deepEqual(body, new Uint8Array(await normal.arrayBuffer()))
    } else {
      const normal = await request('look?node=tone&from=.250001&to=.5')
      assert.ok(!Buffer.from(body).equals(Buffer.from(await normal.arrayBuffer())))
    }
  }
  const ctl = await s.sense('lfo', undefined)
  assert.ok(ctl.ok)
  assert.equal(ctl.rate, 240)
  assert.equal(decodeWav(ctl.wav).rate, 240)
  assert.equal(ctl.hi_hz, 0)
  assert.equal(s.store.current.head.hash, head.hash)
})
