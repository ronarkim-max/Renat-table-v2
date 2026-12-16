/**
 * Work document semantics: pure, deterministic op application and validation.
 * Every editor (direct manipulation, inspector, structure view, AI proposal, CLI) produces the same
 * typed ops; this is the only place that changes work content.
 */
import { createHash } from 'node:crypto'
import { checkParam, domainRate, effectiveManifest, nodeParams, paramSpec, POLYMORPHIC, portCompatibility, portSpec, resolveParams } from './contract.ts'
import { canonical } from './jcs.ts'
import type { Registry } from './registry.ts'
import type { ConstraintPin, Issue, NodeDoc, Op, Origin, SurfaceControl, WorkContent } from './types.ts'

export const WORK_SCHEMA = 'renat.work/0.1' as const
/**
 * In a node's `protected` list: its captured state (Capture) is protected. Nothing drops it by the way — a seed,
 * a module version, a domain, a clock, a rebuild-class value, an agent's capture or clear — until a human lifts the
 * protection; a human may still capture over it or clear it on purpose. Only for modules that restore state.
 */
export const STATE_KEY = '@state'
const protectsState = (n: { protected: string[]; state: unknown }) => !!n.state && n.protected.includes(STATE_KEY)
const keepState = (n: { id: string; protected: string[]; state: unknown }, what: string, at: string) => {
  if (protectsState(n)) throw new OpError('protected', `the captured state of ${n.id} is protected: ${what} would drop it; lift its protection first`, at)
}
const ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/

export function contentHash(c: WorkContent): string {
  return createHash('sha256').update(canonical(c)).digest('hex')
}

export function emptyWork(workId: string, title = 'Untitled'): WorkContent {
  if (!ID.test(workId)) throw new Error('invalid work id')
  return { schema: WORK_SCHEMA, workId, title, clock: { rate_hz: 100, duration_s: 8 }, modules: {}, nodes: {}, edges: {}, surfaces: {} }
}

export class OpError extends Error {
  code: string
  at: string | undefined
  constructor(code: string, message: string, at?: string) {
    super(message)
    this.code = code
    this.at = at
  }
}

const isHuman = (o: Origin) => o === 'human'
/** mesh_view parameters that may change over the timeline (time ranges) */
export const VIEW_CONTROLS = ['turn', 'scale', 'swell', 'hue', 's1', 's2', 's3', 's4', 'roughness', 'metalness', 'clearcoat', 'exposure', 'grain', 'sun_elevation', 'sun_azimuth', 'clouds', 'haze', 'aperture', 'focus', 'gi', 'orbit', 'tilt', 'reflect', 'bloom', 'vignette', 'film_grain', 'fog', 'godrays', 'transmission', 'ior', 'thickness', 'sheen', 'iridescence', 'aim', 'zoom'] // (0.1.27–0.1.33: finish, air, matter, the shot) the studio material (0.1.14), grain (0.1.15), sun (0.1.16), air (0.1.17), lens (0.1.19), bounced light (0.1.22) and the work's camera (0.1.23) too

/** Apply ops to a copy. Throws OpError on the first invalid op; the input is never mutated. */
export function applyOps(content: WorkContent, ops: Op[], reg: Registry, origin: Origin): { next: WorkContent; changed: Set<string> } {
  const c: WorkContent = structuredClone(content)
  const changed = new Set<string>()
  const node = (id: string, at: string) => {
    const n = c.nodes[id]
    if (!n) throw new OpError('unknown-node', `no node ${id}`, at)
    return n
  }
  const man = (n: NodeDoc) => {
    const e = reg.get(n.module)
    if (!e) throw new OpError('unknown-module', `module ${n.module} not in registry`, n.id)
    return effectiveManifest(e.manifest, n)
  }
  ops.forEach((op, i) => {
    const at = `ops[${i}]`
    // Structural Pin: only a human touches a pinned node or its connections
    if (!isHuman(origin)) {
      const o = op as any
      const touched: string[] = op.op === 'connect' ? [o.edge.from.node, o.edge.to.node]
        : op.op === 'disconnect' ? (c.edges[o.id] ? [c.edges[o.id]!.from.node, c.edges[o.id]!.to.node] : [])
        // removing a node also drops its connections: a pinned neighbour would be rewired
        : op.op === 'removeNode' ? [o.id, ...Object.values(c.edges).filter(e => e.from.node === o.id || e.to.node === o.id).flatMap(e => [e.from.node, e.to.node])]
        // another clock drops every captured state: it touches each node that holds one (checked before any
        // `node` field: an extra one on a clock op must not stand in for the nodes it really touches)
        : op.op === 'setClock' ? Object.values(c.nodes).filter(n => n.state).map(n => n.id)
        : typeof o.node === 'string' ? [o.node] : []
      const hit = touched.find(id => c.nodes[id]?.pinned)
      if (hit) throw new OpError('pinned', `node ${hit} is pinned; only a human can change it or its connections`, at)
    }
    switch (op.op) {
      case 'pinModule': {
        const pin = reg.pinOf(op.pin.hash)
        if (pin.id !== op.pin.id || pin.version !== op.pin.version) throw new OpError('pin-mismatch', 'pin does not match registry entry', at)
        c.modules[pin.hash] = pin
        changed.add(`module:${pin.hash}`)
        break
      }
      case 'unpinModule': {
        if (Object.values(c.nodes).some(n => n.module === op.hash)) throw new OpError('module-in-use', 'module still used by a node', at)
        delete c.modules[op.hash]
        changed.add(`module:${op.hash}`)
        break
      }
      case 'addNode': {
        const n = op.node
        if (!n || typeof n !== 'object') throw new OpError('invalid-op', 'addNode needs a node', at)
        if (typeof n.id !== 'string' || !ID.test(n.id)) throw new OpError('invalid-id', `invalid node id ${n.id}`, at)
        if (typeof n.label !== 'string' || n.label.length > 120) throw new OpError('invalid-label', 'label must be a string ≤120 chars', at)
        if (!n.at || !Number.isFinite(n.at.x) || !Number.isFinite(n.at.y)) throw new OpError('invalid-position', 'bad position', at)
        if (!Array.isArray(n.protected) || n.protected.some(p => typeof p !== 'string')) throw new OpError('invalid-op', 'protected must be a list of parameter ids', at)
        if (!n.params || typeof n.params !== 'object' || Array.isArray(n.params)) throw new OpError('invalid-op', 'params must be an object', at)
        if (n.protected.length && !isHuman(origin)) throw new OpError('forbidden', 'only a human can protect parameters', at)
        if (n.pinned !== undefined && n.pinned !== true) throw new OpError('invalid-op', 'pinned is true or absent', at)
        if (n.pinned && !isHuman(origin)) throw new OpError('forbidden', 'only a human can pin a node', at)
        if (n.regions !== undefined && !isHuman(origin)) throw new OpError('forbidden', 'time-range overrides are set by a human', at)
        if (n.overrides !== undefined && (!isHuman(origin) || typeof n.overrides !== 'object' || Array.isArray(n.overrides))) throw new OpError(isHuman(origin) ? 'invalid-op' : 'forbidden', 'overrides are set by a human, as an object', at)
        if (n.domain !== undefined && (!['control', 'audio'].includes(n.domain) || !reg.get(n.module)?.manifest.capabilities.includes(POLYMORPHIC))) {
          throw new OpError('invalid-domain', 'only domain-polymorphic signal modules take a domain (control|audio)', at)
        }
        if (c.nodes[n.id]) throw new OpError('duplicate-node', `node ${n.id} exists`, at)
        if (!c.modules[n.module]) throw new OpError('module-not-pinned', `module ${n.module} not pinned in this work`, at)
        const m = reg.get(n.module)?.manifest
        if (!m) throw new OpError('unknown-module', `module ${n.module} not in registry`, at)
        let params
        try { params = resolveParams(m, n.params) } catch (e) { throw new OpError('param-invalid', (e as Error).message, at) }
        if (!Number.isSafeInteger(n.seed)) throw new OpError('invalid-seed', 'seed must be an integer', at)
        for (const p of n.protected) if (p === STATE_KEY ? !m.lifecycle.supports.includes('restore') : !paramSpec(m, p)) throw new OpError('unknown-param', `cannot protect unknown ${p}`, at)
        c.nodes[n.id] = { ...structuredClone(n), params, state: null }
        if (n.domain === undefined) delete c.nodes[n.id]!.domain
        changed.add(`node:${n.id}`)
        break
      }
      case 'removeNode': {
        const rn = node(op.id, at)
        if (rn.protected.length && !isHuman(origin)) throw new OpError('protected', `node ${op.id} has protected parameters; only a human can remove it`, at)
        // overrides and time ranges are a person's (only a human sets them): removing the node would drop them
        if (!isHuman(origin) && (Object.keys(rn.overrides ?? {}).length || Object.keys(rn.regions ?? {}).length)) throw new OpError('protected', `node ${op.id} carries a person's overrides or time ranges; only a human can remove it`, at)
        // a person's surface controls it: removing the node would change their surface
        if (!isHuman(origin)) for (const sf of Object.values(c.surfaces)) if (isHuman(sf.origin) && sf.controls.some(ctl => controlNodes(ctl).includes(op.id))) throw new OpError('protected', `node ${op.id} is on a person's surface ${sf.id}; only a human can remove it`, at)
        delete c.nodes[op.id]
        for (const [eid, e] of Object.entries(c.edges)) {
          if (e.from.node === op.id || e.to.node === op.id) { delete c.edges[eid]; changed.add(`edge:${eid}`) }
        }
        for (const s of Object.values(c.surfaces)) {
          s.controls = s.controls.filter(ctl => !controlNodes(ctl).includes(op.id))
        }
        changed.add(`node:${op.id}`)
        break
      }
      case 'setParam': {
        const n = node(op.node, at)
        const m = man(n)
        const p = paramSpec(m, op.param)
        if (!p) throw new OpError('unknown-param', `unknown parameter ${op.param}`, at)
        if (n.protected.includes(op.param)) throw new OpError('protected', `parameter ${op.param} is protected`, at)
        const err = checkParam(p, op.value)
        if (err) throw new OpError('param-invalid', err, at)
        n.params[op.param] = op.value
        // a rebuild-class parameter starts a new run: a captured state of the old setup is invalid
        if (p.update === 'rebuild' && n.state) { keepState(n, `changing ${op.param}`, at); n.state = null; changed.add(`node:${n.id}`) }
        // one parameter: a finer key, so a later change of another parameter does not block a selective revert
        else changed.add(`node:${n.id}#${op.param}`)
        break
      }
      case 'setProtected': {
        if (!isHuman(origin)) throw new OpError('forbidden', 'only a human can change protection', at)
        if (!Array.isArray(op.params) || op.params.some(p => typeof p !== 'string')) throw new OpError('invalid-op', 'params must be a list', at)
        const n = node(op.node, at)
        const m = man(n)
        for (const p of op.params) if (p === STATE_KEY ? !m.lifecycle.supports.includes('restore') : !paramSpec(m, p)) throw new OpError('unknown-param', `unknown parameter ${p}`, at)
        n.protected = [...new Set(op.params)].sort()
        changed.add(`node:${n.id}`)
        break
      }
      case 'setNodeMeta': {
        const n = node(op.node, at)
        if (op.label !== undefined) {
          if (typeof op.label !== 'string' || op.label.length > 120) throw new OpError('invalid-label', 'label too long', at)
          n.label = op.label
        }
        if (op.at) {
          if (!Number.isFinite(op.at.x) || !Number.isFinite(op.at.y)) throw new OpError('invalid-position', 'bad position', at)
          n.at = { x: Math.round(op.at.x), y: Math.round(op.at.y) }
        }
        changed.add(`layout:${n.id}`)
        break
      }
      case 'setPinned': {
        const n = node(op.node, at)
        if (!isHuman(origin)) throw new OpError('forbidden', 'only a human can pin or unpin a node', at)
        if (typeof op.pinned !== 'boolean') throw new OpError('invalid-op', 'pinned must be true or false', at)
        if (op.pinned) n.pinned = true
        else delete n.pinned
        changed.add(`node:${n.id}`)
        break
      }
      case 'setOverride': case 'clearOverride': {
        const n = node(op.node, at)
        if (!isHuman(origin)) throw new OpError('forbidden', 'only a human sets or clears an override', at)
        const p = paramSpec(man(n), op.param)
        if (!p) throw new OpError('unknown-param', `unknown parameter ${op.param}`, at)
        if (op.op === 'setOverride') {
          if (p.type !== 'number' && p.type !== 'integer') throw new OpError('invalid-op', 'only number parameters take an override', at)
          if (op.mode === 'map') {
            const pts = op.points
            if (op.fn !== 'map-linear/1') throw new OpError('invalid-op', `unknown mapping function ${op.fn}`, at)
            if (!Array.isArray(pts) || pts.length < 2 || pts.length > 64 || pts.some(q => !Array.isArray(q) || q.length !== 2 || !q.every(Number.isFinite))) throw new OpError('invalid-op', 'points: 2..64 pairs of finite numbers', at)
            if (pts.some((q, i) => i > 0 && q[0] < pts[i - 1]![0])) throw new OpError('invalid-op', 'points must go in increasing input order', at)
            n.overrides = { ...(n.overrides ?? {}), [op.param]: { mode: 'map', fn: op.fn, points: pts.map(q => [q[0], q[1]] as [number, number]) } }
          } else {
            if (op.mode !== 'add' && op.mode !== 'mul') throw new OpError('invalid-op', 'mode is add, mul or map', at)
            if (!Number.isFinite(op.amount)) throw new OpError('invalid-op', 'amount must be a finite number', at)
            n.overrides = { ...(n.overrides ?? {}), [op.param]: { mode: op.mode, amount: op.amount } }
          }
        } else if (n.overrides?.[op.param]) {
          const { [op.param]: _gone, ...rest } = n.overrides
          void _gone
          if (Object.keys(rest).length) n.overrides = rest
          else delete n.overrides
        }
        // its own key: a base-value change of the same parameter is another thing (selective revert)
        changed.add(`node:${n.id}#${op.param}~override`)
        break
      }
      case 'setRegions': {
        const n = node(op.node, at)
        if (!isHuman(origin)) throw new OpError('forbidden', 'only a human sets time-range overrides', at)
        const e = reg.get(n.module), m = man(n), p = paramSpec(m, op.param)
        if (!p) throw new OpError('unknown-param', `unknown parameter ${op.param}`, at)
        if (p.type !== 'number' && p.type !== 'integer') throw new OpError('invalid-op', 'only number parameters take a time-range override', at)
        if (p.update !== 'live') throw new OpError('invalid-op', `${op.param} needs a restart to change; it cannot change within the timeline`, at)
        const kernel = e?.kind === 'native' ? (e.manifest.source.entrypoint ?? '').replace(/^native:/, '') : ''
        // a mesh view's controls (turn, scale, swell, hue, s1..s4) are automated like a signal's
        // (mesh_view ≥ 0.1.4: its kernel takes values over time)
        const ver = m.module.version.split('.').map(Number), atLeast014 = ver[0]! > 0 || ver[1]! > 1 || (ver[1] === 1 && ver[2]! >= 4)
        const viewControl = m.module.id === 'renat.prim.mesh_view' && atLeast014 && VIEW_CONTROLS.includes(op.param)
        if (!viewControl && (!kernel || !m.ports.every(x => x.type === 'signal' && x.time_domain !== 'static') || ['ToAudio', 'ToControl'].includes(kernel))) {
          throw new OpError('invalid-op', 'time-range overrides run on native signal kernels and mesh view controls (not converters or worker modules) for now', at)
        }
        if (!Array.isArray(op.regions) || op.regions.length > 32) throw new OpError('invalid-op', 'regions: a list of at most 32', at)
        for (const r of op.regions) {
          if (!(Number.isFinite(r.from_s) && Number.isFinite(r.to_s) && r.from_s >= 0 && r.to_s > r.from_s)) throw new OpError('invalid-op', 'a region needs 0 ≤ from_s < to_s', at)
          if (!['set', 'add', 'mul', 'ramp'].includes(r.mode) || !Number.isFinite(r.amount)) throw new OpError('invalid-op', 'mode set|add|mul|ramp and a finite amount', at)
          if (r.mode === 'ramp' && !Number.isFinite(r.to)) throw new OpError('invalid-op', 'a ramp needs a finite end value `to`', at)
          if (r.curve !== undefined && (r.mode !== 'ramp' || !['linear', 'exp', 'smooth'].includes(r.curve))) throw new OpError('invalid-op', 'curve: linear | exp | smooth, on a ramp', at)
          if (r.curve === 'exp' && !(r.amount * (r.to as number) > 0)) throw new OpError('invalid-op', 'an exp ramp needs both ends the same sign and not zero', at)
        }
        if (op.regions.length) n.regions = { ...(n.regions ?? {}), [op.param]: op.regions.map(r => ({ from_s: r.from_s, to_s: r.to_s, mode: r.mode, amount: r.amount, ...(r.mode === 'ramp' ? { to: r.to } : {}), ...(r.mode === 'ramp' && r.curve && r.curve !== 'linear' ? { curve: r.curve } : {}) })) }
        else if (n.regions?.[op.param]) { const { [op.param]: _g, ...rest } = n.regions; void _g; if (Object.keys(rest).length) n.regions = rest; else delete n.regions }
        changed.add(`node:${n.id}#${op.param}~regions`)
        break
      }
      case 'putConstraint': case 'removeConstraint': {
        if (!isHuman(origin)) throw new OpError('forbidden', 'only a human pins or unpins a relation', at)
        if (op.op === 'removeConstraint') {
          if (!c.constraints?.[op.id]) throw new OpError('unknown-constraint', `no constraint ${op.id}`, at)
          delete c.constraints[op.id]
          if (!Object.keys(c.constraints).length) delete c.constraints
          changed.add(`constraint:${op.id}`)
          break
        }
        const k = op.constraint
        if (!k || typeof k.id !== 'string' || !ID.test(k.id)) throw new OpError('invalid-id', 'invalid constraint id', at)
        if (!['ratio', 'offset', 'order'].includes(k.rel)) throw new OpError('invalid-op', 'rel is ratio, offset or order', at)
        if (k.rel !== 'order' && !Number.isFinite(k.value)) throw new OpError('invalid-op', `${k.rel} needs a finite value`, at)
        if (k.tolerance !== undefined && !(k.tolerance >= 0)) throw new OpError('invalid-op', 'tolerance must be ≥ 0', at)
        for (const side of [k.a, k.b]) {
          const n = node(side?.node, at), p = paramSpec(man(n), side.param)
          if (!p || (p.type !== 'number' && p.type !== 'integer')) throw new OpError('unknown-param', `${side.node}.${side.param} is not a number parameter`, at)
        }
        c.constraints = { ...(c.constraints ?? {}), [k.id]: structuredClone({ id: k.id, a: k.a, b: k.b, rel: k.rel, ...(k.value !== undefined ? { value: k.value } : {}), ...(k.tolerance !== undefined ? { tolerance: k.tolerance } : {}) }) }
        changed.add(`constraint:${k.id}`)
        break
      }
      case 'setSeed': {
        const n = node(op.node, at)
        if (!Number.isSafeInteger(op.seed)) throw new OpError('invalid-seed', 'seed must be an integer', at)
        keepState(n, 'a new seed', at)
        n.seed = op.seed
        n.state = null
        changed.add(`node:${n.id}`)
        break
      }
      case 'connect': {
        const e = op.edge
        if (!ID.test(e.id)) throw new OpError('invalid-id', `invalid edge id ${e.id}`, at)
        if (c.edges[e.id]) throw new OpError('duplicate-edge', `edge ${e.id} exists`, at)
        const a = node(e.from.node, at), b = node(e.to.node, at)
        const pa = portSpec(man(a), e.from.port, 'out'), pb = portSpec(man(b), e.to.port, 'in')
        if (!pa || !pb) throw new OpError('unknown-port', `unknown port ${!pa ? e.from.port : e.to.port}`, at)
        const { errors } = portCompatibility(pa, pb)
        if (errors.length) throw new OpError(errors[0]!.code, errors[0]!.message, at)
        if (e.delay !== undefined) {
          const maxD = Math.round(domainRate(c.clock, pa.time_domain) * 60)
          if (!Number.isSafeInteger(e.delay) || e.delay < 1 || e.delay > maxD) throw new OpError('invalid-delay', `delay must be an integer 1..${maxD} samples`, at)
          if (pa.type !== 'signal' || pa.time_domain === 'static') throw new OpError('invalid-delay', 'only timed signal edges can be delayed', at)
        }
        if (Object.values(c.edges).some(x => x.to.node === e.to.node && x.to.port === e.to.port)) {
          throw new OpError('input-occupied', `input ${e.to.node}.${e.to.port} already connected (explicit merge node required)`, at)
        }
        c.edges[e.id] = structuredClone(e)
        if (hasCycle(c)) throw new OpError('cycle', 'connection would create a zero-delay cycle', at)
        changed.add(`edge:${e.id}`)
        changed.add(`input:${e.to.node}.${e.to.port}`)
        break
      }
      case 'disconnect': {
        const e = c.edges[op.id]
        if (!e) throw new OpError('unknown-edge', `no edge ${op.id}`, at)
        delete c.edges[op.id]
        changed.add(`edge:${op.id}`)
        changed.add(`input:${e.to.node}.${e.to.port}`)
        break
      }
      case 'captureState': {
        const n = node(op.node, at)
        const m = man(n)
        if (!m.lifecycle.supports.includes('restore')) throw new OpError('stateless', `${m.module.id} cannot restore state`, at)
        if (op.state.module !== n.module) throw new OpError('state-module', 'state belongs to another module version', at)
        if (!Number.isFinite(op.state.at_s) || op.state.at_s < 0) throw new OpError('invalid-state', 'bad capture time', at)
        if (canonical(op.state.value).length > 1_000_000) throw new OpError('state-too-large', 'captured state over 1 MB', at)
        if (!isHuman(origin) && n.protected.includes(STATE_KEY)) throw new OpError('protected', `the captured state of ${n.id} is protected: only a human captures it`, at)
        n.state = structuredClone(op.state)
        changed.add(`node:${n.id}`)
        break
      }
      case 'clearState': {
        const n = node(op.node, at)
        if (!isHuman(origin)) keepState(n, 'clearing it', at)
        n.state = null
        changed.add(`node:${op.node}`)
        break
      }
      case 'replaceModule': {
        const n = node(op.node, at)
        if (!c.modules[op.to]) throw new OpError('module-not-pinned', 'target module not pinned', at)
        const m = reg.get(op.to)?.manifest
        if (!m) throw new OpError('unknown-module', 'target module not in registry', at)
        let np
        try { np = resolveParams(m, op.params) } catch (e) { throw new OpError('param-invalid', (e as Error).message, at) }
        // a person's overrides and time ranges would point at another module's values: only a human decides
        if (!isHuman(origin) && (Object.keys(n.overrides ?? {}).length || Object.keys(n.regions ?? {}).length)) throw new OpError('protected', `node ${n.id} carries a person's overrides or time ranges; only a human can replace its module`, at)
        for (const p of n.protected) {
          if (!isHuman(origin) && (p === STATE_KEY ? !m.lifecycle.supports.includes('restore') : !paramSpec(m, p) || np[p] !== n.params[p])) throw new OpError('protected', `replacing the module would change protected ${p}`, at)
        }
        if (!isHuman(origin)) for (const sf of Object.values(c.surfaces)) if (isHuman(sf.origin) && sf.controls.some(ctl => controlNodes(ctl).includes(n.id))) throw new OpError('protected', `node ${n.id} is on a person's surface ${sf.id}; only a human can replace its module`, at)
        keepState(n, 'another module', at)
        n.params = np
        n.module = op.to
        n.state = null // state_migration across versions is opt-in per module; default is a clean start
        n.protected = n.protected.filter(p => p === STATE_KEY ? m.lifecycle.supports.includes('restore') : paramSpec(m, p))
        for (const [eid, e] of Object.entries(c.edges)) {
          const ok = e.from.node === n.id ? portSpec(m, e.from.port, 'out') : e.to.node === n.id ? portSpec(m, e.to.port, 'in') : true
          if (!ok) throw new OpError('port-removed', `edge ${eid} uses a port the new version removed; disconnect it first`, at)
        }
        changed.add(`node:${n.id}`)
        break
      }
      case 'setDomain': {
        const n = node(op.node, at)
        if (!['control', 'audio'].includes(op.domain) || !reg.get(n.module)?.manifest.capabilities.includes(POLYMORPHIC)) throw new OpError('invalid-domain', 'node is not domain-polymorphic', at)
        keepState(n, 'another domain', at)
        n.domain = op.domain
        n.state = null
        changed.add(`node:${n.id}`)
        break
      }
      case 'setClock': {
        if (!(op.rate_hz > 0 && op.rate_hz <= 48000) || !(op.duration_s > 0 && op.duration_s <= 3600)) throw new OpError('invalid-clock', 'clock out of range', at)
        if (op.rate_hz * op.duration_s > 2_000_000) throw new OpError('invalid-clock', 'render longer than 2M control samples', at)
        const ah = op.audio_hz ?? c.clock.audio_hz, fh = op.frame_hz ?? c.clock.frame_hz
        if (ah !== undefined && (!Number.isInteger(ah) || ah < 8000 || ah > 192000)) throw new OpError('invalid-clock', 'audio_hz must be an integer 8000..192000', at)
        if (fh !== undefined && !(fh > 0 && fh <= 1000)) throw new OpError('invalid-clock', 'frame_hz out of range', at)
        if ((ah ?? 48000) * op.duration_s > 60_000_000) throw new OpError('invalid-clock', 'audio render longer than 60M samples', at)
        for (const n of Object.values(c.nodes)) keepState(n, 'another clock', at)
        c.clock = { rate_hz: op.rate_hz, duration_s: op.duration_s, ...(ah !== undefined ? { audio_hz: ah } : {}), ...(fh !== undefined ? { frame_hz: fh } : {}) }
        for (const n of Object.values(c.nodes)) n.state = null
        changed.add('clock')
        break
      }
      case 'setTitle': {
        if (typeof op.title !== 'string' || op.title.length > 200) throw new OpError('invalid-title', 'bad title', at)
        c.title = op.title
        changed.add('title')
        break
      }
      case 'putSurface': {
        const s = op.surface
        if (!ID.test(s.id)) throw new OpError('invalid-id', 'invalid surface id', at)
        for (const ctl of s.controls) checkControl(c, ctl, reg, at)
        // a person's surface is theirs; an agent's surface carries the agent's origin, whatever it claims
        if (!isHuman(origin) && c.surfaces[s.id] && isHuman(c.surfaces[s.id]!.origin)) throw new OpError('protected', `surface ${s.id} is a person's; only a human can change it`, at)
        c.surfaces[s.id] = structuredClone({ ...s, origin: isHuman(origin) ? s.origin || origin : origin })
        changed.add(`surface:${s.id}`)
        break
      }
      case 'removeSurface': {
        if (!c.surfaces[op.id]) throw new OpError('unknown-surface', `no surface ${op.id}`, at)
        if (!isHuman(origin) && isHuman(c.surfaces[op.id]!.origin)) throw new OpError('protected', `surface ${op.id} is a person's; only a human can remove it`, at)
        delete c.surfaces[op.id]
        changed.add(`surface:${op.id}`)
        break
      }
      default:
        throw new OpError('unknown-op', `unknown op ${(op as { op: string }).op}`, at)
    }
  })
  // Constraint Pin: a command by anyone but a human may not break a relation that held before it
  if (!isHuman(origin) && content.constraints) {
    for (const k of Object.values(content.constraints)) {
      if (constraintHolds(content, k, reg) && !constraintHolds(c, k, reg)) {
        throw new OpError('constraint', `breaks the pinned relation ${k.id} (${k.a.node}.${k.a.param} ${k.rel}${k.value !== undefined ? ' ' + k.value : ''} ${k.b.node}.${k.b.param}); only a human can change it`, k.id)
      }
    }
  }
  return { next: c, changed }
}

/** every parameter or port a control binds (macro and plane bind many) */
function controlBinds(ctl: SurfaceControl): ({ node: string; param: string } | { node: string; port: string })[] {
  if (ctl.kind === 'xy') return [ctl.x, ctl.y]
  if (ctl.kind === 'macro') return Array.isArray(ctl.bind) ? ctl.bind : []
  if (ctl.kind === 'plane') return [ctl.width, ctl.depth, ...(Array.isArray(ctl.points) ? ctl.points.flatMap(q => [q.x, q.y]) : [])]
  return [ctl.bind]
}
function controlNodes(ctl: SurfaceControl): string[] {
  return controlBinds(ctl).map(b => b?.node)
}

/** Surface controls come from a fixed catalog and must bind to a real parameter or port. */
function checkControl(c: WorkContent, ctl: SurfaceControl, reg: Registry, at: string): void {
  const kinds = ['slider', 'knob', 'toggle', 'select', 'xy', 'scope', 'macro', 'plane']
  if (!kinds.includes(ctl.kind)) throw new OpError('surface-catalog', `control kind ${ctl.kind} is not in the catalog`, at)
  const binds = controlBinds(ctl)
  if ((ctl.kind === 'macro' || ctl.kind === 'plane') && (!binds.length || binds.length > 32)) throw new OpError('surface-binding', `${ctl.kind} needs 1..32 bindings`, at)
  if (ctl.kind === 'macro' && !ctl.bind.every(b => Number.isFinite(b.from) && Number.isFinite(b.to))) throw new OpError('surface-binding', 'a macro binding needs finite from and to', at)
  for (const b of binds) {
    if (!b || typeof b.node !== 'string') throw new OpError('surface-binding', 'control binding without a node', at)
    const n = c.nodes[b.node]
    if (!n) throw new OpError('surface-binding', `control binds unknown node ${b.node}`, at)
    const m = reg.get(n.module)!.manifest
    if ('param' in b) {
      const p = paramSpec(m, b.param)
      if (!p) throw new OpError('surface-binding', `control binds unknown parameter ${b.param}`, at)
      const want = ctl.kind === 'toggle' ? ['boolean'] : ctl.kind === 'select' ? ['enum'] : ['number', 'integer']
      if (!want.includes(p.type)) throw new OpError('surface-binding', `${ctl.kind} cannot edit a ${p.type} parameter`, at)
    } else if (!portSpec(m, b.port, 'out')) {
      throw new OpError('surface-binding', `scope binds unknown output ${b.port}`, at)
    }
  }
}

export function hasCycle(c: WorkContent): boolean {
  const out = new Map<string, string[]>()
  // delayed edges break cycles: only zero-delay loops are errors
  for (const e of Object.values(c.edges)) if (!e.delay) out.set(e.from.node, [...(out.get(e.from.node) ?? []), e.to.node])
  const state = new Map<string, number>()
  const visit = (n: string): boolean => {
    const s = state.get(n)
    if (s === 1) return true
    if (s === 2) return false
    state.set(n, 1)
    for (const m of out.get(n) ?? []) if (visit(m)) return true
    state.set(n, 2)
    return false
  }
  return Object.keys(c.nodes).some(visit)
}

/** Whole-document validation (used on open and after every commit). */
/** Does the relation hold on the values the nodes run with? (a missing node or parameter: no) */
export function constraintHolds(c: WorkContent, k: ConstraintPin, reg: Registry): boolean {
  const val = (side: { node: string; param: string }) => {
    const n = c.nodes[side.node], e = n && reg.get(n.module)
    if (!n || !e) return NaN
    try { const v = nodeParams(effectiveManifest(e.manifest, n), n)[side.param]; return typeof v === 'number' ? v : NaN } catch { return NaN }
  }
  const a = val(k.a), b = val(k.b), tol = k.tolerance ?? 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false
  return k.rel === 'order' ? a <= b + tol : k.rel === 'ratio' ? Math.abs(b - a * k.value!) <= tol : Math.abs(b - (a + k.value!)) <= tol
}

export function validate(c: WorkContent, reg: Registry): { errors: Issue[]; warnings: Issue[] } {
  const errors: Issue[] = [], warnings: Issue[] = []
  for (const k of Object.values(c.constraints ?? {})) {
    if (!constraintHolds(c, k, reg)) warnings.push({ code: 'constraint-broken', message: `pinned relation ${k.id} does not hold now (${k.a.node}.${k.a.param} ${k.rel}${k.value !== undefined ? ' ' + k.value : ''} ${k.b.node}.${k.b.param})`, at: k.id })
  }
  if (c.schema !== WORK_SCHEMA) errors.push({ code: 'schema', message: `unsupported work schema ${c.schema}` })
  for (const n of Object.values(c.nodes)) {
    const e = reg.get(n.module)
    if (!c.modules[n.module]) errors.push({ code: 'module-not-pinned', message: `node ${n.id} uses unpinned module`, at: n.id })
    if (!e) { errors.push({ code: 'module-missing', message: `node ${n.id}: module ${n.module.slice(0, 12)} missing from registry`, at: n.id }); continue }
    try { resolveParams(e.manifest, n.params) } catch (x) { errors.push({ code: 'param-invalid', message: `${n.id}: ${(x as Error).message}`, at: n.id }) }
  }
  for (const e of Object.values(c.edges)) {
    const a = c.nodes[e.from.node], b = c.nodes[e.to.node]
    const ma = a && reg.get(a.module) && effectiveManifest(reg.get(a.module)!.manifest, a), mb = b && reg.get(b.module) && effectiveManifest(reg.get(b.module)!.manifest, b)
    if (!ma || !mb) { errors.push({ code: 'edge-dangling', message: `edge ${e.id} endpoint missing`, at: e.id }); continue }
    const pa = portSpec(ma, e.from.port, 'out'), pb = portSpec(mb, e.to.port, 'in')
    if (!pa || !pb) { errors.push({ code: 'unknown-port', message: `edge ${e.id} port missing`, at: e.id }); continue }
    const r = portCompatibility(pa, pb)
    errors.push(...r.errors.map(x => ({ ...x, at: e.id })))
    warnings.push(...r.warnings.map(x => ({ ...x, at: e.id })))
  }
  if (hasCycle(c)) errors.push({ code: 'cycle', message: 'zero-delay cycle' })
  return { errors, warnings }
}
