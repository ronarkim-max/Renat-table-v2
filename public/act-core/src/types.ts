/**
 * Shared types: LCE-01 module manifest (contracts/lce-01/module.schema.json is the authority),
 * the Table work document (UCR execution/editing form) and the typed command vocabulary.
 * Pure types — imported by host, core and UI alike.
 */

// ------------------------------------------------------------------ LCE-01 manifest
export type TimeDomain = 'static' | 'control' | 'audio' | 'frame' | 'event' | 'physics'
export type Buffering = 'whole' | 'block' | 'stream'
export type Runtime = 'python3' | 'native' | 'wasm' | 'worker-external'
export type Lifecycle = 'init' | 'step' | 'event' | 'reset' | 'cancel' | 'health' | 'dispose' | 'snapshot' | 'restore'

export interface PortSpec {
  id: string
  direction: 'in' | 'out'
  /** signal | event | tensor | texture | geometry.mesh | geometry.points | geometry.curve | field | graph | table | state | custom:* */
  type: string
  shape?: (number | string)[]
  unit: string
  range?: [number | null, number | null]
  coordinate?: string
  time_domain: TimeDomain
  rate_hz?: number | null
  timestamp?: 'none' | 'sample-index' | 'seconds'
  latency_s: number
  buffering: Buffering
  optional?: boolean
}

export interface ParamSpec {
  id: string
  type: 'number' | 'integer' | 'boolean' | 'enum' | 'string'
  default: unknown
  range?: [number | null, number | null]
  choices?: unknown[]
  unit?: string
  update: 'live' | 'rebuild'
  modulatable?: boolean
  smoothing_s?: number
  validation?: string
}

export interface Manifest {
  lce: string
  module: { id: string; version: string; hash: string; title?: string }
  source: { files: { path: string; sha256: string }[]; entrypoint: string; runtime: Runtime; abi: string }
  capabilities: string[]
  project_revision?: string | null
  dependencies: { lock: { name: string; version: string; platform: string; sha256?: string | null; license?: string }[] }
  assets?: { id: string; sha256: string; rights: unknown }[]
  rights: { license: string; author: string; provenance: string; trust: 'first-party' | 'ai-generated' | 'third-party' | 'untrusted' }
  permissions: { network: boolean; filesystem: 'none' | 'scratch' | 'project-read'; subprocess: boolean; devices: string[] }
  resources: { cpu_s: number; mem_mb: number; wall_s: number; gpu?: boolean }
  side_effects: string[]
  ports: PortSpec[]
  parameters: ParamSpec[]
  lifecycle: {
    supports: Lifecycle[]
    modes: ('offline' | 'batch' | 'realtime')[]
    deterministic: boolean
    seed: string
    state_migration: 'none' | 'reset' | 'migrate'
    state_schema?: Record<string, unknown>
  }
  ui_hint?: Record<string, unknown>
  tests: { id: string; kind: string }[]
  evidence: { kind: string; result: unknown; at: string }[]
}

// ------------------------------------------------------------------ work document
export type NodeId = string
export type EdgeId = string
export type ModuleHash = string
export type ParamValue = number | boolean | string

export interface ModulePin {
  id: string
  version: string
  hash: ModuleHash
  runtime: Runtime
}

export interface CapturedState {
  /** Opaque module snapshot (lifecycle `snapshot` output) restored before the next run. */
  value: unknown
  /** Timeline position the snapshot was taken at, seconds. */
  at_s: number
  /** Module hash the snapshot belongs to; a different module version may not restore it. */
  module: ModuleHash
}

export interface NodeDoc {
  id: NodeId
  module: ModuleHash
  label: string
  params: Record<string, ParamValue>
  seed: number
  /** Parameters no command may change until a human unprotects them. */
  protected: string[]
  state: CapturedState | null
  /** Structural-view placement; part of the work so layouts survive reopen. */
  at: { x: number; y: number }
  /** Rate for domain-polymorphic signal primitives (capability signal.domain-polymorphic); default: manifest's */
  domain?: 'control' | 'audio'
  /**
   * Structural Pin (ARCHITECTURE Override & Pin): no command but a human's may change this node — its
   * values, label/place, seed, state, module, its connections in and out, or remove it. Absent = false.
   */
  pinned?: boolean
  /**
   * Relative Override (ARCHITECTURE Override & Pin), set by a human: the value used is the base value
   * (`params`, which others may still change) plus or times `amount`, kept in the parameter's range.
   * Only a human sets or clears it.
   */
  overrides?: Record<string, ParamOverride>
  /**
   * Regional Override (time ranges), set by a human: within [from_s, to_s) of the timeline the value
   * used is set to / plus / times `amount` (after the relative override; regions apply in order).
   * Native realtime kernels and live number parameters only; batch and realtime switch at the same sample.
   */
  regions?: Record<string, RegionOverride[]>
}

/**
 * add / mul: Relative Override (base + amount, base × amount).
 * map: Functional Override — the value used is a pinned function of the base value; `fn` names the
 * function and its version ('map-linear/1': piecewise-linear through `points` [[in, out], …], in
 * increasing, held flat outside), so the same document always maps the same way.
 */
export type ParamOverride = { mode: 'add'; amount: number } | { mode: 'mul'; amount: number } | { mode: 'map'; fn: 'map-linear/1'; points: [number, number][] }
/**
 * A value within [from_s, to_s) of the timeline: `set` to amount, `add`/`mul` amount to what is there, or
 * `ramp`: a straight line from amount (at from_s) to `to` (at to_s), stepping at the work's control rate
 * (automation drawn between two points). Outside its range a region does nothing. A ramp's `curve`:
 * `linear` (default), `exp` (equal ratios in equal times — pitch, cutoff, gain in dB; both ends the same
 * sign and not zero) or `smooth` (eases in and out: 3u² − 2u³).
 */
export interface RegionOverride { from_s: number; to_s: number; mode: 'set' | 'add' | 'mul' | 'ramp'; amount: number; to?: number; curve?: 'linear' | 'exp' | 'smooth' }

export interface EdgeDoc {
  id: EdgeId
  from: { node: NodeId; port: string }
  to: { node: NodeId; port: string }
  /** Feedback/delay edge: the target reads the source `delay` samples late (≥1, in the shared domain). Breaks cycles. */
  delay?: number
}

/** A generated or user-made editing surface. Never authoritative: every control binds to a param or port. */
export interface SurfaceDoc {
  id: string
  title: string
  origin: string
  controls: SurfaceControl[]
}

export type SurfaceControl =
  | { kind: 'slider' | 'knob'; id: string; label?: string; bind: { node: NodeId; param: string } }
  | { kind: 'toggle'; id: string; label?: string; bind: { node: NodeId; param: string } }
  | { kind: 'select'; id: string; label?: string; bind: { node: NodeId; param: string } }
  | { kind: 'xy'; id: string; label?: string; x: { node: NodeId; param: string }; y: { node: NodeId; param: string } }
  | { kind: 'scope'; id: string; label?: string; bind: { node: NodeId; port: string } }
  /** one handle moving many parameters (any nodes) together between their own from/to values — a meaning */
  | { kind: 'macro'; id: string; label?: string; bind: { node: NodeId; param: string; from: number; to: number }[] }
  /** a top view: a rectangle sized by two parameters, points dragged inside it (each two parameters, 0..1) */
  | { kind: 'plane'; id: string; label?: string; width: { node: NodeId; param: string }; depth: { node: NodeId; param: string }; points: { label?: string; x: { node: NodeId; param: string }; y: { node: NodeId; param: string } }[] }

export interface WorkContent {
  schema: 'renat.work/0.1'
  workId: string
  title: string
  /** one timeline; each time domain samples it at its own rate (control rate_hz, audio audio_hz, frames frame_hz) */
  clock: { rate_hz: number; duration_s: number; audio_hz?: number; frame_hz?: number }
  modules: Record<ModuleHash, ModulePin>
  nodes: Record<NodeId, NodeDoc>
  edges: Record<EdgeId, EdgeDoc>
  surfaces: Record<string, SurfaceDoc>
  /** Constraint Pins (human-made): relations between parameter values that others' commands must keep */
  constraints?: Record<string, ConstraintPin>
}

/**
 * Constraint Pin (ARCHITECTURE Override & Pin): a relation, not a value. On the values the nodes run with
 * (overrides applied): ratio b = a × value, offset b = a + value, order a ≤ b; `tolerance` absolute.
 */
export interface ConstraintPin {
  id: string
  a: { node: NodeId; param: string }
  b: { node: NodeId; param: string }
  rel: 'ratio' | 'offset' | 'order'
  value?: number
  tolerance?: number
}

export interface WorkHead {
  workId: string
  branch: string
  revision: number
  hash: string
}

// ------------------------------------------------------------------ commands
export type Op =
  | { op: 'pinModule'; pin: ModulePin }
  | { op: 'unpinModule'; hash: ModuleHash }
  | { op: 'addNode'; node: NodeDoc }
  | { op: 'removeNode'; id: NodeId }
  | { op: 'setParam'; node: NodeId; param: string; value: ParamValue }
  | { op: 'setProtected'; node: NodeId; params: string[] }
  | { op: 'setPinned'; node: NodeId; pinned: boolean }
  | { op: 'setOverride'; node: NodeId; param: string; mode: 'add' | 'mul'; amount: number }
  | { op: 'setOverride'; node: NodeId; param: string; mode: 'map'; fn: 'map-linear/1'; points: [number, number][] }
  | { op: 'clearOverride'; node: NodeId; param: string }
  | { op: 'setRegions'; node: NodeId; param: string; regions: RegionOverride[] }
  | { op: 'putConstraint'; constraint: ConstraintPin }
  | { op: 'removeConstraint'; id: string }
  | { op: 'setNodeMeta'; node: NodeId; label?: string; at?: { x: number; y: number } }
  | { op: 'setSeed'; node: NodeId; seed: number }
  | { op: 'connect'; edge: EdgeDoc }
  | { op: 'disconnect'; id: EdgeId }
  | { op: 'captureState'; node: NodeId; state: CapturedState }
  | { op: 'clearState'; node: NodeId }
  | { op: 'replaceModule'; node: NodeId; to: ModuleHash; params: Record<string, ParamValue> }
  | { op: 'setClock'; rate_hz: number; duration_s: number; audio_hz?: number; frame_hz?: number }
  | { op: 'setDomain'; node: NodeId; domain: 'control' | 'audio' }
  | { op: 'setTitle'; title: string }
  | { op: 'putSurface'; surface: SurfaceDoc }
  | { op: 'removeSurface'; id: string }

/** `human`, `ai:<agent>` (RENAT AI or a replaceable development planner) or `tool:<name>`. */
export type Origin = string

export interface Command {
  commandId: string
  expectedRevision: number
  expectedHash: string
  origin: Origin
  label: string
  ops: Op[]
  /** Consecutive commands with the same key from the same origin merge into one undo step (knob drags). */
  coalesceKey?: string
  /** Working side by side (V2-IMPL-76): an agent's command made on an earlier revision is carried onto the head when
   *  nothing it changes was changed since (else it waits as a conflict-pending candidate, as before). */
  rebase?: boolean
  /** The interruption fence the agent last read (V2-IMPL-76): after the person interrupts, an agent's command
   *  with an older fence is refused until it has read the new one. */
  fence?: number
}

export interface Issue {
  code: string
  message: string
  at?: string
}

export type CommitResult =
  | { ok: true; head: WorkHead; changed: string[]; reused?: boolean }
  | { ok: false; code: string; message: string; issues?: Issue[]; head: WorkHead }
