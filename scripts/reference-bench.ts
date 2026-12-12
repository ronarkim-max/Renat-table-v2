/**
 * Does looking at the actual sound recover quick changes missed by a coarse
 * view? Includes unpaired events in both modalities and a matched budget.
 * Offline only. The argument must be a new disposable directory.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { lowerAct } from '../src/core/act.ts'
import { referenceView } from '../src/host/reference-view.ts'
import { Session } from '../src/host/session.ts'

const root = process.argv[2]!
mkdirSync(root)
process.env.RENAT_TABLE_LIBRARY = join(root,'library')
const session = Session.create(join(root,'work'), 'trace')
const ticks = 800
const both = [25, 61, 157, 233, 300, 381, 446, 489, 567, 650, 716, 783]
const visible = [...both, 97, 274, 412, 525]
const audible = [...both, 115, 364, 592, 744]
const gates = (id: string, param: string, target: number, events: number[]) =>
  events.map(i => id+'.'+param+' @ '+i/200+'..'+(i+1)/200+' = '+target).join('\n')
const text = `clock rate=200 duration=4 audio=48000
form = sweep_tube(segments=80,sides=10)
view = mesh_view()
form -> view.mesh
tone = oscillator(freq=440,amp=0,smooth_s=0.001)
other = oscillator(freq=195,amp=0.01)
out = audio_out(gain=0.4)
tone -> out.right
other -> out.left
${gates('view','scale',0.68,visible)}
${gates('tone','amp',0.3,audible)}`

const p = (x: number) => +x.toFixed(3)
try {
  const start = performance.now()
  const h = session.store.current.head
  const low = lowerAct(session.store.current.content,session.store.registry,text)
  assert.ok(low.ok, JSON.stringify(low))
  const r = session.commit({commandId:'make', expectedRevision:h.revision, expectedHash:h.hash,
    origin:'human', label:'offline test fixture', ops:low.ops})
  assert.ok(r.ok,JSON.stringify(r))
  const v = await referenceView(session,'view',r.head)
  const ready = performance.now()
  const {left,right} = v.stereo()
  assert.notDeepEqual(left,right)
  const active = new Set<number>()
  // Include the global scan. Read the sound, never the visual event times.
  const coarse = Array.from({length:32},(_,i) => 25*i)
  for (const k of coarse) active.add(k)
  for (let k = 0; k < ticks; k++) {
    let peak = 0
    for (let j = k*240; j < (k+1)*240; j++) peak = Math.max(peak,Math.abs(left[j]!),Math.abs(right[j]!))
    if (peak > 0.05) active.add(k)
  }
  const ask = performance.now()
  const queries: Record<string,number[]> = {
    coarse, sound: [...active].sort((a,b) => a-b),
    uniform: Array.from({length:active.size},(_,i) => Math.floor(i*ticks/active.size)),
    dense: Array.from({length:ticks},(_,i) => i),
  }
  const ref = new Map<number,string>()
  const results: Record<string,unknown> = {}
  for (const [name, seq] of Object.entries(queries)) {
    const t = performance.now(), cpu = process.cpuUsage(), seen: number[] = []
    const digest = createHash('sha256')
    for (const k of seq) {
      const obs = await v.frame(k/200, {width:128,height:96})
      assert.equal(obs.tick,k)
      const hash = createHash('sha256').update(obs.rgba).digest('hex')
      if (ref.has(k)) assert.equal(hash,ref.get(k))
      ref.set(k,hash)
      if (ref.get(0)! !== hash) seen.push(k)
      digest.update(obs.rgba)
    }
    const time = process.cpuUsage(cpu)
    results[name] = { frames:seq.length, ms:p(performance.now()-t), cpu_ms:(time.user+time.system)/1000,
      rgba_bytes:seq.length*128*96*4, recovered:seen.length, miss:visible.filter(i => !seen.includes(i)),
      false_positives:seen.filter(i => !visible.includes(i)), digest:digest.digest('hex') }
    if (name === 'dense') assert.deepEqual(seen,[...visible].sort((a,b) => a-b))
  }
  assert.deepEqual(session.store.current.head,r.head)
  // After the full scan, shift each matching-budget schedule through every
  // circular phase to surface accidental alignment with a particular grid.
  const shifted = (seq: number[]) => {
    const counts = Array.from({length:ticks}, (_,offset) =>
      seq.filter(i => ref.get((i+offset)%ticks) !== ref.get(0)).length)
    return {mean: counts.reduce((a,b) => a+b,0)/ticks, min: Math.min(...counts), max: Math.max(...counts)}
  }
  console.log(JSON.stringify({node:process.version,render_ms:p(ready-start),scan_ms:p(ask-ready),
    shifted:{uniform:shifted(queries.uniform!),sound:shifted(queries.sound!)},
    revision:r.head.revision,hash:r.head.hash,visual:visible,audible,results,maxRSSKiB:process.resourceUsage().maxRSS}))
} finally { session.close() }
