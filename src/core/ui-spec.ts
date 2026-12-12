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
