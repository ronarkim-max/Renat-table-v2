/**
 * Demonstrated edits → reusable tools (adapted from V1 CW-605/606, app/src/loop/skill.ts @ b522bb05).
 *
 * A tool is recorded from consecutive history steps: their typed commands (rebuilt from the snapshots
 * with diffOps, so the journal need not keep ops). Nodes that existed before the recording become
 * roles ($1, $2 …) that the person binds to nodes of their choosing when running it; nodes, edges and
 * panels created inside the recording get new ids on every run. An existing connection the recording
 * removed is generalised to "the connection into role $k's input p".
 *
 * Lifecycle (V1 DL-061): draft → tested (replayed on the recording's start state it gives exactly the
 * recording's end state) → registered (by a human only; an AI may draft). Running is one command, one
 * undo step, checked first without writing (preview). A role whose node is of another module kind is
 * refused with the reason; nothing is applied to a node silently.
 */
import { diffOps } from './diff.ts'
import { canonical } from './jcs.ts'
import type { ModulePin, EdgeDoc, Op, SurfaceControl, WorkContent } from './types.ts'

export interface ToolRole { var: string; module: string; label: string; from: string; at?: { x: number; y: number } }
/** A command of the tool: an ordinary op over role vars / placeholders, or "disconnect the input of a role". */
export type ToolOp = Op | { op: 'disconnectInput'; node: string; port: string }
export interface Tool {
  id: string
  name: string
  origin: string
  status: 'draft' | 'tested' | 'registered'
  roles: ToolRole[]
  /** ids created by the recording, renamed per run: placeholder → original id */
  created: { nodes: string[]; edges: string[]; surfaces: string[] }
  ops: ToolOp[]
  recorded: { from: number; to: number; base: string; result: string }
  test?: { ok: boolean; message: string }
  /** taken from the shared library: where it was recorded and registered */
  imported?: { library: string; workId: string; title: string }
}

const isRole = (s: string) => /^\$\d+$/.test(s)

/** Rewrite every node/edge/surface id an op refers to. */
function mapIds(op: ToolOp, node: (id: string) => string, edge: (id: string) => string, surface: (id: string) => string): ToolOp {
  const o: any = structuredClone(op)
  const ctl = (c: SurfaceControl) => {
    const x: any = c
    if (x.bind?.node) x.bind.node = node(x.bind.node)
    if (x.x?.node) x.x.node = node(x.x.node)
    if (x.y?.node) x.y.node = node(x.y.node)
  }
  const ed = (e: EdgeDoc) => { e.id = edge(e.id); e.from.node = node(e.from.node); e.to.node = node(e.to.node) }
  switch (o.op) {
    case 'addNode': o.node.id = node(o.node.id); break
    case 'removeNode': o.id = node(o.id); break
    case 'connect': ed(o.edge); break
    case 'disconnect': o.id = edge(o.id); break
    case 'putSurface': o.surface.id = surface(o.surface.id); o.surface.controls.forEach(ctl); break
    case 'putConstraint': o.constraint.id = surface(o.constraint.id); o.constraint.a.node = node(o.constraint.a.node); o.constraint.b.node = node(o.constraint.b.node); break
    case 'removeConstraint': o.id = surface(o.id); break
    case 'removeSurface': o.id = surface(o.id); break
    case 'pinModule': case 'unpinModule': case 'setClock': case 'setTitle': break
    default: if (typeof o.node === 'string') o.node = node(o.node)
  }
  return o
}

/** Record a tool from the snapshots before and after each recorded step. */
export function recordTool(id: string, name: string, origin: string, steps: { seq: number; before: WorkContent; after: WorkContent }[], moduleId: (hash: string) => string): Tool {
  if (!steps.length) throw new Error('no steps to record')
  const base = steps[0]!.before
  const raw: Op[] = steps.flatMap(s => diffOps(s.before, s.after))
  const createdN: string[] = [], createdE: string[] = [], createdS: string[] = []
  for (const op of raw) {
    if (op.op === 'addNode' && !base.nodes[op.node.id]) createdN.push(op.node.id)
    if (op.op === 'connect' && !base.edges[op.edge.id]) createdE.push(op.edge.id)
    if (op.op === 'putSurface' && !base.surfaces[op.surface.id]) createdS.push(op.surface.id)
    // relation pins made in the recording get new ids per run, like panels (same id space as placeholders @s)
    if (op.op === 'putConstraint' && !base.constraints?.[op.constraint.id]) createdS.push(op.constraint.id)
  }
  const roles: ToolRole[] = []
  const role = (nid: string) => {
    if (createdN.includes(nid)) return `@n${createdN.indexOf(nid)}`
    let r = roles.find(x => x.from === nid)
    if (!r) {
      const n = base.nodes[nid]
      if (!n) throw new Error(`step refers to node ${nid} that is neither in the start state nor created`)
      r = { var: `$${roles.length + 1}`, module: moduleId(n.module), label: n.label, from: nid, at: { ...n.at } }
      roles.push(r)
    }
    return r.var
  }
  const ops: ToolOp[] = raw.map(op => {
    if (op.op === 'disconnect' && base.edges[op.id]) {
      const e = base.edges[op.id]!
      return { op: 'disconnectInput', node: role(e.to.node), port: e.to.port }
    }
    return mapIds(op, role, e => (createdE.includes(e) ? `@e${createdE.indexOf(e)}` : e), s => (createdS.includes(s) ? `@s${createdS.indexOf(s)}` : s))
  })
  const last = steps.at(-1)!
  return {
    id, name: String(name).slice(0, 120) || 'tool', origin, status: 'draft', roles, ops,
    created: { nodes: createdN, edges: createdE, surfaces: createdS },
    recorded: { from: steps[0]!.seq, to: last.seq, base: '', result: '' },
  }
}

/** Concrete commands for one run: roles bound to node ids of `content`, new ids for what the tool creates. */
export function instantiate(tool: Tool, content: WorkContent, bind: Record<string, string>, fresh: (kind: 'node' | 'edge' | 'surface', orig: string) => string, moduleId: (hash: string) => string, pinOf?: (hash: string) => ModulePin | null): { ok: true; ops: Op[] } | { ok: false; message: string } {
  for (const r of tool.roles) {
    const nid = bind[r.var]
    const n = nid ? content.nodes[nid] : undefined
    if (!n) return { ok: false, message: `role ${r.var} (${r.label}) is not bound to a node of this work` }
    if (moduleId(n.module) !== r.module) return { ok: false, message: `role ${r.var} needs a ${r.module} node; ${nid} is ${moduleId(n.module)}` }
  }
  const newN = tool.created.nodes.map(x => fresh('node', x)), newE = tool.created.edges.map(x => fresh('edge', x)), newS = tool.created.surfaces.map(x => fresh('surface', x))
  const node = (s: string) => (isRole(s) ? bind[s]! : s.startsWith('@n') ? newN[Number(s.slice(2))]! : s)
  const edge = (s: string) => (s.startsWith('@e') ? newE[Number(s.slice(2))]! : s)
  const surface = (s: string) => (s.startsWith('@s') ? newS[Number(s.slice(2))]! : s)
  // created nodes keep their place relative to the first role, as in the recording
  const r0 = tool.roles[0], b0 = r0 ? content.nodes[bind[r0.var]!] : undefined
  const dx = r0?.at && b0 ? b0.at.x - r0.at.x : 0, dy = r0?.at && b0 ? b0.at.y - r0.at.y : 0
  const ops: Op[] = []
  for (const t of tool.ops) {
    if (t.op === 'disconnectInput') {
      const nid = node(t.node)
      const e = Object.values(content.edges).find(x => x.to.node === nid && x.to.port === t.port)
      if (e) ops.push({ op: 'disconnect', id: e.id })
      continue
    }
    const o = mapIds(t, node, edge, surface) as Op
    if (o.op === 'pinModule' && content.modules[o.pin.hash]) continue
    if (o.op === 'addNode' && (dx || dy)) o.node.at = { x: o.node.at.x + dx, y: o.node.at.y + dy }
    ops.push(o)
  }
  // a tool recorded where a module was already pinned has no pinModule for it; in another work, add it
  const pinned = new Set([...Object.keys(content.modules), ...ops.flatMap(o => (o.op === 'pinModule' ? [o.pin.hash] : []))])
  const need: Op[] = []
  for (const o of ops) {
    if (o.op !== 'addNode' && o.op !== 'replaceModule') continue
    const h = o.op === 'addNode' ? o.node.module : o.to
    if (pinned.has(h)) continue
    const pin = pinOf?.(h)
    if (!pin) return { ok: false, message: `the tool uses module ${h.slice(0, 12)}…, which this work cannot pin` }
    need.push({ op: 'pinModule', pin }); pinned.add(h)
  }
  return { ok: true, ops: [...need, ...ops] }
}

/** Binding that reproduces the recording on its own start state (roles to the original nodes, original ids). */
export function selfBinding(tool: Tool): { bind: Record<string, string>; fresh: (kind: 'node' | 'edge' | 'surface', orig: string) => string } {
  return { bind: Object.fromEntries(tool.roles.map(r => [r.var, r.from])), fresh: (_k, orig) => orig }
}

export const sameContent = (a: WorkContent, b: WorkContent) => canonical(a as any) === canonical(b as any)
