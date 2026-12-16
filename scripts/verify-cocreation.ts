/**
 * Co-creation with RENAT AI, end to end (V2-IMPL-85). The person is played by this script through the same HTTP API as
 * the page (a human session from the launch link); the AI is whatever answers as `ai:renat` — here RENAT's own bridge
 * (genesis.table_cocreate in the AI repository) with its models; this script never decides anything for the AI.
 *  1. the person points at the drone and says how it should live; RENAT reads the context, plans, invents a law,
 *     Table translates it, RENAT applies it under the fence — measured: line → applied, and what the drone does now;
 *  2. the person says something else, and while RENAT is still working, cuts in (interrupt) and sets the brightness
 *     by hand: RENAT's work in flight is cut, nothing of it lands later, the person's value stands.
 *   node scripts/verify-cocreation.ts <work-dir> --out e.json [--wait 600]
 * (start the host first with `node src/host/server.ts <work-dir> --port N` and pass --host http://127.0.0.1:N, or let
 * this script start it: it prints the host URL and token file for the bridge, then waits for it)
 */
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { lowerAct, lowerActReady } from '../src/core/act.ts'
import { Session } from '../src/host/session.ts'

const args = process.argv.slice(2), arg = (k: string, d?: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : d)
const dir = args[0]!, out = arg('--out', 'cocreation.json')!, wait = Number(arg('--wait', '900')) * 1000
// the work: a drone whose brightness is a parameter, a slow pulse beside it (something a law could follow)
const DRONE = `import("stdfaust.lib");
b = hslider("bright",0.3,0,1,0.0001) : si.smooth(0.995);
process = (os.sawtooth(82.4) + os.sawtooth(82.4 * 1.004) * 0.7) : fi.resonlp(150 + 4000 * b * b, 1.5, 1) * (0.05 + 0.2 * b) <: _, _;`
{
  const s = Session.create(dir, 'cocreation', 'Co-creation check')
  const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, `title "Co-creation check"
clock rate=100 duration=12 audio=48000
pulse = oscillator(freq=0.25, amp=0.5, offset=0.5) @control
drone = faust(code=${JSON.stringify(DRONE)})
spk = audio_out(gain=0.6)
drone.out1 -> spk.left; drone.out2 -> spk.right`))
  if (!low.ok) { console.log(JSON.stringify(low.errors)); process.exit(1) }
  const h = s.store.current.head
  if (!s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'piece', ops: low.ops }).ok) process.exit(1)
  s.close()
}
const srv = spawn(process.execPath, [join(import.meta.dirname, '../src/host/server.ts'), dir, '--port', arg('--port', '0')!], { stdio: ['ignore', 'pipe', 'inherit'] })
const launch: string = await new Promise(res => srv.stdout!.once('data', (d: Buffer) => res(/(http:\/\/\S+\/\?k=[\w-]+)/.exec(String(d))![1]!)))
const host = launch.split('/?')[0]!
// a human session, as the page has: the launch link sets the cookie
const lr = await fetch(launch, { redirect: 'manual' }), cookie = (lr.headers.get('set-cookie') ?? '').split(';')[0]!
const human = (p: string, body?: unknown) => fetch(host + p, body === undefined ? { headers: { cookie } } : { method: 'POST', headers: { cookie, 'x-renat-human': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json() as Promise<any>)
writeFileSync(join(dir, 'cocreation-host.txt'), host)
console.log(JSON.stringify({ host, token_file: join(dir, '.table-session.json') }))
const steps: any[] = []; let ok = true
const check = (step: string, cond: unknown, detail?: unknown) => { steps.push({ step, passed: !!cond, ...(detail !== undefined ? { detail } : {}) }); ok &&= !!cond }
const until = async <T>(f: () => Promise<T | null | undefined | false>, ms: number, every = 100): Promise<T | null> => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await f(); if (v) return v; await new Promise(r => setTimeout(r, every)) } return null }
try {
  // wait for the AI to be listening (its first presence) — the bridge is started by the operator with the host above
  const ready = await until(async () => (await human('/api/presence')).agent ? true : (readFileSync(join(dir, 'cocreation-host.txt'), 'utf8') && null), wait, 500)
  void ready
  // 1. point and speak
  await human('/api/presence', { nodes: ['drone'] })
  const t1 = Date.now()
  await human('/api/utterance', { text: '이 소리가 숨 쉬듯 천천히 부풀었다 가라앉게 해 줘. 옆의 맥박을 따라가되 너무 똑같지는 않게.' })
  const applied = await until(async () => { const w = await human('/api/work'); const ids = Object.keys(w.content.nodes); return ids.some(i => i.startsWith('renat_law')) ? w : null }, wait, 250)
  const t1d = Date.now() - t1
  check('the person points at the drone and speaks: RENAT\'s law is applied to it', !!applied, { seconds: t1d / 1000 })
  if (applied) {
    const id = Object.keys(applied.content.nodes).find((i: string) => i.startsWith('renat_law'))!
    const edges = Object.values(applied.content.edges).filter((e: any) => e.from.node === id || e.to.node === id).map((e: any) => `${e.from.node}.${e.from.port} -> ${e.to.node}.${e.to.port}`)
    const probe = await fetch(`${host}/api/probe?node=${id}&port=out&format=json`, { headers: { cookie } }).then(r => r.json()).catch(() => null) as any
    check('…wired into the drone, its law in Table\'s language, moving', edges.some((e: string) => /-> drone\./.test(e)) && /rms/.test(probe?.line ?? ''), { law: applied.content.nodes[id].params.law, edges, probe: probe?.line })
  }
  const said = (await human('/api/utterances')).utterances.filter((u: any) => u.who === 'agent').map((u: any) => u.text)
  check('RENAT said what it would do', said.length > 0, said)
  // 2. a second wish; cut in while RENAT works; set the brightness by hand
  const before = await human('/api/work'), lawsBefore = Object.keys(before.content.nodes).filter((i: string) => i.startsWith('renat_law')).length
  await human('/api/utterance', { text: '이번엔 거칠고 빠르게 떨리게 해 봐.' })
  const working = await until(async () => { const a = (await human('/api/presence')).agent; return a && ['thinking', 'trying'].includes(a.doing) ? a.doing : null }, 120000, 50)
  const tcut = Date.now()
  const fence = (await human('/api/interrupt', { reason: '사람이 끼어듦' })).fence
  // by hand, on the very thing RENAT was changing: the law that drives the drone, held still at 0.77
  const lawId = Object.keys(before.content.nodes).find((i: string) => i.startsWith('renat_law'))
  const hw = await human('/api/work')
  const mine = lawId ? await human('/api/commit', { commandId: `human-${Date.now()}`, expectedRevision: hw.head.revision, expectedHash: hw.head.hash, label: 'by hand', ops: [{ op: 'setParam', node: lawId, param: 'law', value: 'vec3(0.77, 0.0, 0.0)' }] }) : { ok: false }
  // RENAT's turn ends (logged by the bridge); nothing of it lands afterwards
  await new Promise(r => setTimeout(r, 15000))
  const after = await human('/api/work'), lawsAfter = Object.keys(after.content.nodes).filter((i: string) => i.startsWith('renat_law')).length
  check('the person cut in while RENAT was working', !!working && fence > 0 && mine.ok, { while: working, fence, human_edit: mine.ok })
  check('…nothing RENAT was making then landed, and the person\'s value stands', lawsAfter === lawsBefore && !!lawId && after.content.nodes[lawId].params.law === 'vec3(0.77, 0.0, 0.0)', { laws_before: lawsBefore, laws_after: lawsAfter, law_now: lawId && after.content.nodes[lawId].params.law, waited_s: (Date.now() - tcut) / 1000 })
} finally {
  writeFileSync(out, JSON.stringify({ ok, steps }, null, 1))
  console.log(JSON.stringify({ ok, steps }, null, 1))
  srv.kill()
}
process.exit(ok ? 0 : 1)
