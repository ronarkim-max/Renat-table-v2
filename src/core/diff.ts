/**
 * The typed commands that turn one work content into another: used to bring a saved version (or any
 * earlier revision) back as a candidate the human adopts in whole or in part, like any other proposal.
 * Ordered so that applying them in sequence (as a human) succeeds: pins first, then removals, a protected
 * captured state's protection lifted where it would be dropped, the clock, additions, per-node changes (protection lifted around protected value changes), connections, the
 * rest, and unpins last.
 */
import { canonical } from './jcs.ts'
import { STATE_KEY } from './document.ts'
import type { Op, WorkContent } from './types.ts'

const same = (a: unknown, b: unknown) => canonical(a as any) === canonical(b as any)

export function diffOps(from: WorkContent, to: WorkContent): Op[] {
  const ops: Op[] = []
  for (const [h, pin] of Object.entries(to.modules)) if (!from.modules[h]) ops.push({ op: 'pinModule', pin: structuredClone(pin) })
  // edges that go or change: disconnect first (an input can hold one edge)
  for (const [id, e] of Object.entries(from.edges)) if (!to.edges[id] || !same(e, to.edges[id])) ops.push({ op: 'disconnect', id })
  for (const id of Object.keys(from.nodes)) if (!to.nodes[id]) ops.push({ op: 'removeNode', id })
  // a protected captured state that anything below may drop (a clock, module, seed, domain, value or the state
  // itself changes): lift its protection first; the node's last op puts the protection the target has
  const clock = !same(from.clock, to.clock)
  const lifted = new Map<string, string[]>()
  for (const [id, f] of Object.entries(from.nodes)) {
    const n = to.nodes[id]
    if (!n || !f.state || !f.protected.includes(STATE_KEY)) continue
    if (clock || f.module !== n.module || f.seed !== n.seed || (n.domain ?? null) !== (f.domain ?? null) || !same(f.params, n.params) || !same(f.state, n.state)) {
      const prot = f.protected.filter(p => p !== STATE_KEY)
      ops.push({ op: 'setProtected', node: id, params: [...prot] }); lifted.set(id, prot)
    }
  }
  // the clock before the nodes: it clears every captured state, which the nodes then capture again
  if (clock) ops.push({ op: 'setClock', ...structuredClone(to.clock) })
  for (const [id, n] of Object.entries(to.nodes)) {
    const f = from.nodes[id]
    // a new node starts without state (addNode drops one): capture it after
    if (!f) { ops.push({ op: 'addNode', node: structuredClone(n) }); if (n.state) ops.push({ op: 'captureState', node: id, state: structuredClone(n.state) }); continue }
    // track what the node looks like after each op, so the next one starts from the right place
    let prot = lifted.get(id) ?? [...f.protected], state = clock ? null : f.state
    // a new seed or a rebuild-class value clears the state too (which values do is in the manifest, not here):
    // after either, say the target's state outright
    let unsure = false
    const dropped = Object.keys(f.params).some(k => !(k in n.params))
    if (f.module !== n.module || dropped) {
      // another module (version or kind), or values that go back to defaults: set all values at once
      // (a human may replace past protection; the module change clears captured state)
      ops.push({ op: 'replaceModule', node: id, to: n.module, params: structuredClone(n.params) })
      state = null
    } else {
      const changed = Object.keys(n.params).filter(k => !same(f.params[k], n.params[k]))
      if (changed.some(k => prot.includes(k))) { prot = prot.filter(k => !changed.includes(k)); ops.push({ op: 'setProtected', node: id, params: [...prot] }) }
      for (const k of changed) ops.push({ op: 'setParam', node: id, param: k, value: structuredClone(n.params[k]!) })
      if (changed.length) unsure = true
    }
    if (f.label !== n.label || !same(f.at, n.at)) ops.push({ op: 'setNodeMeta', node: id, ...(f.label !== n.label ? { label: n.label } : {}), ...(!same(f.at, n.at) ? { at: { ...n.at } } : {}) })
    if (f.seed !== n.seed) { ops.push({ op: 'setSeed', node: id, seed: n.seed }); unsure = true }
    if (n.domain && (f.domain ?? null) !== n.domain) { ops.push({ op: 'setDomain', node: id, domain: n.domain }); state = null }
    if ((unsure && (state || n.state)) || !same(state, n.state)) ops.push(n.state ? { op: 'captureState', node: id, state: structuredClone(n.state) } : { op: 'clearState', node: id })
    if (!same([...prot].sort(), [...n.protected].sort())) ops.push({ op: 'setProtected', node: id, params: [...n.protected] })
    if (Boolean(f.pinned) !== Boolean(n.pinned)) ops.push({ op: 'setPinned', node: id, pinned: Boolean(n.pinned) })
    for (const k of new Set([...Object.keys(f.regions ?? {}), ...Object.keys(n.regions ?? {})])) {
      if (!same(f.regions?.[k] ?? [], n.regions?.[k] ?? [])) ops.push({ op: 'setRegions', node: id, param: k, regions: structuredClone(n.regions?.[k] ?? []) })
    }
    for (const k of new Set([...Object.keys(f.overrides ?? {}), ...Object.keys(n.overrides ?? {})])) {
      const a = f.overrides?.[k], b = n.overrides?.[k]
      if (same(a ?? null, b ?? null)) continue
      ops.push(b ? { op: 'setOverride', node: id, param: k, ...structuredClone(b) } as Op : { op: 'clearOverride', node: id, param: k })
    }
  }
  for (const [id, e] of Object.entries(to.edges)) if (!from.edges[id] || !same(from.edges[id], e)) ops.push({ op: 'connect', edge: structuredClone(e) })
  if (from.title !== to.title) ops.push({ op: 'setTitle', title: to.title })
  for (const [id, s] of Object.entries(to.surfaces)) if (!from.surfaces[id] || !same(from.surfaces[id], s)) ops.push({ op: 'putSurface', surface: structuredClone(s) })
  for (const id of Object.keys(from.surfaces)) if (!to.surfaces[id]) ops.push({ op: 'removeSurface', id })
  for (const [id, k] of Object.entries(to.constraints ?? {})) if (!same(from.constraints?.[id] ?? null, k)) ops.push({ op: 'putConstraint', constraint: structuredClone(k) })
  for (const id of Object.keys(from.constraints ?? {})) if (!to.constraints?.[id]) ops.push({ op: 'removeConstraint', id })
  for (const h of Object.keys(from.modules)) if (!to.modules[h]) ops.push({ op: 'unpinModule', hash: h })
  return ops
}
