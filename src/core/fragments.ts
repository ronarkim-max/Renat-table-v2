/**
 * Fragments (V1 Capture/Closure CW-504/505, adapted): a part of a work cut out with what it needs to run
 * elsewhere, kept in a library shared by works, and put into another work as one undoable command.
 *
 * closure() computes, from the work and a set of nodes: the nodes as they are (parameters, protection,
 * overrides, time ranges, captured state), the edges inside, the cut inputs (each marked required or
 * optional) and cut outputs, the module pins, the constraints kept (both ends inside) and cut, and a
 * verdict: runnable / needs-inputs (a required input was cut) / needs-binding (a module that is not a
 * native primitive: its files do not travel yet, so only a work that already holds it can take it).
 * Nothing is inferred or estimated: everything in a fragment is copied from one revision of the source.
 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonical } from './jcs.ts'
import { STATE_KEY } from './document.ts'
import { verifyStored, type Registry } from './registry.ts'
import type { ConstraintPin, EdgeDoc, ModulePin, NodeDoc, Op, WorkContent } from './types.ts'
import type { Tool } from './tools.ts'

export interface CutInput { node: string; port: string; required: boolean; was: { node: string; port: string } }
export interface CutOutput { node: string; port: string; to: { node: string; port: string }[] }
export type Verdict = 'runnable' | 'needs-inputs' | 'needs-binding'
export interface Fragment {
  kind: 'renat.fragment/0'
  title: string
  source: { workId: string; title: string; revision: number; hash: string }
  nodes: NodeDoc[]
  edges: EdgeDoc[]
  modules: ModulePin[]
  constraints: ConstraintPin[]
  cut: { inputs: CutInput[]; outputs: CutOutput[]; constraints: string[] }
  state: { node: string; captured: boolean; stateful: boolean }[]
  /** non-native modules whose sealed files travel with the fragment (library modules/<hash>); a person admits them on insert */
  carried: string[]
  verdict: Verdict
  reasons: string[]
}

export function closure(content: WorkContent, head: { revision: number; hash: string }, ids: string[], registry: Registry, title: string, carry?: (hash: string) => boolean): Fragment {
  const set = new Set(ids)
  const missing = ids.filter(id => !content.nodes[id])
  if (missing.length) throw new Error(`no such node: ${missing.join(', ')}`)
  if (!ids.length) throw new Error('a fragment needs at least one node')
  const nodes = ids.map(id => structuredClone(content.nodes[id]!))
  const edges: EdgeDoc[] = [], inputs: CutInput[] = [], outs = new Map<string, CutOutput>()
  for (const e of Object.values(content.edges)) {
    const a = set.has(e.from.node), b = set.has(e.to.node)
    if (a && b) edges.push(structuredClone(e))
    else if (b) {
      const man = registry.get(content.nodes[e.to.node]!.module)?.manifest
      const port = man?.ports.find(p => p.id === e.to.port)
      inputs.push({ node: e.to.node, port: e.to.port, required: !port?.optional, was: { ...e.from } })
    } else if (a) {
      const k = `${e.from.node}.${e.from.port}`
      const o = outs.get(k) ?? { node: e.from.node, port: e.from.port, to: [] }
      o.to.push({ ...e.to }); outs.set(k, o)
    }
  }
  const hashes = [...new Set(nodes.map(n => n.module))]
  const modules = hashes.map(h => content.modules[h] ?? registry.pinOf(h))
  const constraints: ConstraintPin[] = [], cutConstraints: string[] = []
  for (const c of Object.values(content.constraints ?? {})) {
    const a = set.has(c.a.node), b = set.has(c.b.node)
    if (a && b) constraints.push(structuredClone(c))
    else if (a || b) cutConstraints.push(c.id)
  }
  const state = nodes.map(n => ({ node: n.id, captured: n.state !== null, stateful: Boolean(registry.get(n.module)?.manifest.lifecycle.supports.includes('snapshot')) }))
  const reasons: string[] = []
  const foreign = hashes.filter(h => registry.get(h)?.kind !== 'native')
  const carried = foreign.filter(h => carry?.(h))
  const left = foreign.filter(h => !carried.includes(h))
  for (const h of carried) reasons.push(`module ${content.modules[h]?.id ?? h} travels with the fragment; a person admits it (shared-tool validation) when putting the fragment into a work that lacks it`)
  for (const h of left) reasons.push(`module ${content.modules[h]?.id ?? h} is not a native primitive and its files could not be carried, so only a work that already holds it can take this fragment`)
  const req = inputs.filter(i => i.required)
  for (const i of req) reasons.push(`required input ${i.node}.${i.port} was fed from ${i.was.node}.${i.was.port}, outside the fragment`)
  const verdict: Verdict = left.length ? 'needs-binding' : req.length ? 'needs-inputs' : 'runnable'
  return {
    kind: 'renat.fragment/0', title, source: { workId: content.workId, title: content.title, revision: head.revision, hash: head.hash },
    nodes, edges, modules, constraints, cut: { inputs, outputs: [...outs.values()], constraints: cutConstraints }, state, carried, verdict, reasons,
  }
}

/**
 * The ops that put a fragment into a work: pins it lacks, the nodes under fresh ids placed so the
 * fragment's top-left corner lands at `at`, its edges, its constraints, and any cut input the caller binds
 * to a port of the target work (`bind`: "node.port" of the fragment → { node, port } in the target).
 */
export function insertOps(f: Fragment, target: WorkContent, registry: Registry, at: { x: number; y: number }, bind: Record<string, { node: string; port: string }> = {}): { ok: true; ops: Op[]; ids: Record<string, string> } | { ok: false; message: string } {
  const absent = f.modules.filter(m => !registry.get(m.hash))
  if (absent.length) return { ok: false, message: `this work's registry lacks ${absent.map(m => `${m.id}@${m.version}`).join(', ')} (fragment verdict: ${f.verdict})` }
  for (const k of Object.keys(bind)) {
    if (!f.cut.inputs.some(i => `${i.node}.${i.port}` === k)) return { ok: false, message: `${k} is not a cut input of this fragment` }
    if (!target.nodes[bind[k]!.node]) return { ok: false, message: `no node ${bind[k]!.node} in this work to bind ${k} to` }
  }
  const taken = new Set([...Object.keys(target.nodes), ...Object.keys(target.edges), ...Object.keys(target.constraints ?? {})])
  const fresh = (base: string) => { let id = base, i = 2; while (taken.has(id)) id = `${base}_${i++}`; taken.add(id); return id }
  const ids: Record<string, string> = {}
  for (const n of f.nodes) ids[n.id] = fresh(n.id)
  const x0 = Math.min(...f.nodes.map(n => n.at.x)), y0 = Math.min(...f.nodes.map(n => n.at.y))
  const ops: Op[] = []
  for (const m of f.modules) if (!target.modules[m.hash]) ops.push({ op: 'pinModule', pin: m })
  for (const n of f.nodes) {
    // addNode starts a node without its captured state: put it back after (and only then protect it again)
    const keepsState = n.state != null, guards = n.protected.includes(STATE_KEY)
    ops.push({ op: 'addNode', node: { ...structuredClone(n), id: ids[n.id]!, at: { x: at.x + n.at.x - x0, y: at.y + n.at.y - y0 }, ...(keepsState && guards ? { protected: n.protected.filter(p => p !== STATE_KEY) } : {}) } })
    if (keepsState) ops.push({ op: 'captureState', node: ids[n.id]!, state: structuredClone(n.state!) })
    if (keepsState && guards) ops.push({ op: 'setProtected', node: ids[n.id]!, params: [...n.protected] })
  }
  for (const e of f.edges) ops.push({ op: 'connect', edge: { ...structuredClone(e), id: fresh(e.id), from: { node: ids[e.from.node]!, port: e.from.port }, to: { node: ids[e.to.node]!, port: e.to.port } } })
  for (const [k, src] of Object.entries(bind)) {
    const i = f.cut.inputs.find(c => `${c.node}.${c.port}` === k)!
    ops.push({ op: 'connect', edge: { id: fresh(`in_${ids[i.node]}_${i.port}`), from: { ...src }, to: { node: ids[i.node]!, port: i.port } } })
  }
  for (const c of f.constraints) ops.push({ op: 'putConstraint', constraint: { ...structuredClone(c), id: fresh(c.id), a: { ...c.a, node: ids[c.a.node]! }, b: { ...c.b, node: ids[c.b.node]! } } })
  return { ok: true, ops, ids }
}

/** A folder of fragments shared by works: content-addressed JSON files, written whole then renamed. */
export class FragmentLibrary {
  readonly dir: string
  constructor(dir: string) { this.dir = dir }
  private get folder() { return join(this.dir, 'fragments') }
  save(f: Fragment): string {
    const text = canonical(f as any)
    const id = createHash('sha256').update(text).digest('hex').slice(0, 16)
    mkdirSync(this.folder, { recursive: true })
    const path = join(this.folder, `${id}.json`)
    if (!existsSync(path)) { const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, text); renameSync(tmp, path) }
    return id
  }
  get(id: string): Fragment | null {
    if (!/^[0-9a-f]{16}$/.test(id)) return null
    const path = join(this.folder, `${id}.json`)
    if (!existsSync(path)) return null
    // the file is named by its content: one edited or damaged since it was saved is not that fragment
    const text = readFileSync(path, 'utf8')
    try { const f = JSON.parse(text); return createHash('sha256').update(canonical(f)).digest('hex').slice(0, 16) === id ? f : null } catch { return null }
  }
  /** Where a carried module's sealed files are kept. */
  moduleDir(hash: string): string { return join(this.dir, 'modules', hash) }
  /** Keep a sealed module directory (verified before and after the copy). True when it is there. */
  saveModule(srcDir: string, hash: string): boolean {
    if (!/^[0-9a-f]{64}$/.test(hash)) return false
    const dst = this.moduleDir(hash)
    try {
      if (existsSync(dst)) return verifyStored(dst).module.hash === hash
      if (verifyStored(srcDir).module.hash !== hash) return false
      mkdirSync(join(this.dir, 'modules'), { recursive: true })
      const tmp = `${dst}.${process.pid}.tmp`
      cpSync(srcDir, tmp, { recursive: true })
      renameSync(tmp, dst)
      return verifyStored(dst).module.hash === hash
    } catch { return false }
  }
  /** A registered tool shared with other works. Same tool (ops, roles, name), same id. */
  saveTool(tool: Tool, source: { workId: string; title: string }): string {
    const entry = { tool: { ...tool, id: '', imported: undefined, status: 'registered' as const }, source }
    const text = canonical(JSON.parse(JSON.stringify(entry)))
    const id = createHash('sha256').update(text).digest('hex').slice(0, 16)
    const folder = join(this.dir, 'tools')
    mkdirSync(folder, { recursive: true })
    const path = join(folder, `${id}.json`)
    if (!existsSync(path)) { const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, text); renameSync(tmp, path) }
    return id
  }
  getTool(id: string): { tool: Tool; source: { workId: string; title: string } } | null {
    if (!/^[0-9a-f]{16}$/.test(id)) return null
    const path = join(this.dir, 'tools', `${id}.json`)
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
  }
  tools(): { id: string; name: string; roles: string[]; source: { workId: string; title: string } }[] {
    const folder = join(this.dir, 'tools')
    if (!existsSync(folder)) return []
    return readdirSync(folder).filter(n => /^[0-9a-f]{16}\.json$/.test(n)).map(n => {
      const e = JSON.parse(readFileSync(join(folder, n), 'utf8'))
      return { id: n.slice(0, 16), name: e.tool.name, roles: e.tool.roles.map((r: any) => `${r.var} ${r.module}`), source: e.source }
    }).sort((a, b) => a.name.localeCompare(b.name))
  }
  list(): { id: string; title: string; verdict: Verdict; nodes: number; source: Fragment['source']; cut_inputs: string[]; reasons: string[] }[] {
    if (!existsSync(this.folder)) return []
    return readdirSync(this.folder).filter(n => /^[0-9a-f]{16}\.json$/.test(n)).map(n => {
      const f: Fragment = JSON.parse(readFileSync(join(this.folder, n), 'utf8'))
      return { id: n.slice(0, 16), title: f.title, verdict: f.verdict, nodes: f.nodes.length, source: f.source, cut_inputs: f.cut.inputs.map(i => `${i.node}.${i.port}`), reasons: f.reasons }
    }).sort((a, b) => a.title.localeCompare(b.title))
  }
}
