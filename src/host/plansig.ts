/**
 * A realtime plan's signature: everything but the values of live parameters (and pre-rendered data by
 * hash). Two plans with the same signature differ only in values a running graph takes through param
 * messages, so the workspace sends those instead of a new plan: rebuilding a graph runs on the audio
 * thread (64 voices: 1.6 ms median, 4 ms max, more than a 2.7 ms render quantum).
 */
import { createHash } from 'node:crypto'
import { canonical } from '../core/jcs.ts'
import type { RtPlan } from '../core/rtgraph.ts'

export function planSignature(plan: RtPlan): string {
  const sha = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex')
  const nodes = plan.nodes.map(n => ({ ...n, params: Object.fromEntries(Object.entries(n.params).filter(([k]) => !(n.live ?? []).includes(k))) }))
  const externals = plan.externals.map(x => ({ node: x.node, port: x.port, domain: x.domain, data: sha(new Uint8Array(Float64Array.from(x.data).buffer)) }))
  return sha(canonical(JSON.parse(JSON.stringify({ ...plan, nodes, externals }))))
}
