/**
 * Physical / creative unit table. ADAPT from Renat Table V1 `app/src/model/units.ts`
 * (creative-workstation @b522bb05, TYPE-01 / CW-307): same rule — same dimension converts by an
 * explicit factor, different dimensions never connect silently, unknown units are "unknown", not errors.
 * Extended with the SI units LCE-01 modules declare (N, kg, m/s, ...). Open table: add one line per unit.
 */
export type Dimension =
  | 'none' | 'time' | 'frequency' | 'length' | 'angle' | 'level-db' | 'pitch' | 'color' | 'count'
  | 'mass' | 'force' | 'velocity' | 'acceleration' | 'stiffness' | 'damping' | 'energy' | 'temperature'

export const UNITS: Readonly<Record<string, { dim: Dimension; toBase: number }>> = {
  '1': { dim: 'none', toBase: 1 }, ratio: { dim: 'none', toBase: 1 }, '%': { dim: 'none', toBase: 0.01 },
  s: { dim: 'time', toBase: 1 }, ms: { dim: 'time', toBase: 0.001 },
  Hz: { dim: 'frequency', toBase: 1 }, kHz: { dim: 'frequency', toBase: 1000 },
  m: { dim: 'length', toBase: 1 }, cm: { dim: 'length', toBase: 0.01 }, mm: { dim: 'length', toBase: 0.001 },
  rad: { dim: 'angle', toBase: 1 }, deg: { dim: 'angle', toBase: Math.PI / 180 },
  dB: { dim: 'level-db', toBase: 1 },
  semitone: { dim: 'pitch', toBase: 1 },
  rgb: { dim: 'color', toBase: 1 },
  count: { dim: 'count', toBase: 1 },
  kg: { dim: 'mass', toBase: 1 }, g: { dim: 'mass', toBase: 0.001 },
  N: { dim: 'force', toBase: 1 },
  'm/s': { dim: 'velocity', toBase: 1 },
  'm/s^2': { dim: 'acceleration', toBase: 1 },
  'N/m': { dim: 'stiffness', toBase: 1 },
  'N*s/m': { dim: 'damping', toBase: 1 },
  J: { dim: 'energy', toBase: 1 },
  K: { dim: 'temperature', toBase: 1 },
}

export type UnitRelation =
  | { kind: 'unknown' }
  | { kind: 'same' }
  | { kind: 'convert'; factor: number }
  | { kind: 'mismatch'; from: Dimension; to: Dimension }

export function unitRelation(from: string | undefined, to: string | undefined): UnitRelation {
  if (from === undefined || to === undefined) return { kind: 'unknown' }
  if (from === to) return { kind: 'same' }
  const a = Object.hasOwn(UNITS, from) ? UNITS[from] : undefined
  const b = Object.hasOwn(UNITS, to) ? UNITS[to] : undefined
  if (!a || !b) return { kind: 'unknown' }
  if (a.dim !== b.dim) return { kind: 'mismatch', from: a.dim, to: b.dim }
  return { kind: 'convert', factor: a.toBase / b.toBase }
}
