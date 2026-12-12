// Run with node scripts/true-peak-bench.ts [path to another trusted loudness.ts]
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { measure } from '../src/core/loudness.ts'

const baseline = process.argv[2] ? (await import(pathToFileURL(resolve(process.argv[2])).href)).measure : undefined
let seed = 778
const noise = () => (seed = (Math.imul(1664525,seed)+1013904223)>>>0) / 4294967296 - 0.5
const results = []
for (const rate of [44100,48000,96000]) {
  const n = rate*2
  const left = Float64Array.from({length:n},(_,i)=>0.25*Math.cos(2*Math.PI*210*i/rate) + 0.2*noise())
  const right = Float64Array.from({length:n},(_,i)=>0.56*Math.sin(0.5*Math.PI*(i+0.5)) + 0.07*noise())
  for (let k=0; k<4; k++) {
    const cost: Record<string,number> = {}
    const fns: [string, typeof measure][] = [['current',measure]]
    if (baseline) fns.push(['previous',baseline])
    if (k%2) fns.reverse()
    let result: ReturnType<typeof measure> | undefined
    for (const [id,fn] of fns) {
      const t=performance.now()
      const out=fn(left,right,rate)
      cost[id]=+(performance.now()-t).toFixed(3)
      if (result) assert.deepEqual(out,result)
      result=out
    }
    results.push({rate,repeat:k,ms:cost,result})
  }
}
console.log(JSON.stringify({node:process.version,results,maxRSSKiB:process.resourceUsage().maxRSS}))
