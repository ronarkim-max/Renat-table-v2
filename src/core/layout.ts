/**
 * Automatic placement for the structural view: signal flow left to right. Columns are the longest path
 * from a source over zero-delay edges (delayed edges are feedback and do not push a node right); within a
 * column nodes are ordered by the mean row of their neighbours (a few sweeps both ways, fewer crossings),
 * and stacked by their real height (port count, as the workspace draws them). Pure: returns positions.
 */
import type { WorkContent } from './types.ts'

export interface LayoutSize { w: number; base: number; perPort: number; gapX: number; gapY: number; x0: number; y0: number }
export const WORKSPACE_SIZE: LayoutSize = { w: 168, base: 46, perPort: 13, gapX: 80, gapY: 28, x0: 40, y0: 30 }

export function autoLayout(c: WorkContent, ports: (id: string) => { ins: number; outs: number }, only?: string[], size: LayoutSize = WORKSPACE_SIZE): Record<string, { x: number; y: number }> {
  const ids = Object.keys(c.nodes).sort()
  const set = new Set(only ?? ids)
  const edges = Object.values(c.edges).filter(e => !e.delay && e.from.node !== e.to.node && set.has(e.from.node) && set.has(e.to.node))
  const preds = new Map<string, string[]>(), succs = new Map<string, string[]>()
  for (const id of set) { preds.set(id, []); succs.set(id, []) }
  for (const e of edges) { preds.get(e.to.node)!.push(e.from.node); succs.get(e.from.node)!.push(e.to.node) }
  // longest path layering (zero-delay edges form a DAG: zero-delay cycles are rejected by validation)
  const layer = new Map<string, number>()
  const visit = (id: string, stack: Set<string>): number => {
    if (layer.has(id)) return layer.get(id)!
    if (stack.has(id)) return 0 // defensive: never expected
    stack.add(id)
    const l = Math.max(-1, ...preds.get(id)!.map(p => visit(p, stack))) + 1
    stack.delete(id); layer.set(id, l)
    return l
  }
  for (const id of ids) if (set.has(id)) visit(id, new Set())
  const cols: string[][] = []
  for (const id of ids) if (set.has(id)) (cols[layer.get(id)!] ??= []).push(id)
  // order within columns: start from the current vertical placement, then barycenter sweeps
  for (const col of cols) col.sort((a, b) => c.nodes[a]!.at.y - c.nodes[b]!.at.y || a.localeCompare(b))
  const rank = new Map<string, number>()
  const setRanks = () => cols.forEach(col => col.forEach((id, i) => rank.set(id, i)))
  setRanks()
  const bary = (id: string, side: Map<string, string[]>) => { const n = side.get(id)!; return n.length ? n.reduce((s, x) => s + rank.get(x)!, 0) / n.length : rank.get(id)! }
  for (let sweep = 0; sweep < 4; sweep++) {
    const down = sweep % 2 === 0
    const order = down ? cols.slice(1) : cols.slice(0, -1).reverse()
    for (const col of order) { const b = new Map(col.map(id => [id, bary(id, down ? preds : succs)])); col.sort((x, y) => b.get(x)! - b.get(y)! || rank.get(x)! - rank.get(y)!); col.forEach((id, i) => rank.set(id, i)) }
  }
  const height = (id: string) => { const p = ports(id); return Math.max(size.base, 10 + Math.max(p.ins, p.outs) * size.perPort + 8) }
  // a part is arranged where it is (its current top-left), the whole work from the corner
  const x0 = only ? Math.min(...[...set].map(id => c.nodes[id]!.at.x)) : size.x0, y0 = only ? Math.min(...[...set].map(id => c.nodes[id]!.at.y)) : size.y0
  const out: Record<string, { x: number; y: number }> = {}
  cols.forEach((col, k) => {
    let y = y0
    for (const id of col) { out[id] = { x: x0 + k * (size.w + size.gapX), y }; y += height(id) + size.gapY }
  })
  return out
}
