/**
 * Module spec → editing surface (UISurfaceSpec). Pure and deterministic, so a module admitted at
 * runtime gets a usable node and inspector immediately, with no UI code written for it.
 * The surface is never authoritative: every control writes through typed commands.
 */
import type { Manifest, NodeDoc, ParamSpec, PortSpec } from './types.ts'

export interface ControlSpec {
  id: string
  label: string
  control: 'slider' | 'number' | 'stepper' | 'toggle' | 'select' | 'text'
  type: ParamSpec['type']
  value: unknown
  default: unknown
  min?: number
  max?: number
  step?: number
  scale?: 'linear' | 'log'
  unit?: string
  choices?: unknown[]
  editable: boolean
  protected: boolean
  update: 'live' | 'rebuild'
  modulatable: boolean
}

export interface NodeSurface {
  surface: 'renat.node/0.1'
  node: string
  title: string
  module: { id: string; version: string; hash: string; runtime: string; trust: string }
  controls: ControlSpec[]
  inputs: PortView[]
  outputs: PortView[]
  state: { stateful: boolean; captured: { at_s: number } | null; lifecycle: string[] }
  provenance: { author: string; license: string; provenance: string; capabilities: string[] }
  /** panels the module ships for its purpose (surface.json), validated against its own parameters */
  panels?: Panel[]
}

export interface PortView { id: string; type: string; unit: string; domain: string; optional: boolean; /** a name the port goes by in this node (a Faust program's control on k1..k4) */ label?: string }

/** "base_hz" with unit Hz → "Base" (the unit is shown separately, never twice). */
const label = (id: string, unit?: string) => {
  const parts = id.split('_')
  if (parts.length > 1 && unit && parts.at(-1)!.toLowerCase() === unit.toLowerCase()) parts.pop()
  return parts.join(' ').replace(/^./, c => c.toUpperCase())
}

function control(p: ParamSpec, n: NodeDoc): ControlSpec {
  const isProt = n.protected.includes(p.id)
  const base = {
    id: p.id, label: label(p.id, p.unit), type: p.type, value: n.params[p.id] ?? p.default, default: p.default,
    editable: !isProt, protected: isProt, update: p.update, modulatable: Boolean(p.modulatable),
    ...(p.unit && p.unit !== '1' ? { unit: p.unit } : {}),
  }
  if (p.type === 'boolean') return { ...base, control: 'toggle' }
  if (p.type === 'enum') return { ...base, control: 'select', choices: p.choices ?? [] }
  if (p.type === 'string') return { ...base, control: 'text' }
  const [lo, hi] = p.range ?? [null, null]
  if (lo === null || hi === null) {
    return { ...base, control: p.type === 'integer' ? 'stepper' : 'number', step: p.type === 'integer' ? 1 : 0.01, ...(lo !== null ? { min: lo } : {}), ...(hi !== null ? { max: hi } : {}) }
  }
  if (p.type === 'integer') return { ...base, control: hi - lo <= 1000 ? 'slider' : 'stepper', min: lo, max: hi, step: 1 }
  const log = lo > 0 && hi / lo >= 1000
  // a huge linear range is unusable as a slider; offer a numeric field instead
  if (!log && lo <= 0 && hi - lo > 1e5) return { ...base, control: 'number', min: lo, max: hi, step: 0.01 }
  return { ...base, control: 'slider', min: lo, max: hi, step: log ? 0 : (hi - lo) / 1000, scale: log ? 'log' : 'linear' }
}

const port = (p: PortSpec): PortView => ({ id: p.id, type: p.type, unit: p.unit, domain: p.time_domain, optional: Boolean(p.optional) })

export function nodeSurface(man: Manifest, n: NodeDoc): NodeSurface {
  return {
    surface: 'renat.node/0.1',
    node: n.id,
    title: n.label || man.module.title || man.module.id,
    module: { id: man.module.id, version: man.module.version, hash: man.module.hash, runtime: man.source.runtime, trust: man.rights.trust },
    controls: man.parameters.map(p => control(p, n)),
    inputs: man.ports.filter(p => p.direction === 'in').map(port),
    outputs: man.ports.filter(p => p.direction === 'out').map(port),
    state: {
      stateful: man.lifecycle.supports.includes('snapshot') && man.lifecycle.supports.includes('restore'),
      captured: n.state ? { at_s: n.state.at_s } : null,
      lifecycle: man.lifecycle.supports,
    },
    provenance: { author: man.rights.author, license: man.rights.license, provenance: man.rights.provenance, capabilities: man.capabilities },
  }
}

/**
 * Panels (Generative UI, V2-IMPL-92): controls *invented for a module's purpose*, composed from Table's own catalog
 * and shipped in the module as `surface.json` (sealed with it, so they travel, save and reopen with the module and
 * work without the AI that wrote them). Declarative only: no code runs; every handle binds to a declared parameter
 * and writes through the same typed commands as a slider. The catalog (renat.panels/0.1):
 *   plane  a top view: a rectangle sized by two parameters, points dragged inside it (each point two parameters, 0..1)
 *   xy     one pad, two parameters
 *   macro  one handle moving many parameters together between their own from/to values (a meaning, not a knob)
 */
export type PanelBind = { param: string }
export type Panel =
  | { kind: 'plane'; title: string; width: PanelBind; depth: PanelBind; points: { label: string; x: PanelBind; y: PanelBind }[] }
  | { kind: 'xy'; title: string; x: PanelBind; y: PanelBind }
  | { kind: 'macro'; title: string; bind: { param: string; from: number; to: number }[] }
  /** a control outside the catalog: the module's own page (sealed with it), run in a sandboxed frame with no network
   *  and no access to Table; it can only ask to set the parameters it declares, within their ranges */
  | { kind: 'widget'; title: string; file: string; binds: string[]; reads?: string[]; sdk?: 'mcp-apps'; html?: string }

export function validatePanels(spec: unknown, man: Manifest): { panels: Panel[]; errors: string[] } {
  const errors: string[] = [], panels: Panel[] = []
  const nums = new Map(man.parameters.filter(p => p.type === 'number' || p.type === 'integer').map(p => [p.id, p]))
  const s = spec as { catalog?: string; panels?: unknown[] }
  if (!s || s.catalog !== 'renat.panels/0.1' || !Array.isArray(s.panels)) return { panels, errors: ['surface.json: catalog renat.panels/0.1 with a panels list expected'] }
  const bound = (b: unknown, where: string): b is PanelBind => {
    const id = (b as PanelBind | undefined)?.param
    if (typeof id !== 'string' || !nums.has(id)) { errors.push(`${where}: binds ${JSON.stringify(id)}, not a numeric parameter of this module`); return false }
    return true
  }
  s.panels.slice(0, 16).forEach((p: any, i) => {
    const at = `panel ${i} (${p?.kind})`, title = typeof p?.title === 'string' ? p.title.slice(0, 80) : ''
    if (p?.kind === 'plane') {
      const pts = Array.isArray(p.points) ? p.points.slice(0, 8) : []
      if (bound(p.width, `${at} width`) && bound(p.depth, `${at} depth`) && pts.every((q: any, k: number) => bound(q?.x, `${at} point ${k} x`) && bound(q?.y, `${at} point ${k} y`)))
        panels.push({ kind: 'plane', title, width: { param: p.width.param }, depth: { param: p.depth.param }, points: pts.map((q: any) => ({ label: String(q.label ?? '').slice(0, 24), x: { param: q.x.param }, y: { param: q.y.param } })) })
    } else if (p?.kind === 'xy') {
      if (bound(p.x, `${at} x`) && bound(p.y, `${at} y`)) panels.push({ kind: 'xy', title, x: { param: p.x.param }, y: { param: p.y.param } })
    } else if (p?.kind === 'macro') {
      const b = Array.isArray(p.bind) ? p.bind.slice(0, 16) : []
      if (b.length && b.every((q: any, k: number) => bound(q, `${at} bind ${k}`) && Number.isFinite((q as any).from) && Number.isFinite((q as any).to)))
        panels.push({ kind: 'macro', title, bind: b.map((q: any) => ({ param: q.param, from: Number(q.from), to: Number(q.to) })) })
      else if (b.length) errors.push(`${at}: every bind needs param, from and to`)
    } else if (p?.kind === 'widget') {
      const declared = new Set(man.source.files.map(f => f.path))
      const binds = Array.isArray(p.binds) ? p.binds.slice(0, 16) : []
      if (typeof p.file !== 'string' || !/^[\w.-]+\.html$/.test(p.file) || !declared.has(p.file)) errors.push(`${at}: file must be an .html file sealed in source.files`)
      else if (!binds.length || !binds.every((b: unknown) => bound({ param: b }, `${at} bind`))) errors.push(`${at}: binds must name numeric parameters`)
      else {
        // what the page may see of its node: its own signal outputs (read-only; never other nodes)
        const outs = new Set(man.ports.filter(q => q.direction === 'out' && q.type === 'signal').map(q => q.id))
        const reads = Array.isArray(p.reads) ? p.reads.slice(0, 8) : []
        if (!reads.every((r: unknown) => typeof r === 'string' && outs.has(r))) errors.push(`${at}: reads must name this module's signal outputs`)
        else if (p.sdk !== undefined && p.sdk !== 'mcp-apps') errors.push(`${at}: sdk may only be "mcp-apps"`)
        else panels.push({ kind: 'widget', title, file: p.file, binds: binds.map(String), ...(reads.length ? { reads: reads.map(String) } : {}), ...(p.sdk ? { sdk: 'mcp-apps' as const } : {}) })
      }
    } else errors.push(`${at}: not in the catalog (plane, xy, macro, widget)`)
  })
  return { panels, errors }
}
