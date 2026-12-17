/**
 * Workspace UI. Holds no authoritative state: everything is read from the Table host and every change
 * is a typed command (same path as RENAT AI and tools). Three ways of editing meet here:
 *   intent (top line) · direct manipulation (stage scrubbing, value scrubbing, mesh view) · structure (graph, code)
 */
import { BodyTracker, BODY_CHANNELS, type BodyChannel, type BodySample } from '../core/body.ts'
import { HandTracker, HAND_CHANNELS, type HandSample } from '../core/hand.ts'
import { handLandmarker, handFrame, handsOfImages, HandWorker, handCost, handsOfImagesInWorker } from './hands.ts'
import { Pointing } from '../core/pointer.ts'
import { Voice, voiceRoundTrip, voiceBargeIn } from './voice.ts'
import type { NodeSurface, ControlSpec, Panel } from '../core/ui-spec.ts'
import { hueTint, MeshRenderer, type FieldDraw } from './gpu.ts'
import { StudioRenderer } from './studio.ts'
import { TAP_HEADER, tapBufferSize, tapsAt, type RtPlan } from '../core/rtgraph.ts'
import { applyOverride, motionFlagsOfPin } from '../core/contract.ts'
import { scaleOf, naturalNeighbour } from '../core/reach.ts'
import { openPalette, buttonsAsItems, type PaletteItem } from './palette.ts'
import { startLang, setLang } from './i18n.ts'
let LANG = startLang()   // Korean by default; English on the person's choice (V2-IMPL-108)
import { frameVariables, mcpStyleVariables, viewBaseCss } from './tokens.ts'
import type { Op, WorkContent, WorkHead, SurfaceDoc, SurfaceControl } from '../core/types.ts'

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T

interface View {
  head: WorkHead
  content: WorkContent
  surfaces: Record<string, NodeSurface>
  palette: { hash: string; id: string; version: string; title: string; runtime: string; trust: string; ins?: { id: string; type: string; optional: boolean }[]; outs?: { id: string; type: string }[] }[]
  issues: { errors: { code: string; message: string; at?: string }[]; warnings: { code: string; message: string; at?: string }[] }
  history: { undo: { label: string; origin: string; first: number; last: number }[]; redo: { label: string; origin: string }[] }
  /** conflict-pending candidates (store.ts): AI changes kept, not applied, until a human decides */
  pending: { id: string; origin: string; label: string; ops: any[]; base: { revision: number }; reason: { code: string; message: string }; orphaned?: number[]; needs?: Record<number, number[]> }[]
}
type SignalOut = { kind: 'signal'; length: number; min: number; max: number; lo: number[]; hi: number[]; last: number }
type MeshOut = { kind: 'mesh'; vertices: number[][]; faces: number[][] }
interface RenderView {
  hash: string
  clock: { rate_hz: number; duration_s: number; n: number }
  order: string[]
  ms: number
  nodes: Record<string, { status: string; stale: boolean; error?: string; ms: number; runtime: string; isolation: string; outputs: Record<string, SignalOut | MeshOut | { kind: 'value'; value: unknown }> }>
}

let view: View | null = null
let render: RenderView | null = null
let selected: string | null = null
let recoveredShown = false
/** the realtime plan the audio thread runs (for sending only changed live values) */
let lastPlan: any = null
/** the plan that is sounding when it is not the work's own (a saved version being listened to) */
let hearingVersion: { id: string; label: string; plan: any } | null = null
/** the work's plan the audio thread is playing now (lastPlan may be one waiting for its moment) and that waiting message */
let playingPlan: any = null, waitingMsg: any = null
const soundingPlan = () => hearingVersion?.plan ?? playingPlan ?? lastPlan
let seekPlan: any = null
/** the node the person is listening to instead of the speakers (monitor; the work is not changed) */
let monitorNode: string | null = null
/** nodes gathered with Shift-click (for a fragment) */
const picked = new Set<string>()
let selectedEdge: string | null = null
let t01 = 0 // playhead 0..1
const meshView = new Map<string, { yaw: number; pitch: number }>()

// ---------------------------------------------------------------- transport to host
let hostDown = false
async function api(path: string, body?: unknown): Promise<any> {
  let r: Response
  try {
    r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-renat-human': '1' }, body: JSON.stringify(body) })
  } catch {
    // the host stopped (or the computer slept): say so once and keep the last view on screen
    const message = 'Table 호스트에 연결할 수 없습니다. 호스트가 멈췄다면 터미널에서 다시 시작하고, 새로 나온 실행 링크를 여세요. 그 사이의 편집은 저장되지 않았습니다.'
    if (!hostDown) { hostDown = true; toast(message, true, true) }
    return { status: 0, ok: false, code: 'host-unreachable', message }
  }
  if (hostDown) { hostDown = false; toast('호스트에 다시 연결되었습니다.') }
  const data = await r.json().catch(() => ({}))
  return { status: r.status, ...data }
}

function toast(msg: string, bad = false, stay = false) {
  const t = $('toast')
  t.textContent = msg
  t.className = 'show' + (bad ? ' bad' : '')
  clearTimeout((toast as any).timer)
  if (!stay) (toast as any).timer = setTimeout(() => (t.className = ''), bad ? 5200 : 2600)
}

/** A refusal in the person's language: a Korean sentence for the codes a person meets, the host's detail after it. */
const REFUSAL: Record<string, string> = {
  cycle: '지연 없는 순환이 생기는 연결입니다. 되먹임에는 연결 지연이 필요합니다',
  'invalid-delay': '연결 지연은 1 이상의 정수 표본이고, 60초를 넘을 수 없습니다',
  'port-removed': '새 버전에는 이 연결이 쓰는 포트가 없습니다. 그 연결을 먼저 지우세요',
  'invalid-clock': '시계 설정(속도·길이)이 허용 범위를 벗어났습니다',
  'invalid-domain': '이 노드는 실행 영역(제어/오디오)을 고를 수 없습니다',
  'invalid-id': '쓸 수 없는 ID입니다(영문자로 시작, 영문·숫자·_·-, 64자까지)',
  'invalid-label': '이름이 너무 깁니다(120자까지)',
  'invalid-title': '제목이 너무 깁니다(200자까지)',
  'invalid-position': '노드 위치가 잘못됐습니다',
  'invalid-seed': '시드는 정수여야 합니다',
  'invalid-state': '고정할 상태 값이 잘못됐습니다',
  'state-too-large': '고정할 상태가 너무 큽니다',
  'state-module': '이 상태는 지금 모듈 버전의 것이 아닙니다',
  stateless: '이 노드에는 고정할 상태가 없습니다',
  'pin-mismatch': '등록된 모듈 정보가 맞지 않습니다',
  'unknown-module': '이 모듈을 찾을 수 없습니다',
  'unknown-param': '그런 값이 없습니다',
  'unknown-constraint': '그 관계 고정이 이제 없습니다',
  'unknown-op': '알 수 없는 변경입니다',
  'unknown-surface': '그 화면 요소가 없습니다',
  'surface-binding': '화면 요소를 그 값에 묶을 수 없습니다',
  'surface-catalog': '화면 요소 목록에 없는 종류입니다',
  'param-invalid': '허용 범위나 형식을 벗어난 값입니다',
  protected: '보호된 값입니다. 먼저 보호를 풀어야 바뀝니다',
  pinned: '고정된 노드입니다',
  forbidden: '이 주체에게 허용되지 않은 변경입니다',
  constraint: '고정한 관계를 깨는 변경입니다',
  'input-occupied': '그 입력에는 이미 연결이 있습니다',
  'module-in-use': '이 모듈을 쓰는 노드가 있습니다',
  'unknown-node': '그 노드가 이제 없습니다(다른 곳에서 바뀌었을 수 있습니다)',
  'unknown-edge': '그 연결이 이제 없습니다',
  'unknown-port': '그런 포트가 없습니다',
  'duplicate-node': '같은 ID의 노드가 이미 있습니다',
  'duplicate-edge': '같은 ID의 연결이 이미 있습니다',
  'module-not-pinned': '이 작품에 등록되지 않은 모듈입니다',
  stale: '그 사이 작품이 바뀌었습니다. 다시 불러왔습니다',
  'invalid-command': '명령을 읽을 수 없습니다',
  'invalid-op': '잘못된 변경입니다',
  'not-revertible': '이 단계는 따로 되돌릴 수 없습니다',
  'nothing-to-revert': '되돌릴 것이 없습니다',
  'cannot-insert': '이 작품에 넣을 수 없습니다',
  'role-mismatch': '역할에 맞지 않는 노드입니다',
  'not-registered': '등록되지 않은 도구입니다',
  'needs-person': '사람이 결정해야 하는 일입니다',
  'conflict-pending': '바로 적용하지 않고 사람의 결정을 기다리는 후보로 두었습니다',
  'host-unreachable': '',
  // connections: say what is wrong in the person's terms, then what to do (the engine's own words follow in brackets)
  'port-direction': '연결은 출력(오른쪽 점)에서 입력(왼쪽 점)으로 끕니다',
  'port-type': '종류가 다른 것끼리입니다(예: 소리와 영상). 사이에 바꾸는 노드를 넣어 이으세요',
  'time-domain': '빠르기가 다른 신호입니다(소리와 제어). 받는 노드를 소리 빠르기로 바꾸거나, 사이에 바꾸는 노드를 넣으세요',
  'unit-mismatch': '단위가 맞지 않습니다(예: Hz와 초). 맞는 입력을 고르거나 사이에 바꾸는 노드를 넣으세요',
  'unit-convert-required': '단위를 바꿔야 이어집니다. 사이에 배율 노드를 넣으세요',
  'module-missing': '이 작품에 필요한 모듈이 없습니다',
  'render-failed': '계산하지 못했습니다',
  'deps-failed': '앞선 노드가 계산되지 않아 이 노드도 계산하지 못했습니다',
  interrupted: '사람이 멈춰서 AI의 이 작업은 적용하지 않았습니다',
  'nothing-to-do': '바꿀 것이 없습니다',
}
function refusal(r: any, fallback: string): string {
  const k = r?.code ? REFUSAL[r.code] : undefined
  if (k === '') return r.message // already in Korean (written by the page itself)
  return k ? `${k}.${r.message ? ` (${r.message})` : ''}` : r?.message ?? fallback
}

let seq = 0
const cid = () => `ui-${Date.now().toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`

/** Commands describe one view. Refresh on conflict, but leave the decision to reapply to the editor. */
async function commit(label: string, ops: Op[], coalesceKey?: string, base = view?.head): Promise<boolean> {
  if (!base) return false
  const r = await api('/api/commit', { commandId: cid(), expectedRevision: base.revision, expectedHash: base.hash, origin: 'human', label, ops, ...(coalesceKey ? { coalesceKey } : {}) })
  if (r.ok) {
    if (view && view.head.revision < r.head.revision) view.head = r.head
    scheduleRefresh()
    return true
  }
  toast(refusal(r, 'command rejected'), true)
  await refresh()
  return false
}

let refreshTimer: number | undefined
function scheduleRefresh() {
  clearTimeout(refreshTimer)
  refreshTimer = window.setTimeout(refresh, 30)
}

let refreshing = false, again = false
/** "반영" choices: the fixed ones, plus "next edge of" every gate-like output in this work (square clocks, gates). */
function drawApplyAt() {
  if (!view) return
  const sel = $('apply-at') as HTMLSelectElement, keep = sel.value
  for (const o of [...sel.options]) if (o.value.startsWith('edge:')) o.remove()
  for (const n of Object.values(view.content.nodes)) {
    const s = view.surfaces[n.id], mod = s?.module.id ?? ''
    const ports = mod === 'renat.prim.oscillator' && n.params['shape'] === 'square' ? ['out'] : (s?.outputs ?? []).filter(p => p.id === 'gate').map(p => p.id)
    for (const p of ports) { const o = document.createElement('option'); o.value = `edge:${n.id}.${p}`; o.textContent = `다음 에지: ${n.label || n.id}${p === 'out' ? '' : '.' + p}`; sel.append(o) }
  }
  sel.value = [...sel.options].some(o => o.value === keep) ? keep : '0'
}

/** What someone other than the person changed (an AI, an agent, a tool) shows itself in the graph for a moment:
 *  the nodes it touched glow once and fade (V2-IMPL-109). The person's own edits do not: they already see them,
 *  where they made them. Mixed-initiative work needs the other side's actions visible where they happen
 *  (Horvitz 1999; Amershi et al. 2019, "make clear what the system did"). Positions alone do not count. */
const flashUntil = new Map<string, number>()
const FLASH_MS = 1600
function noteOthersChanges(before: View | null, after: View) {
  if (!before || after.head.revision <= before.head.revision) return
  const newest = after.history.undo.at(-1)
  if (!newest || newest.origin === 'human') return
  const sig = (c: View['content'], id: string) => {
    const n = c.nodes[id] as any
    if (!n) return ''
    const ins = Object.values(c.edges).filter(e => e.to.node === id).map(e => `${e.from.node}.${e.from.port}>${e.to.port}`).sort()
    return JSON.stringify([n.module, n.params, n.overrides, n.regions, n.protected, n.domain, n.pinned, ins])
  }
  const now = performance.now()
  let any = false
  for (const id of Object.keys(after.content.nodes)) if (sig(before.content, id) !== sig(after.content, id)) { flashUntil.set(id, now + FLASH_MS); any = true }
  if (any) setTimeout(() => drawGraph(), FLASH_MS + 50)   // (and then it is gone, with or without motion)
}

async function refresh() {
  if (refreshing) { again = true; return }
  refreshing = true
  try {
    const w = await api('/api/work')
    if (w.status === 0) return // host unreachable: keep the last view (the message is shown by api())
    noteOthersChanges(view, w)
    view = w
    const rec = (view as any)?.recovered
    if (rec && !recoveredShown) {
      recoveredShown = true
      toast(rec.entries ? `이 작품의 마지막 기록 ${rec.entries}개(r${rec.from_revision}부터)를 읽을 수 없어 그 앞에서 열었습니다. 읽지 못한 기록은 ${rec.file}에 옮겨 두었습니다(지우지 않음).` : `읽을 수 없는 버전 ${rec.versions.length}개를 목록에서 뺐습니다: ${rec.versions.join(', ')}`, true)
    }
    drawAll()
    drawApplyAt()
    ;($('intent-text') as HTMLInputElement).placeholder = (view as any).ai ? '만들고 싶은 것을 말하세요 — RENAT AI가 연구해 새 기능으로 제안합니다' : 'RENAT AI 연결 안 됨'
    // without RENAT AI the line is narrow: a control that cannot act now should not be the widest thing on screen
    $('intent').classList.toggle('offline', !(view as any).ai)
    $('intent-text').title = (view as any).ai ? '' : 'RENAT AI가 연결되어 있지 않습니다. 작품은 모두 직접 편집할 수 있습니다'
    // the sound first: the realtime plan needs only a partial render; ask for it before the full one so it
    // never queues behind it (the engine runs one render at a time)
    if (audio && view && planHead !== view.head.hash) await loadPlan()
    const tr = performance.now()
    const r = await api('/api/render')
    ;(window as any).__renatMark?.('render view fetched and parsed', performance.now() - tr)
    if (r.status === 0) return
    // meshes come once in a table; outputs refer to them
    for (const n of Object.values<any>(r.nodes ?? {})) for (const [k, o] of Object.entries<any>(n.outputs ?? {})) if (o?.kind === 'mesh' && o.ref !== undefined) n.outputs[k] = { kind: 'mesh', ...r.meshes[o.ref] }
    if (r.hash === view!.head.hash || !render) render = r
    if (r.hash === view!.head.hash) {
      render = r
      const mk = (window as any).__renatMark as ((w: string, ms?: number) => void) | undefined
      let t = performance.now(); drawStage(); if (mk) { mk('draw stage (lanes)', performance.now() - t); t = performance.now() }
      drawGraph(); if (mk) { mk('draw graph', performance.now() - t); t = performance.now() }
      void drawInspector(); if (mk) mk('draw inspector', performance.now() - t)
    }
  } finally {
    refreshing = false
    if (again) { again = false; refresh() }
  }
}

// ---------------------------------------------------------------- header, history
function drawHeader() {
  if (!view) return
  $('rev').textContent = `r${view.head.revision} · ${view.head.hash.slice(0, 7)}`
  if ($('work-title').textContent !== view.content.title) { $('work-title').textContent = view.content.title; document.title = `${view.content.title} — RENAT Table` }
  ;($('undo') as HTMLButtonElement).disabled = view.history.undo.length === 0
  ;($('redo') as HTMLButtonElement).disabled = view.history.redo.length === 0
  const ol = $('history')
  ol.innerHTML = ''
  const cls = (o: string) => (o === 'human' ? 'human' : o.startsWith('ai:') ? 'ai' : '')
  const undo = view.history.undo
  undo.slice(-14).forEach((h, i, shown) => {
    const li = document.createElement('li')
    li.className = cls(h.origin)
    li.textContent = h.label
    li.title = h.origin
    // earlier steps (not the last: that is plain undo) can be reverted on their own
    if (i < shown.length - 1 && h.first > 0) {
      const b = document.createElement('button')
      b.className = 'revert'; b.textContent = '이것만 되돌리기'; b.title = '이후의 다른 변경은 그대로 두고 이 변경만 되돌립니다'
      b.dataset.first = String(h.first); b.dataset.last = String(h.last)
      li.append(' ', b)
    }
    if (h.first > 0) {
      const tb = document.createElement('button')
      tb.className = 'revert record'; tb.textContent = '여기부터 도구로'; tb.title = '이 단계부터 마지막 단계까지의 편집을 다른 노드에도 쓸 수 있는 도구로 만듭니다'
      tb.dataset.from = String(h.first); tb.dataset.to = String(undo[undo.length - 1]!.last)
      li.append(' ', tb)
    }
    ol.append(li)
  })
  for (const h of [...view.history.redo].reverse().slice(0, 6)) {
    const li = document.createElement('li')
    li.className = 'redo ' + cls(h.origin)
    li.textContent = h.label
    ol.append(li)
  }
}

async function revertStep(first: number, last: number, label: string) {
  if (!view) return
  const body = { seq: first, through: last, expected: { revision: view.head.revision, hash: view.head.hash } }
  let r = await api('/api/revert', body)
  if (!r.ok && r.code === 'revert-conflict') {
    const names = r.later.map((x: any) => `· ${x.label} (${x.origin === 'human' ? '사람' : x.origin})`).join('\n')
    if (!confirm(`"${label}" 뒤에 같은 곳을 바꾼 변경이 있습니다:\n${names}\n\n이 변경들도 함께 되돌릴까요?`)) return toast('되돌리지 않았습니다')
    r = await api('/api/revert', { ...body, includeLater: true })
  }
  if (r.ok) toast(`"${label}"을(를) 되돌렸습니다. 되돌리기로 취소할 수 있습니다.`)
  else toast(refusal(r, '되돌리지 못했습니다'), true)
  refresh()
}
document.addEventListener('click', e => {
  const r = (e.target as HTMLElement).closest<HTMLButtonElement>('button.record')
  if (r) { recordTool(Number(r.dataset.from), Number(r.dataset.to)); return }
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button.revert')
  if (b) revertStep(Number(b.dataset.first), Number(b.dataset.last), b.parentElement?.firstChild?.textContent ?? '')
})

$('fire').onclick = () => { audio?.node.port.postMessage({ type: 'fire' }) }

$('layout').onclick = async () => {
  if (!view) return
  const nodes = picked.size > 1 ? [...picked] : undefined
  const r = await api('/api/layout', { ...(nodes ? { nodes } : {}), expected: { revision: view.head.revision, hash: view.head.hash } })
  if (r.ok) toast(`${nodes ? `고른 노드 ${nodes.length}개를` : '노드를'} 신호 흐름대로 배치했습니다. 되돌리기 한 번으로 취소할 수 있습니다.`)
  else toast(r.code === 'nothing-to-do' ? '이미 정리되어 있습니다.' : refusal(r, '배치하지 못했습니다'), r.code !== 'nothing-to-do')
  refresh()
}

// ---------------------------------------------------------------- captured moments and WAV export
let captures: any[] = []
async function loadCaptures() {
  const r = await api('/api/captures')
  captures = Array.isArray(r) ? r : Object.values(r).filter((x: any) => x && x.id)
  const ul = document.querySelector('#captures ul')!
  ul.innerHTML = ''
  for (const c of [...captures].reverse()) {
    const li = document.createElement('li')
    li.innerHTML = '<span class="name"></span> <span class="quiet st"></span> <a class="wav" download>WAV</a>'
    li.querySelector('.name')!.textContent = c.label
    li.querySelector('.st')!.textContent = `${c.from_s.toFixed(1)}–${c.to_s.toFixed(1)} s · r${c.revision}`
    ;(li.querySelector('a.wav') as HTMLAnchorElement).href = `/api/captures/${encodeURIComponent(c.id)}.wav`
    ul.append(li)
  }
}
$('capture').onclick = async () => {
  if (!view) return
  const d = view.content.clock.duration_s, to = Math.max(Math.min(d, t01 * d), Math.min(d, 8)), from = Math.max(0, to - 8)
  const label = prompt(`붙잡을 이름 (${from.toFixed(1)}–${to.toFixed(1)} s)`, '')
  if (label === null) return
  const r = await api('/api/captures', { from_s: from, to_s: to, label })
  if (!r.ok) return toast(refusal(r, '붙잡지 못했습니다'), true)
  toast(`"${r.capture.label}"을(를) 붙잡았습니다 (r${r.capture.revision}, ${from.toFixed(1)}–${to.toFixed(1)} s).`)
  loadCaptures()
}

// ---------------------------------------------------------------- fragments (a library shared by works)
let fragments: any[] = []
async function loadFragments() {
  const r = await api('/api/fragments')
  fragments = Array.isArray(r) ? r : Object.values(r).filter((x: any) => x && x.id)
  drawFragments()
}
const VERDICT: Record<string, string> = { runnable: '바로 실행 가능', 'needs-inputs': '입력 연결 필요', 'needs-binding': '이 작품에 없는 모듈 필요' }
$('save-fragment').onclick = async () => {
  const nodes = picked.size ? [...picked] : selected ? [selected] : []
  if (!nodes.length) return toast('먼저 노드를 고르세요 (Shift를 누른 채 누르면 여러 개).', true)
  const title = prompt(`조각 이름 (노드 ${nodes.length}개)`, '')
  if (title === null) return
  const r = await api('/api/fragments', { nodes, title })
  if (!r.ok) return toast(refusal(r, '조각을 만들지 못했습니다'), true)
  const f = r.fragment
  const cut = [f.cut.inputs.length ? `잘린 입력 ${f.cut.inputs.length}` : '', f.cut.outputs.length ? `잘린 출력 ${f.cut.outputs.length}` : '', f.cut.constraints.length ? `빠진 관계 ${f.cut.constraints.length}` : ''].filter(Boolean).join(', ')
  toast(`"${f.title}" 조각을 저장했습니다: ${VERDICT[f.verdict]}${cut ? ` · ${cut}` : ''}. 작품은 바뀌지 않았습니다.`)
  picked.clear(); drawGraph(); loadFragments()
}
function drawFragments() {
  const ul = document.querySelector('#fragments ul')!
  ul.innerHTML = ''
  for (const f of fragments) {
    const li = document.createElement('li')
    li.innerHTML = '<span class="name"></span> <span class="quiet st"></span><div class="quiet more"></div>'
    li.querySelector('.name')!.textContent = f.title
    li.querySelector('.st')!.textContent = `노드 ${f.nodes}개 · ${VERDICT[f.verdict] ?? f.verdict}`
    li.querySelector('.more')!.textContent = `원본: ${f.source.title} r${f.source.revision}`
    if (f.reasons?.length) li.title = f.reasons.join('\n')
    // each cut input can be fed from an output of this work when the fragment goes in
    const binds: Record<string, HTMLSelectElement> = {}
    if (f.cut_inputs.length && view) {
      const box = document.createElement('div'); box.className = 'binds'
      for (const k of f.cut_inputs) {
        const lab = document.createElement('label'); lab.textContent = `${k} ← `
        const sel = document.createElement('select'); sel.dataset.bind = k
        const none = document.createElement('option'); none.value = ''; none.textContent = '(연결 안 함)'; sel.append(none)
        for (const n of Object.values(view.content.nodes)) for (const p of view.surfaces[n.id]?.outputs ?? []) {
          if (p.type !== 'signal') continue
          const o = document.createElement('option'); o.value = `${n.id}.${p.id}`; o.textContent = `${n.label || n.id}.${p.id}`; sel.append(o)
        }
        binds[k] = sel; lab.append(sel); box.append(lab)
      }
      li.append(box)
    }
    const b = document.createElement('button'); b.textContent = '이 작품에 넣기'; b.dataset.insert = f.id
    b.onclick = async () => {
      if (!view) return
      const ns = Object.values(view.content.nodes)
      const at = ns.length ? { x: Math.max(...ns.map(n => n.at.x)) + NW + 60, y: Math.min(...ns.map(n => n.at.y)) } : { x: 40, y: 40 }
      const bind = Object.fromEntries(Object.entries(binds).filter(([, sel]) => sel.value).map(([k, sel]) => { const i = sel.value.lastIndexOf('.'); return [k, { node: sel.value.slice(0, i), port: sel.value.slice(i + 1) }] }))
      const r = await api(`/api/fragments/${f.id}/insert`, { at, bind, expected: { revision: view.head.revision, hash: view.head.hash } })
      if (r.ok) toast(`"${f.title}"을(를) 넣었습니다. 되돌리기 한 번으로 취소할 수 있습니다.`)
      else toast(refusal(r, '넣지 못했습니다'), true)
      refresh()
    }
    li.append(' ', b)
    ul.append(li)
  }
}

// ---------------------------------------------------------------- tools from demonstrated edits
let tools: any[] = [], sharedTools: any[] = []
async function loadTools() {
  const r = await api('/api/tools'), l = await api('/api/library/tools')
  tools = Array.isArray(r) ? r : Object.values(r).filter((x: any) => x && x.id)
  sharedTools = Array.isArray(l) ? l : Object.values(l).filter((x: any) => x && x.id)
  drawTools()
}
async function recordTool(from: number, to: number) {
  const name = prompt('도구 이름', '')
  if (name === null) return
  const r = await api('/api/tools', { from, to, name })
  if (!r.ok) return toast(refusal(r, '도구를 만들지 못했습니다'), true)
  toast(r.tool.status === 'tested' ? `"${r.tool.name}" 도구를 만들었습니다 (시험 통과). 등록하면 쓸 수 있습니다.` : `도구 시험 실패: ${r.tool.test?.message}`, r.tool.status !== 'tested')
  loadTools()
}
function drawTools() {
  const ul = document.querySelector('#tools ul')!
  ul.innerHTML = ''
  const status: Record<string, string> = { draft: '초안(시험 실패)', tested: '시험 통과 · 등록 전', registered: '등록됨' }
  for (const t of [...tools].reverse()) {
    const li = document.createElement('li')
    li.innerHTML = '<span class="name"></span> <span class="quiet st"></span><div class="roles"></div>'
    li.querySelector('.name')!.textContent = t.name
    li.querySelector('.st')!.textContent = `${status[t.status] ?? t.status}${t.origin !== 'human' ? ` · ${t.origin}` : ''}`
    if (t.status === 'tested') {
      const b = document.createElement('button'); b.textContent = '등록'; b.dataset.register = t.id
      b.onclick = async () => { const r = await api(`/api/tools/${t.id}/register`, {}); if (!r.ok) toast(refusal(r, '등록하지 못했습니다'), true); loadTools() }
      li.append(' ', b)
    }
    if (t.imported) li.querySelector('.st')!.textContent += ` · ${t.imported.title}에서 가져옴`
    if (t.status === 'registered' && !t.imported) {
      const sh = document.createElement('button'); sh.textContent = '다른 작품과 공유'; sh.dataset.share = t.id
      sh.onclick = async () => { const r = await api(`/api/tools/${t.id}/share`, {}); toast(r.ok ? `"${t.name}"을(를) 라이브러리에 올렸습니다. 다른 작품에서 가져올 수 있습니다.` : r.message, !r.ok); loadTools() }
      li.append(' ', sh)
    }
    if (t.status === 'registered' && view) {
      const roles = li.querySelector('.roles')!
      const sels: Record<string, HTMLSelectElement> = {}
      for (const r of t.roles) {
        const lab = document.createElement('label')
        lab.textContent = `${r.var} ${r.label} → `
        const sel = document.createElement('select'); sel.dataset.role = r.var
        for (const n of Object.values(view.content.nodes)) {
          if (view.surfaces[n.id]?.module.id !== r.module) continue
          const o = document.createElement('option'); o.value = n.id; o.textContent = n.label || n.id; sel.append(o)
        }
        sels[r.var] = sel
        lab.append(sel); roles.append(lab)
      }
      const run = document.createElement('button'); run.className = 'primary'; run.textContent = '실행'; run.dataset.run = t.id
      run.onclick = async () => {
        const bind = Object.fromEntries(Object.entries(sels).map(([k, s]) => [k, s.value]))
        const r = await api(`/api/tools/${t.id}/run`, { bind, expected: { revision: view!.head.revision, hash: view!.head.hash } })
        if (r.ok) toast(`"${t.name}"을(를) 실행했습니다. 되돌리기 한 번으로 취소할 수 있습니다.`)
        else toast(refusal(r, '실행하지 못했습니다'), true)
        refresh()
      }
      roles.append(run)
    }
    ul.append(li)
  }
  const mine = new Set(tools.map(t => t.imported?.library).filter(Boolean))
  for (const st of sharedTools) {
    if (mine.has(st.id) || st.source.workId === view?.content.workId) continue
    const li = document.createElement('li')
    li.innerHTML = '<span class="name"></span> <span class="quiet st"></span>'
    li.querySelector('.name')!.textContent = st.name
    li.querySelector('.st')!.textContent = `라이브러리 · ${st.source.title}`
    const b = document.createElement('button'); b.textContent = '이 작품으로 가져오기'; b.dataset.import = st.id
    b.onclick = async () => { const r = await api(`/api/library/tools/${st.id}/import`, {}); toast(r.ok ? `"${st.name}"을(를) 가져왔습니다. 역할에 노드를 고르고 실행하세요.` : r.message, !r.ok); loadTools() }
    li.append(' ', b); ul.append(li)
  }
}

// ---------------------------------------------------------------- stage
function fmt(x: number) {
  const a = Math.abs(x)
  return a !== 0 && (a < 1e-3 || a >= 1e5) ? x.toExponential(3) : x.toFixed(a < 1 ? 4 : a < 100 ? 3 : 1)
}

function drawStage() {
  const lanes = $('lanes')
  if (!view) return
  const clock = view.content.clock
  if (strikeHash && strikeHash !== view.head.hash) clearStrikes()
  if (clock.duration_s !== markedDuration) drawMarks(clock.duration_s)
  $('clock').textContent = `${(t01 * clock.duration_s).toFixed(2)} / ${clock.duration_s} s`
  if (render) $('render-info').textContent = `${render.order.length}개 노드 · ${render.ms} ms`
  if (!Object.keys(view.content.nodes).length) {
    if (!lanes.querySelector('.starters')) lanes.replaceChildren(startersEl())
    return
  }
  if (!render) return
  const want: { key: string; node: string; port: string; out: any; status: any }[] = []
  for (const id of render.order) {
    const n = render.nodes[id]
    if (!n) continue
    const outs = Object.entries(n.outputs)
    if (!outs.length) want.push({ key: `${id}:`, node: id, port: '', out: null, status: n })
    // (a view as a thing for another world, 0.1.35, is its own world again: one lane, `shown`)
    for (const [port, out] of outs) if (out.kind !== 'value' && !(port === 'thing' && isMeshView(id))) want.push({ key: `${id}:${port}`, node: id, port, out, status: n })
  }
  // what the work shows comes first: views, then the forms they are made from, then signals (V2-IMPL-117)
  const rank = (w: { node: string; out: any }) => w.out?.kind === 'mesh' ? (isMeshView(w.node) ? 0 : 1) : 2
  want.sort((a, b) => rank(a) - rank(b))
  // a form that only feeds a view is folded to its header until opened: the view already shows it, under light
  // and in motion; the raw form is a step on the way (opened by a click, kept open for this lane while the page lives)
  const feedsView = (node: string, port: string) => Object.values(view!.content.edges).some(e => e.from.node === node && e.from.port === port && isMeshView(e.to.node))
  // reuse lane elements (keeps canvases stable while scrubbing)
  const existing = new Map([...lanes.querySelectorAll<HTMLElement>('.lane')].map(e => [e.dataset.key!, e]))
  lanes.querySelector('.empty')?.remove()
  const keep = new Set<string>()
  for (const w of want) {
    keep.add(w.key)
    let el = existing.get(w.key)
    if (!el) {
      el = document.createElement('div')
      el.className = 'lane'
      el.dataset.key = w.key
      el.innerHTML = '<header><span class="n"></span><span class="v"></span></header><canvas></canvas><div class="why"></div>'
      wireLane(el)
      lanes.append(el)
    }
    lanes.append(el) // order
    el.classList.toggle('presentation', rank(w) === 0)
    el.classList.toggle('auxiliary', (rank(w) === 1 && feedsView(w.node, w.port)) ||
      (w.out?.kind === 'signal' && (isMeshView(w.node) || view.content.nodes[w.node]?.domain === 'control')))
    const label = view.content.nodes[w.node]?.label ?? w.node
    const name = document.createElement('b')
    name.translate = false; name.textContent = label
    el.querySelector('.n')!.replaceChildren(name, w.port === 'shown' ? '' : ' ' + w.port)
    el.classList.toggle('mesh', w.out?.kind === 'mesh')
    el.classList.toggle('sel', !!selected && w.node === selected)
    // also folded: an output nothing uses, on a node whose other outputs are used (a faust voice's spare out2)
    const model = view.content.nodes[w.node]?.params['bodies']
    const physical = w.out?.kind === 'mesh' && isMeshView(w.node) &&
      (['whole', 'pieces', 'soft'].includes(String(model)) || w.out.parts?.length > 1)
    let scan = el.querySelector<HTMLButtonElement>('.strike-list')
    if (physical && !scan) {
      scan = document.createElement('button')
      scan.className = 'strike-list'
      scan.textContent = '충돌 시점'
      scan.onclick = ev => { ev.stopPropagation(); void strikes(w.node, el!) }
      el.querySelector('header')!.append(scan)
    }
    if (!physical) scan?.remove()
    const used = (port: string) => Object.values(view!.content.edges).some(e => e.from.node === w.node && e.from.port === port)
    const spare = w.out?.kind === 'signal' && !used(w.port) && Object.keys(render!.nodes[w.node]?.outputs ?? {}).some(p => p !== w.port && used(p))
    const foldable = (w.out?.kind === 'mesh' && !isMeshView(w.node) && feedsView(w.node, w.port)) || spare
    el.classList.toggle('folded', foldable && laneOpen.get(w.key) !== true)
    let fold = el.querySelector<HTMLButtonElement>('.fold')
    if (foldable && !fold) {
      fold = document.createElement('button'); fold.className = 'fold ghost'; fold.type = 'button'
      fold.onclick = ev => { ev.stopPropagation(); laneOpen.set(w.key, el.classList.contains('folded')); drawStage() }
      el.querySelector('header')!.prepend(fold)
    }
    if (fold) { fold.hidden = !foldable; fold.textContent = el.classList.contains('folded') ? '펼치기' : '접기'; fold.setAttribute('aria-expanded', String(!el.classList.contains('folded'))); fold.title = spare ? '쓰이지 않는 출력입니다. 볼 때 펼칩니다' : '이 형태는 아래 보기에 쓰입니다. 원래 형태를 따로 볼 때 펼칩니다' }
    if (w.out?.kind === 'mesh' && !el.querySelector('.studio-toggle')) {
      // a view setting (not part of the work): the form drawn by Three.js with physical light (studio.ts)
      const b = document.createElement('button'); b.className = 'studio-toggle'; b.textContent = '스튜디오'
      b.title = '물리 기반 재질·환경광·부드러운 그림자·차폐(Three.js)로 그립니다. 작품은 바뀌지 않습니다'
      b.setAttribute('aria-pressed', 'false')
      // the work's render value (mesh_view 0.1.14) decides; this button overrides it for this lane's view only
      b.onclick = ev => { ev.stopPropagation(); const on = !el.classList.contains('studio'); el.dataset.studioView = on ? 'on' : 'off'; paintLane(el) }
      el.querySelector('header')!.append(b)
      // a film of this view: size, frames per second and motion blur chosen here; a second press while filming stops it
      const fb = document.createElement('button'); fb.className = 'film-button'; fb.textContent = '영상'
      fb.title = '스튜디오 보기를 프레임마다 그려 영상으로 내보냅니다(작품의 소리 포함). 찍는 중에 누르면 멈춥니다'
      const form = document.createElement('span'); form.className = 'film-form'; form.hidden = true
      const pick = (name: string, opts: [string, string][], def: string) => {
        const sel = document.createElement('select'); sel.name = name; sel.title = name
        for (const [v, t] of opts) { const o = document.createElement('option'); o.value = v; o.textContent = t; if (v === def) o.selected = true; sel.append(o) }
        sel.onclick = ev => ev.stopPropagation()
        return sel
      }
      const size = pick('크기', [['640x360', '360p 초안'], ['1280x720', '720p'], ['1920x1080', '1080p'], ['3840x2160', '4K']], '1920x1080')
      const rate = pick('fps', [['24', '24 fps'], ['30', '30 fps'], ['60', '60 fps']], '30')
      const blur = pick('흐림', [['1', '흐림 없음'], ['8', '흐림 8'], ['16', '흐림 16']], '1')
      const keepL = document.createElement('label'); keepL.className = 'film-keep'; keepL.title = 'MP4와 함께 PNG 프레임을 남깁니다(후반 작업용). 끄면 MP4가 모든 프레임을 담았는지 확인한 뒤 지웁니다'
      const keep = document.createElement('input'); keep.type = 'checkbox'; keep.name = '프레임 보관'; keep.onclick = ev => ev.stopPropagation()
      keepL.append(keep, '프레임 보관')
      const go = document.createElement('button'); go.className = 'film-go'; go.textContent = '찍기'
      go.onclick = ev => {
        ev.stopPropagation(); form.hidden = true
        const [fw, fh] = size.value.split('x').map(Number)
        void filmLane(el, Number(rate.value), fw!, fh!, Number(blur.value), keep.checked)
      }
      form.append(size, rate, blur, keepL, go)
      fb.onclick = ev => { ev.stopPropagation(); if ((el as any).__film) { void filmLane(el, 0, 0, 0) } else form.hidden = !form.hidden }
      el.querySelector('header')!.append(fb, form)
    }
    el.classList.toggle('failed', w.status.status === 'failed' || w.status.status === 'blocked')
    if (w.out?.kind === 'signal' && !el.querySelector('.goal-toggle')) {
      const gb = document.createElement('button'); gb.className = 'goal-toggle ghost'; gb.type = 'button'; gb.textContent = '목표'
      gb.title = '이 출력이 시간에 따라 어떻게 되면 좋을지 그리면, 작품의 값을 찾아 그렇게 만듭니다(적용 전에 듣고 고를 수 있음)'
      gb.onclick = ev => { ev.stopPropagation(); goalStart(el) }
      el.querySelector('header')!.append(gb)
    }
    el.querySelector('.why')!.textContent = w.status.error ? `${w.status.status === 'blocked' ? '대기' : '실패'}: ${w.status.error}${w.status.stale ? ' (이전 결과 표시 중)' : ''}` : ''
    ;(el as any).__data = w
    paintLane(el)
  }
  for (const [k, e] of existing) if (!keep.has(k)) {
    // a lane that goes away gives back its GPU memory (the studio's and the mesh renderer's; the device is shared)
    const x = e as any
    try { (x.__studio as StudioRenderer | undefined)?.dispose() } catch { /* already gone */ }
    if (x.__gpu && x.__gpu !== 'pending') try { (x.__gpu as MeshRenderer).dispose() } catch { /* already gone */ }
    e.remove()
  }
}

function wireLane(el: HTMLElement) {
  const cv = el.querySelector('canvas')!
  let drag: { x: number; y: number } | null = null
  // Alt + drag on a studio lane whose work has a sky: move the work's sun (seen at once; one revision on release)
  let sunDrag: { node: string; el: number; az: number; moved: boolean } | null = null
  cv.addEventListener('pointerdown', e => {
    cv.setPointerCapture(e.pointerId)
    drag = { x: e.clientX, y: e.clientY }
    const w = (el as any).__data
    if (w?.out?.kind === 'mesh' && e.altKey && isMeshView(w.node) && el.classList.contains('studio')) {
      const look = studioLookOf(w.node), regs = view?.content.nodes[w.node]?.regions
      if (look.environment !== 'sky') { toast('하늘(environment = sky)일 때 Alt+끌기로 해를 옮길 수 있습니다'); drag = null; return }
      if (regs?.sun_elevation?.length || regs?.sun_azimuth?.length) { toast('해에 시간 구간이 있어 끌어서 바꾸지 않습니다. 검사기에서 구간을 고치세요'); drag = null; return }
      sunDrag = { node: w.node, el: look.sun_elevation, az: look.sun_azimuth, moved: false }
      select(w.node)
      return
    }
    // Shift + drag on a signal lane: choose the section to repeat
    if (w?.out?.kind === 'signal' && e.shiftKey && view) { sweep = { from: x2u(e.offsetX / cv.clientWidth) }; setSweep(sweep.from, sweep.from); return }
    if (w?.out?.kind === 'signal') setTime(x2u(e.offsetX / cv.clientWidth))
    if (w) select(w.node)
  })
  cv.addEventListener('pointermove', e => {
    if (!drag) return
    if (sunDrag) {
      // right/left turns the sun around the form, up/down raises or lowers it
      sunDrag.az = ((sunDrag.az + (e.clientX - drag.x) * 0.5 + 540) % 360) - 180
      sunDrag.el = Math.max(-10, Math.min(90, sunDrag.el - (e.clientY - drag.y) * 0.3))
      sunDrag.moved = true
      drag = { x: e.clientX, y: e.clientY }
      ;(el as any).__sunPreview = { el: sunDrag.el, az: sunDrag.az }
      paintLane(el)
      return
    }
    const w = (el as any).__data
    if (sweep) { setSweep(sweep.from, x2u(e.offsetX / cv.clientWidth)); return }
    if (w?.out?.kind === 'signal') setTime(x2u(e.offsetX / cv.clientWidth))
    else if (w?.out?.kind === 'mesh') {
      const v = meshView.get(w.key) ?? { yaw: 0.6, pitch: 0.5 }
      v.yaw += (e.clientX - drag.x) * 0.01
      v.pitch = Math.max(-1.5, Math.min(1.5, v.pitch + (e.clientY - drag.y) * 0.01))
      meshView.set(w.key, v)
      drag = { x: e.clientX, y: e.clientY }
      paintLane(el)
    }
  })
  cv.addEventListener('wheel', e => {
    const w = (el as any).__data
    if (!e.ctrlKey || w?.out?.kind !== 'signal') return // plain wheel scrolls the page
    e.preventDefault()
    const u = x2u(e.offsetX / cv.clientWidth), f = e.deltaY < 0 ? 0.7 : 1 / 0.7, span = (win.b - win.a) * f
    setWindow(u - (u - win.a) * f, u - (u - win.a) * f + span)
  }, { passive: false })
  cv.addEventListener('dblclick', () => { if ((el as any).__data?.out?.kind === 'signal' && zoomed()) setWindow(0, 1) })
  cv.addEventListener('pointerup', () => {
    if (sunDrag) {
      const d = sunDrag; sunDrag = null; drag = null
      if (d.moved) {
        const r1 = (v: number) => Math.round(v * 10) / 10
        void commit('해 옮기기', [{ op: 'setParam', node: d.node, param: 'sun_elevation', value: r1(d.el) } as Op, { op: 'setParam', node: d.node, param: 'sun_azimuth', value: r1(d.az) } as Op])
          .finally(() => { (el as any).__sunPreview = null; paintLane(el) })
      }
      return
    }
    const w = (el as any).__data
    if (sweep) {
      sweep = null; drag = null
      if (loopRange()) { if (loopOn) { armLoop(); setLoopOn(true) } else { setLoopOn(true); if (audio) armLoop(); else toast('소리를 켜면 이 구간을 반복합니다') } }
      return
    }
    if (drag && w?.out?.kind === 'signal') seekAudio(t01) // with the sound on, listen from where the playhead was put
    drag = null
  })
}

let sweep: { from: number } | null = null
/** Write a dragged section (fractions of the piece) into the repeat fields (0.1 s steps). */
function setSweep(u0: number, u1: number) {
  if (!view) return
  const d = view.content.clock.duration_s, a = Math.max(0, Math.min(u0, u1)) * d, b = Math.min(1, Math.max(u0, u1)) * d
  ;($('loop-a') as HTMLInputElement).value = (Math.floor(a * 10) / 10).toFixed(1)
  ;($('loop-b') as HTMLInputElement).value = (Math.ceil(b * 10) / 10).toFixed(1)
  updateExportLink()
  for (const el of document.querySelectorAll<HTMLElement>('.lane')) if ((el as any).__data?.out?.kind === 'signal') paintLane(el)
}

/** Output level (peak of the last ~0.1 s before clipping) in dBFS; red over 0 dBFS. */
function showLevel(peak: number) {
  const el = $('level'); el.hidden = false
  const db = peak > 0 ? 20 * Math.log10(peak) : -Infinity
  el.classList.toggle('over', peak > 1)
  ;(el.querySelector('.bar') as HTMLElement).style.setProperty('--lv', `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100)).toFixed(0)}%`)
  el.querySelector('.db')!.textContent = Number.isFinite(db) ? `${db.toFixed(1)} dBFS` : '−∞ dBFS'
}

/** Repeat a section [a, b) of the timeline while listening (device side; the work is unchanged). */
let loopOn = false
function loopRange(): [number, number] | null {
  const a = Number(($('loop-a') as HTMLInputElement).value), b = Number(($('loop-b') as HTMLInputElement).value)
  const d = view?.content.clock.duration_s ?? 0
  return Number.isFinite(a) && Number.isFinite(b) && b > a && a >= 0 && a < d ? [a, Math.min(b, d)] : null
}
function armLoop() {
  const plan = soundingPlan()
  if (!audio || !plan || !loopOn) return
  const r = loopRange()
  if (!r) { toast('반복 구간이 비었습니다(끝이 시작보다 커야 합니다)', true); setLoopOn(false); return }
  // the section's start state is computed off the audio thread; the worklet runs it itself if that fails
  prepareAt(plan, r[0], state => {
    if (!audio || !loopOn || soundingPlan() !== plan) return
    const now = loopRange()
    if (!now || now[0] !== r[0] || now[1] !== r[1]) return // the section changed meanwhile: that arming wins
    audio.node.port.postMessage({ type: 'loop', plan, a_s: r[0], b_s: r[1], ...(state ? { state } : {}) })
  }, 'loop')
}

/**
 * Off-thread fast-forward (seek-worker.js): a graph of `plan` runs at full speed to `at_s` and its state
 * comes back. One request per purpose at a time (a newer jump replaces an older one). `done(null)` when
 * the worker is not available or failed: the caller sends the plain message and the worklet runs it.
 */
let seekWorker: Worker | null = null, seekWorkerBroken = false
const prepWant: Record<string, number> = {}
let prepId = 0
const prepDone = new Map<number, { purpose: string; done: (state: unknown | null) => void }>()
function getSeekWorker(): Worker | null {
  if (!seekWorker && !seekWorkerBroken) {
    try {
      seekWorker = new Worker('seek-worker.js')
      seekWorker.onmessage = e => {
        const r = e.data, w = prepDone.get(r.id)
        if (!w) return
        prepDone.delete(r.id)
        if (prepWant[w.purpose] !== r.id) return // superseded
        if (r.error) console.warn('seek worker:', r.error)
        w.done(r.error ? null : r.state)
      }
      seekWorker.onerror = () => { seekWorkerBroken = true; seekWorker = null; for (const [, w] of prepDone) w.done(null); prepDone.clear() }
    } catch { seekWorkerBroken = true }
  }
  return seekWorker
}
/**
 * A long piece: let the worker run through the sounding plan in the background (half a core at most),
 * keeping checkpoints, so a later jump anywhere is quick. Waits for edits to settle (1 s).
 */
let warmTimer: ReturnType<typeof setTimeout> | null = null
function warmSeek(plan: RtPlan | null) {
  if (warmTimer) clearTimeout(warmTimer)
  if (!plan || plan.duration_s < 20) return
  warmTimer = setTimeout(() => { warmTimer = null; if (audio && soundingPlan() === plan) getSeekWorker()?.postMessage({ warm: plan }) }, 1000)
}
/**
 * A jump's start state, off the audio thread: first the host (its Rust engine runs the plan it served,
 * several times faster than the browser), else this page's seek worker. A later request for the same
 * purpose supersedes an earlier one.
 */
let hostSeek: 'unknown' | 'yes' | 'no' = 'unknown'
let lastSeekEngine = ''
function prepareAt(plan: RtPlan, at_s: number, done: (state: unknown | null) => void, purpose: string) {
  const id = ++prepId
  prepWant[purpose] = id
  const viaWorker = () => {
    if (prepWant[purpose] !== id) return
    getSeekWorker()
    if (!seekWorker) return done(null)
    lastSeekEngine = 'worker'; (window as any).__seekEngine = 'worker'
    prepDone.set(id, { purpose, done })
    seekWorker.postMessage({ id, plan, at_s })
  }
  const pid = (plan as any).id
  if (typeof pid !== 'string' || hostSeek === 'no') return viaWorker()
  fetch('/api/seek-state', { method: 'POST', headers: { 'content-type': 'application/json', 'x-renat-human': '1' }, body: JSON.stringify({ id: pid, at_s }) })
    .then(async r => {
      if (r.status === 503) hostSeek = 'no'
      if (!r.ok) return viaWorker()
      const j = await r.json()
      hostSeek = 'yes'; lastSeekEngine = 'rust'; (window as any).__seekEngine = 'rust'
      if (prepWant[purpose] === id) done(j.state)
    }, viaWorker)
}
/** The WAV link takes the repeated section when repeat is on, else the whole piece. */
function updateExportLink() {
  const a = $('export') as HTMLAnchorElement, r = loopOn ? loopRange() : null
  a.href = r ? `/api/export.wav?from=${r[0]}&to=${r[1]}` : '/api/export.wav'
  a.title = r ? `반복 구간 ${r[0]}–${r[1]} s의 소리를 WAV(32비트 float)로 받습니다` : '지금 작품의 소리 전체를 WAV(32비트 float)로 받습니다'
  a.textContent = r ? '구간 WAV' : 'WAV'
}
function setLoopOn(on: boolean) {
  loopOn = on
  updateExportLink()
  const b = $('loop-toggle'); b.setAttribute('aria-pressed', String(on)); b.textContent = on ? '구간 반복 중' : '구간 반복'
  for (const el of document.querySelectorAll<HTMLElement>('.lane')) if ((el as any).__data?.out?.kind === 'signal') paintLane(el)
}
$('loop-toggle').onclick = () => {
  if (!view) return
  const ia = $('loop-a') as HTMLInputElement, ib = $('loop-b') as HTMLInputElement
  if (!loopOn && ia.value === '' && ib.value === '') { const t = t01 * view.content.clock.duration_s; ia.value = t.toFixed(1); ib.value = Math.min(view.content.clock.duration_s, t + 2).toFixed(1) }
  setLoopOn(!loopOn)
  if (!audio) { if (loopOn) toast('소리를 켜면 이 구간을 반복합니다'); return }
  if (loopOn) armLoop(); else audio.node.port.postMessage({ type: 'loop', off: true })
}
for (const id of ['loop-a', 'loop-b']) $(id).addEventListener('change', () => { if (loopOn) { armLoop(); setLoopOn(true) } else updateExportLink() })

/** With the sound on: jump the audio to this position (exactly what playback from the start plays there). */
let seekingAudio = false
function seekAudio(u: number, plan = soundingPlan()) {
  if (!audio || !plan || !view) return
  seekingAudio = true; seekPlan = plan
  const at_s = u * view.content.clock.duration_s
  toast(`${at_s.toFixed(2)} s로 가는 중…`)
  prepareAt(plan, at_s, state => {
    if (!audio) return
    // the sounding plan changed while the worker ran (an edit, a version to hear): jump with that one
    if (soundingPlan() !== plan) return seekAudio(u)
    audio.node.port.postMessage({ type: 'seek', plan, at_s, ...(state ? { state } : {}) })
  }, 'seek')
}

function setTime(u: number) {
  t01 = Math.max(0, Math.min(1, u))
  $('time-wrap').style.setProperty('--playhead', (100 * t01) + '%')
  ;($('time') as HTMLInputElement).value = String(Math.round(t01 * 1000))
  if (view) $('clock').textContent = `${(t01 * view.content.clock.duration_s).toFixed(2)} / ${view.content.clock.duration_s} s`
  for (const el of document.querySelectorAll<HTMLElement>('.lane')) if ((el as any).__data?.out?.kind === 'signal') paintLane(el)
  paintMeshViews()
  paintArcHead()
}

/**
 * The arc of the work: every value that changes over the timeline (its time ranges) as one thin row on the
 * same time axis, so the shape of the whole piece — builds, drops, sections — is seen at once and across
 * media (a filter, a pan, a view control in one place). A row shows the value's actual course
 * (regionValueAt, the rule the engine uses), scaled to its own range. Clicking a row moves the playhead
 * there and opens that value's curve in the inspector. Read-only: editing stays in the curve.
 */
function drawArc() {
  const box = $('arc'), rows = box.querySelector('.arc-rows')!
  if (!view) { box.hidden = true; return }
  const c = view.content, dur = c.clock.duration_s || 1, rate = c.clock.rate_hz
  const items: { node: string; param: string; regs: any[]; base: number }[] = []
  for (const [id, n] of Object.entries(c.nodes)) for (const [param, regs] of Object.entries(n.regions ?? {})) {
    if (!(regs as any[]).length) continue
    const ctl = view.surfaces[id]?.controls.find(x => x.id === param)
    items.push({ node: id, param, regs: regs as any[], base: Number(ctl?.value ?? (n.params as any)[param] ?? 0) })
  }
  box.hidden = !items.length
  rows.innerHTML = ''
  for (const it of items) {
    const row = document.createElement('button')
    row.className = 'arc-row'
    const name = view.content.nodes[it.node]?.label || it.node
    row.setAttribute('aria-label', `${name} ${it.param}: 이 값의 곡선 열기`)
    const lab = document.createElement('span'); lab.className = 'arc-label'; lab.textContent = `${name} · ${it.param}`
    const cv = document.createElement('canvas'); cv.height = 22
    row.append(lab, cv)
    row.onclick = e => {
      const b = cv.getBoundingClientRect(), u = e.clientX >= b.left && e.clientX <= b.right ? (e.clientX - b.left) / b.width : null
      curvesOpen.add(`${it.node}\n${it.param}`)
      select(it.node)
      if (u !== null) { setTime(u); seekAudio(u * dur) }
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`#inspector [data-param="${CSS.escape(it.param)}"] canvas.curve`)?.scrollIntoView({ block: 'nearest' }))
    }
    rows.append(row)
    requestAnimationFrame(() => {
      const w = Math.max(100, Math.round(cv.clientWidth || 300)); cv.width = w
      const g = cv.getContext('2d')!, css = getComputedStyle(document.documentElement), N = Math.min(w, 400)
      const vals = Array.from({ length: N + 1 }, (_, i) => regionValueAt(it.regs, it.base, (i / N) * dur * 0.999999, rate))
      let lo = Math.min(...vals), hi = Math.max(...vals); if (hi - lo < 1e-12) { lo -= 1; hi += 1 }
      g.fillStyle = css.getPropertyValue('--human') || '#6cf'; g.globalAlpha = 0.15
      for (const r of it.regs) g.fillRect((r.from_s / dur) * w, 0, ((r.to_s - r.from_s) / dur) * w, 22)
      g.globalAlpha = 1; g.strokeStyle = css.getPropertyValue('--human') || '#6cf'; g.lineWidth = 1.5; g.beginPath()
      vals.forEach((v, i) => { const x = (i / N) * w, y = 19 - ((v - lo) / (hi - lo)) * 16; i ? g.lineTo(x, y) : g.moveTo(x, y) })
      g.stroke()
    })
  }
  paintArcHead()
}
function paintArcHead() {
  const box = $('arc')
  if (box.hidden) return
  box.style.setProperty('--at', String(t01))
}

function fit(cv: HTMLCanvasElement) {
  const dpr = window.devicePixelRatio || 1
  const w = Math.max(10, cv.clientWidth), h = Math.max(10, cv.clientHeight)
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr) }
  const g = cv.getContext('2d')!
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
  g.clearRect(0, 0, w, h)
  return { g, w, h }
}

const css = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim()
/** A token colour with an alpha, for a canvas. The tokens are OKLCH since V2-IMPL-106: appending a hex alpha ("…55")
 *  made an invalid colour, which a canvas silently ignores (the wave fills turned black). */
function withAlpha(c: string, a: number): string {
  const m = /^(oklch|oklab|rgb|hsl)\((.*)\)$/i.exec(c)
  if (m) return `${m[1]}(${m[2]!.split('/')[0]!.trim()} / ${a})`
  if (/^#[0-9a-f]{6}$/i.test(c)) return c + Math.round(a * 255).toString(16).padStart(2, '0')
  return c
}

// ---------------------------------------------------------------- live mesh views (mesh_view nodes)
const VIEW_KEYS = ['turn', 'scale', 'swell', 'hue', 's1', 's2', 's3', 's4', 'sun_elevation', 'sun_azimuth', 'orbit', 'tilt', 'aim', 'zoom'] as const
type ViewCtl = Record<(typeof VIEW_KEYS)[number], number>
const isMeshView = (node: string) => view?.surfaces[node]?.module.id === 'renat.prim.mesh_view'
/** A mesh_view's shape expression, if it moves the mesh (mesh_view ≥ 0.1.1; "p" = unchanged). */
function shapeOf(node: string): string | null {
  const c = view?.surfaces[node]?.controls.find(x => x.id === 'shape'), v = typeof c?.value === 'string' ? c.value.trim() : ''
  return v && v !== 'p' ? v : null
}
/** A mesh_view's colour expression (mesh_view ≥ 0.1.2; "" = the hue). */
function stringControl(node: string, id: string): string | null {
  const c = view?.surfaces[node]?.controls.find(x => x.id === id), v = typeof c?.value === 'string' ? c.value.trim() : ''
  return v || null
}
function colourOf(node: string): string | null {
  const c = view?.surfaces[node]?.controls.find(x => x.id === 'colour'), v = typeof c?.value === 'string' ? c.value.trim() : ''
  return v || null
}
/** A mesh_view's light expression (mesh_view ≥ 0.1.5; "" = the fixed light). */
function lightOf(node: string): string | null {
  const c = view?.surfaces[node]?.controls.find(x => x.id === 'light'), v = typeof c?.value === 'string' ? c.value.trim() : ''
  return v || null
}
/** A mesh_view's motion (force field, mesh_view ≥ 0.1.3; "" = still) and its stepping. */
function motionOf(node: string): { src: string; hz: number; damping: number; solid: string; bounce: number; moving: boolean; friction: number; spacing: number; rev: number; pieces: boolean } | null {
  const ctl = (k: string) => view?.surfaces[node]?.controls.find(x => x.id === k)?.value
  let v = typeof ctl('motion') === 'string' ? (ctl('motion') as string).trim() : ''
  // the world's field (0.1.40), added to the view's own motion (and to every joined thing's, by the engine)
  const wf = typeof ctl('world_field') === 'string' ? (ctl('world_field') as string).trim() : ''
  if (wf) v = v ? `(${v}) + (${wf})` : wf
  // one world of things (0.1.35): a view whose joined views move as bodies moves as their world (poses), even if its
  // own form stays still
  const parts = (render?.nodes[node]?.outputs?.['shown'] as { parts?: { body?: { bodies: string; motion: string } }[] } | undefined)?.parts
  const world = !!parts && parts.length > 1 && parts.some(q => (!!q.body?.motion.trim() || !!wf) && (q.body?.bodies === 'pieces' || q.body?.bodies === 'whole' || q.body?.bodies === 'soft'))
  if (world && !v) v = 'vec3(0.0, 0.0, 0.0)'
  // 0.1.6: a solid the points collide with (older pins have none)
  const solid = typeof ctl('solid') === 'string' ? (ctl('solid') as string).trim() : ''
  const mod = view?.content.modules[view?.content.nodes[node]?.module ?? '']
  return v ? { src: v, hz: Math.max(1, Math.round(Number(ctl('motion_hz') ?? 60))), damping: Math.max(0, Number(ctl('damping') ?? 0.5)), solid, bounce: Math.min(1, Math.max(0, Number(ctl('bounce') ?? 0.5))), moving: !!mod && motionFlagsOfPin(mod).moving, friction: Math.min(1, Math.max(0, Number(ctl('friction') ?? 0))), spacing: Math.max(0, Number(ctl('spacing') ?? 0)), rev: mod ? motionFlagsOfPin(mod).rev : 0, pieces: world || ctl('bodies') === 'pieces' || ctl('bodies') === 'soft' || ctl('bodies') === 'whole' || ctl('bodies') === 'field' } : null
}
/**
 * A world's deformation as one WGSL kernel (mesh_view 0.1.35): `field_at(i, …)` gives vertex i the `shape` of the
 * view whose part it is in (the view's own `field` outside every joined part); the noise helper once. Without
 * joined views with a shape: the view's own field as it is.
 */
function worldShape(node: string, m: { parts?: { at: number[]; from: number; count: number }[] }, own: string, ready: () => void): string {
  const parts = m.parts
  if (!parts || parts.length < 2) return own
  const fns: string[] = [], branches: string[] = []
  let helper = own.includes('fn rn_hash') ? own.slice(0, own.indexOf('fn field(')) : ''
  parts.slice(1).forEach((q, k) => {
    const nid = nodeAtPath(node, q.at), src = nid && isMeshView(nid) ? shapeOf(nid) : null
    if (!src) return
    const name = `field_p${k + 1}`, f = fieldFor(src, ready, name)
    if (!f || !('wgsl' in f)) return
    const at = f.wgsl.indexOf(`fn ${name}(`)
    if (at > 0 && !helper) helper = f.wgsl.slice(0, at)
    fns.push(f.wgsl.slice(Math.max(0, at)))
    branches.push(`  if (i >= ${q.from}u && i < ${q.from + q.count}u) { return ${name}(p, n, t, s); }`)
  })
  if (!fns.length) return own
  const base = own ? own.slice(own.indexOf('fn field(')) : 'fn field(p: vec3f, n: vec3f, t: f32, s: vec4f) -> vec3f { return p; }'
  // the view's own form: its own field; a joined part without a shape: as it is
  const ownRange = `  if (i >= ${parts[0]!.count}u) { return p; }`
  return `${helper}${base}\n${fns.join('\n')}\nfn field_at(i: u32, p: vec3f, n: vec3f, t: f32, s: vec4f) -> vec3f {\n${branches.join('\n')}\n${ownRange}\n  return field(p, n, t, s);\n}`
}
/** the view joined to `node` along a world's path of `with` numbers (0.1.35: [2, 1] = with2's with1), or null */
function nodeAtPath(node: string, at: number[]): string | null {
  let cur: string | null = node
  for (const k of at) {
    const e = Object.values(view?.content.edges ?? {}).find(x => x.to.node === cur && x.to.port === `with${k}`)
    cur = e ? e.from.node : null
    if (!cur) return null
  }
  return cur
}
/** s1..s4 of a mesh_view at time t from the batch result (what the realtime path plays): the motion's input per step. */
function batchSignalsAt(node: string, t: number, out: Float32Array, at: number) {
  const outs = render?.nodes[node]?.outputs, dur = view?.content.clock.duration_s || 1
  ;(['s1', 's2', 's3', 's4'] as const).forEach((k, j) => {
    const base = Number(view?.surfaces[node]?.controls.find(x => x.id === k)?.value ?? 0)
    const sg = outs?.[`${k}_now`] as SignalOut | undefined
    out[at + j] = sg?.kind === 'signal' && sg.lo.length ? (() => { const i = Math.min(sg.lo.length - 1, Math.max(0, Math.round((t / dur) * (sg.lo.length - 1)))); return (sg.lo[i]! + sg.hi[i]!) / 2 })() : base
  })
}
/**
 * Step a lane's motion up to the playhead: from rest at step 0, forward only (a jump back starts again),
 * the signal values per step from the batch result, so the points at time t do not depend on how the
 * playhead got there. Runs on the GPU (kernel from the Rust engine); paints again when done.
 */
function stepLaneMotion(el: HTMLElement, st: MeshRenderer, node: string, kernel: string, m: { hz: number; damping: number }, meshRef: unknown) {
  const key = `${kernel}\n${m.hz}\n${m.damping}`
  const ms = ((el as any).__motion ??= { key: '', mesh: null, step: 0, busy: false, exact: null }) as { key: string; mesh: unknown; step: number; busy: boolean; exact: Float32Array | null }
  if (ms.busy) return
  if (ms.key !== key || ms.mesh !== meshRef) { st.resetMotion(); ms.key = key; ms.mesh = meshRef; ms.step = 0; ms.exact = null }
  const target = Math.floor(viewTime() * m.hz + 1e-9)
  if (target < ms.step) { st.resetMotion(); ms.step = 0 }
  // the exact s1..s4 per step from the host (the same the engine's collisions step with); until they arrive,
  // the signal lanes' values (then the motion starts again with the exact ones)
  const exact = exactSignals(node, m.hz)
  if (exact && ms.exact !== exact) { if (!ms.exact && ms.step > 0) { st.resetMotion(); ms.step = 0 } ms.exact = exact }
  if (target === ms.step) return
  const n = target - ms.step, sig = new Float32Array(n * 4)
  for (let k = 0; k < n; k++) {
    const i = ms.step + k
    if (exact && (i + 1) * 4 <= exact.length) sig.set(exact.subarray(i * 4, i * 4 + 4), k * 4)
    else batchSignalsAt(node, i / m.hz, sig, k * 4)
  }
  // the step before the first (a moving solid's speed): the same source, or the first step's own values at step 0
  const prev = new Float32Array(4)
  if (ms.step === 0) prev.set(sig.subarray(0, 4))
  else if (exact && ms.step * 4 <= exact.length) prev.set(exact.subarray((ms.step - 1) * 4, ms.step * 4))
  else batchSignalsAt(node, (ms.step - 1) / m.hz, prev, 0)
  ms.busy = true
  const from = ms.step
  st.stepMotion(kernel, from, sig, Math.fround(1 / m.hz), Math.fround(Math.exp(-m.damping / m.hz)), prev)
    .then(() => { if (ms.key === key && ms.mesh === meshRef) ms.step = from + n }, () => {})
    .finally(() => { ms.busy = false; paintLane(el) })
}
/** a view's rigid pieces per step (/api/motion-poses), per render */
interface RigidPoses { hz: number; bodies: number; steps: number; owner: Uint32Array; origin: Float32Array; poses: Float32Array; field: { height: number; normals: Float32Array; state: Float32Array } | null; still: Float32Array; planes: Float32Array | null; solidPoses: Float32Array | null; solidMesh: { vertices: Float32Array; faces: Uint32Array } | null; floor: number[] | null }
const rigidPosesBy = new Map<string, RigidPoses | 'pending' | 'none'>()
function rigidPoses(node: string): RigidPoses | null {
  if (!render) return null
  const key = `${render.hash}\n${node}`, have = rigidPosesBy.get(key)
  if (have === 'pending' || have === 'none') return null
  if (have) return have
  rigidPosesBy.set(key, 'pending')
  if (rigidPosesBy.size > 8) rigidPosesBy.delete(rigidPosesBy.keys().next().value!)
  fetch(`/api/motion-poses?node=${encodeURIComponent(node)}`).then(async r => {
    if (!r.ok) { rigidPosesBy.set(key, 'none'); return }
    const hb = Number(r.headers.get('x-head-bytes')), buf = await r.arrayBuffer()
    const h = JSON.parse(new TextDecoder().decode(buf.slice(0, hb))) as { hz: number; bodies: number; steps: number; owner: number[]; origin: number[]; field?: { height: number; normals: number[] }; planes?: number[]; solid_poses?: number[]; solid_mesh?: { vertices: number[]; faces: number[] }; floor?: number[] }
    // the pose at rest (step 0): each piece at its origin, not turned
    const still = new Float32Array(h.field ? 0 : h.bodies * 7)
    if (!h.field) for (let b = 0; b < h.bodies; b++) { still.set(h.origin.slice(b * 3, b * 3 + 3), b * 7); still[b * 7 + 6] = 1 }
    rigidPosesBy.set(key, { hz: h.hz, bodies: h.bodies, steps: h.steps, owner: Uint32Array.from(h.owner), origin: Float32Array.from(h.origin), poses: h.field ? new Float32Array(0) : new Float32Array(buf.slice(hb)), field: h.field ? { height: h.field.height, normals: Float32Array.from(h.field.normals), state: new Float32Array(buf.slice(hb)) } : null, still, planes: h.planes ? Float32Array.from(h.planes) : null, solidPoses: h.solid_poses ? Float32Array.from(h.solid_poses) : null, solidMesh: h.solid_mesh ? { vertices: Float32Array.from(h.solid_mesh.vertices), faces: Uint32Array.from(h.solid_mesh.faces) } : null, floor: h.floor ?? null })
    paintMeshViews()
  }, () => rigidPosesBy.delete(key))
  return null
}
/**
 * Rigid pieces (bodies: pieces) at the playhead: the pose of each piece at this step from the host's run (the
 * same run, with the same signals, as the sound's collisions), written into the motion state on the GPU. No
 * stepping here: any step is one look-up, so a jump costs nothing and a film frame is exact.
 */
function poseLaneMotion(el: HTMLElement, st: MeshRenderer, node: string, hz: number, meshRef: unknown) {
  const ms = ((el as any).__motion ??= { key: '', mesh: null, step: 0, busy: false, exact: null }) as { key: string; mesh: unknown; step: number; busy: boolean; exact: Float32Array | null; poses?: RigidPoses }
  // the step at the poses' own rate (rigid pieces: every motion step; soft forms: a 30th of a second)
  const P = rigidPoses(node), want = Math.floor(viewTime() * (P?.hz ?? hz) + 1e-9)
  // until the poses come the form waits at rest (a film frame waits too: the step is not yet the frame's)
  if (!P) { if (ms.key !== 'pieces-pending') { st.resetMotion(); ms.key = 'pieces-pending'; ms.mesh = meshRef } ms.step = -1; return }
  if (ms.key === 'pieces' && ms.poses === P && ms.mesh === meshRef && ms.step === want) return
  const k = Math.min(P.steps, want), B = P.bodies * 7
  if (P.field) {
    // a field living on the form: its state now and a frame before (from the first frame on: the form shows the
    // field's start, not a bare rest) — one pass makes the form and keeps the state for the colour and light laws
    const F = P.bodies * 3, a = Math.max(1, k), S = P.field.state
    ;(el as any).__fieldr = st.fieldMotion(P.field.normals, P.field.height, S.subarray((a - 1) * F, a * F), S.subarray(Math.max(0, a - 2) * F, Math.max(1, a - 1) * F), P.hz)
    ;(el as any).__plane = P.floor; (el as any).__solid = null
    ms.key = 'pieces'; ms.poses = P; ms.mesh = meshRef; ms.step = want; (ms as any).hz = P.hz
    return
  }
  ;(el as any).__fieldr = null
  if (k === 0) st.resetMotion()
  else st.poseMotion(P.owner, P.origin, P.poses.subarray((k - 1) * B, k * B), k >= 2 ? P.poses.subarray((k - 2) * B, (k - 1) * B) : P.still, P.hz)
  // a moving solid: its plane at this step, for the studio's floor (it tips and rises with what it carries)
  ;(el as any).__plane = P.planes && k > 0 ? Array.from(P.planes.subarray((k - 1) * 4, k * 4)) : P.floor  // (a still floor under a shape: min(shape, plane), 0.1.28 soft forms)
  // a solid that is a surface: drawn, where it is at this step if it moves
  ;(el as any).__solid = P.solidMesh ? { mesh: P.solidMesh, pose: P.solidPoses && k > 0 ? Array.from(P.solidPoses.subarray((k - 1) * 7, k * 7)) : null } : null
  ms.key = 'pieces'; ms.poses = P; ms.mesh = meshRef; ms.step = want; (ms as any).hz = P.hz
}
/** field_mesh forms by time (/api/field-mesh), per render; fields that do not read t are remembered as still */
const timedMeshes = new Map<string, MeshOut | 'pending'>(), stillFields = new Set<string>()
/** forms per second of a field that reads t: 24 while playing; a film asks for its frames' (and shutter's) own times */
let fieldQuantum = 24
/** true while the form of this view's field at the playhead has been asked for and not yet come (a film frame waits) */
function timedMeshPending(viewNode: string): boolean {
  if (!view || !render) return false
  const e = Object.values(view.content.edges).find(x => x.to.node === viewNode && x.to.port === 'mesh')
  if (!e) return false
  const still = `${render.hash}\n${e.from.node}`
  if (stillFields.has(still)) return false
  return timedMeshes.get(`${still}\n${Math.round(viewTime() * fieldQuantum) / fieldQuantum}`) === 'pending'
}
function timedFieldMesh(viewNode: string, ready: () => void): MeshOut | null {
  if (!view || !render) return null
  const e = Object.values(view.content.edges).find(x => x.to.node === viewNode && x.to.port === 'mesh')
  const src = e ? view.content.nodes[e.from.node] : undefined, mod = src ? view.content.modules[src.module] : undefined
  if (!e || !mod || mod.id !== 'renat.prim.field_mesh') return null
  const [a, b, c] = mod.version.split('.').map(Number)
  if (!(a! > 0 || b! > 1 || (b === 1 && c! >= 2))) return null
  const still = `${render.hash}\n${e.from.node}`
  if (stillFields.has(still)) return null
  const q = fieldQuantum, tq = Math.round(viewTime() * q) / q, key = `${still}\n${tq}`, have = timedMeshes.get(key)
  if (have && have !== 'pending') return have
  // until it arrives: the nearest form already here
  let near: MeshOut | null = null, best = Infinity
  for (const [k, v] of timedMeshes) if (v !== 'pending' && k.startsWith(still + '\n')) { const d = Math.abs(Number(k.slice(still.length + 1)) - tq); if (d < best) { best = d; near = v } }
  if (!have) {
    timedMeshes.set(key, 'pending')
    if (timedMeshes.size > 96) timedMeshes.delete(timedMeshes.keys().next().value!)
    api(`/api/field-mesh?node=${encodeURIComponent(e.from.node)}&t=${tq}`).then((r: any) => {
      if (!r.ok) { timedMeshes.delete(key); return }
      if (!r.uses_time) { stillFields.add(still); timedMeshes.delete(key); return }
      const vertices: number[][] = [], faces: number[][] = []
      for (let i = 0; i < r.vertices.length; i += 3) vertices.push([r.vertices[i], r.vertices[i + 1], r.vertices[i + 2]])
      for (let i = 0; i < r.faces.length; i += 3) faces.push([r.faces[i], r.faces[i + 1], r.faces[i + 2]])
      timedMeshes.set(key, { kind: 'mesh', vertices, faces } as unknown as MeshOut); ready()
    }, () => timedMeshes.delete(key))
  }
  return near
}
/** a view's exact s1..s4 per motion step, per render (/api/motion-signals) */
const exactSig = new Map<string, Float32Array | 'pending'>()
function exactSignals(node: string, hz: number): Float32Array | null {
  const key = `${render?.hash ?? ''}\n${node}\n${hz}`, have = exactSig.get(key)
  if (have === 'pending') return null
  if (have) return have
  if (!render) return null
  exactSig.set(key, 'pending')
  if (exactSig.size > 16) exactSig.delete(exactSig.keys().next().value!)
  fetch(`/api/motion-signals?node=${encodeURIComponent(node)}&hz=${hz}`).then(r => r.ok ? r.arrayBuffer() : Promise.reject(r.status))
    .then(b => { exactSig.set(key, new Float32Array(b)); paintMeshViews() }, () => exactSig.delete(key))
  return null
}
/** Compiled shapes and colours (the host's Rust engine turns the expression into WGSL), by name and text. */
const fields = new Map<string, { wgsl: string } | { error: string } | 'pending'>()
function fieldFor(src: string, ready: () => void, name: string = 'field', extra = ''): { wgsl: string } | { error: string } | null {
  const key = `${name}\n${src}\n${extra}`, have = fields.get(key)
  if (have === 'pending') return null
  if (have) return have
  fields.set(key, 'pending')
  api(`/api/field?src=${encodeURIComponent(src)}${name !== 'field' ? `&name=${name}` : ''}${extra}`).then((r: any) => { fields.set(key, r.ok ? { wgsl: r.wgsl } : { error: r.at !== undefined ? `${r.in === 'solid' ? '고체 식 ' : ''}${r.at + 1}번째 글자: ${r.error}` : r.error }); ready() },
    () => { fields.set(key, { error: '호스트에 닿지 않음' }); ready() })
  return null
}
/** The time a shape sees: the playhead (with the sound on it follows what is heard). */
function viewTime(): number { return t01 * (view?.content.clock.duration_s ?? 0) }

/**
 * A parameter's value at time t under its time ranges (the rule of paramBreaks in src/core/contract.ts:
 * ranges cover [from, to), later ones win, a ramp steps at the work's control rate with its curve).
 */
function regionValueAt(regs: { from_s: number; to_s: number; mode: string; amount: number; to?: number; curve?: string }[], base: number, t: number, ctlRate: number): number {
  let v = base
  for (const r of regs) {
    if (t < r.from_s - 1e-12 || t >= r.to_s - 1e-12) continue
    if (r.mode === 'ramp') {
      const tc = Math.floor(t * ctlRate + 1e-9) / ctlRate, u = Math.min(1, Math.max(0, (tc - r.from_s) / (r.to_s - r.from_s))), b = r.to ?? r.amount
      v = r.curve === 'exp' ? r.amount * Math.pow(b / r.amount, u) : r.curve === 'smooth' ? r.amount + (b - r.amount) * (u * u * (3 - 2 * u)) : r.amount + (b - r.amount) * u
    } else v = r.mode === 'set' ? r.amount : r.mode === 'mul' ? v * r.amount : v + r.amount
  }
  return v
}

/**
 * Current view controls of a mesh_view node. With sound on: its parameters + the live values of its
 * connected inputs read from the audio thread (taps). Otherwise: the batch result at the playhead.
 */
/** the hand's pitch with the work's tilt (mesh_view ≥ 0.1.23, degrees), kept short of straight up or down */
function camPitch(pitch: number, tilt: number): number { return Math.max(-1.45, Math.min(1.45, pitch + (tilt * Math.PI) / 180)) }
function viewControls(node: string): ViewCtl {
  const ctl = { turn: 0, scale: 1, swell: 0, hue: 0.47, s1: 0, s2: 0, s3: 0, s4: 0, sun_elevation: 35, sun_azimuth: -40, orbit: 0, tilt: 0, aim: 0, zoom: 1 }
  const surf = view?.surfaces[node]
  for (const k of VIEW_KEYS) { const c = surf?.controls.find(x => x.id === k); if (c && typeof c.value === 'number') ctl[k] = c.value }
  if (audio && live.values && live.taps.some(tp => tp.view === node)) {
    // a control with time ranges: its value at the heard moment (as the batch view values have it), then the live input
    const regs = view?.content.nodes[node]?.regions, rate = view?.content.clock.rate_hz ?? 100
    for (const k of VIEW_KEYS) if (regs?.[k]?.length) ctl[k] = regionValueAt(regs[k] as any, ctl[k], viewTime(), rate)
    live.taps.forEach((tp, i) => { if (tp.view === node && (VIEW_KEYS as readonly string[]).includes(tp.input)) ctl[tp.input as keyof ViewCtl] += live.cur[i] ?? 0 })
    return ctl
  }
  const outs = render?.nodes[node]?.outputs
  for (const k of VIEW_KEYS) {
    const s = outs?.[`${k}_now`] as SignalOut | undefined
    if (s?.kind === 'signal' && s.lo.length) { const i = Math.min(s.lo.length - 1, Math.round(t01 * (s.lo.length - 1))); ctl[k] = (s.lo[i]! + s.hi[i]!) / 2 }
    else {
      // a view pinned before its value became a signal (the sun before mesh_view 0.1.18): its time ranges as they are
      const regs = view?.content.nodes[node]?.regions?.[k]
      if (regs?.length) ctl[k] = regionValueAt(regs as any, ctl[k], viewTime(), view?.content.clock.rate_hz ?? 100)
    }
  }
  return ctl
}

function paintMeshViews() {
  for (const el of document.querySelectorAll<HTMLElement>('.lane.mesh')) if (isMeshView((el as any).__data?.node)) paintLane(el)
}

/** The part of the piece the signal lanes show (fractions); Ctrl + wheel on a lane zooms, double-click shows all. */
let win = { a: 0, b: 1 }
const u2x = (u: number, W: number) => ((u - win.a) / (win.b - win.a)) * W
const x2u = (f: number) => win.a + f * (win.b - win.a)
const zoomed = () => win.a > 0 || win.b < 1
/** A lane's data for the current window: fetched in detail from the host; a coarse slice of the overview meanwhile. */
function laneData(el: HTMLElement, s: SignalOut, px: number): SignalOut {
  if (!zoomed()) return s
  const w = (el as any).__data, wk = `${win.a}:${win.b}:${px}:${view?.head.hash}`
  const z = (el as any).__zoom as { k: string; data: SignalOut | null } | undefined
  if (z?.k === wk && z.data) return z.data
  if (z?.k !== wk) {
    ;(el as any).__zoom = { k: wk, data: null }
    api(`/api/lane?node=${encodeURIComponent(w.node)}&port=${encodeURIComponent(w.port)}&from=${win.a}&to=${win.b}&points=${px}`).then(d => {
      const cur = (el as any).__zoom
      if (cur?.k === wk && d?.kind === 'signal') { cur.data = d; paintLane(el) }
    })
  }
  // meanwhile: the overview's buckets inside the window (coarse; the same object while the window stays)
  const c = (el as any).__coarse as { k: string; data: SignalOut } | undefined
  if (c?.k === wk) return c.data
  const n = s.lo.length, i0 = Math.max(0, Math.floor(win.a * n)), i1 = Math.min(n, Math.max(i0 + 2, Math.ceil(win.b * n)))
  const lo = s.lo.slice(i0, i1), hi = s.hi.slice(i0, i1)
  const data: SignalOut = { ...s, lo, hi, min: Math.min(...lo), max: Math.max(...hi) }
  ;(el as any).__coarse = { k: wk, data }
  return data
}
function setWindow(a: number, b: number) {
  const span = Math.max(1e-5, Math.min(1, b - a))
  a = Math.max(0, Math.min(1 - span, a)); win = { a, b: a + span }
  const z = $('zoom-info'); z.hidden = !zoomed()
  if (view) z.textContent = `확대 ×${(1 / span).toFixed(span > 0.1 ? 1 : 0)} · ${(win.a * view.content.clock.duration_s).toFixed(3)}–${(win.b * view.content.clock.duration_s).toFixed(3)} s · 더블클릭 또는 0 키로 전체`
  for (const el of document.querySelectorAll<HTMLElement>('.lane')) if ((el as any).__data?.out?.kind === 'signal') paintLane(el)
}

/**
 * A mesh lane in studio view: its own canvas over the plain one (which still takes the drags), the form as
 * gpu.ts deforms it this frame, drawn by Three.js. One frame at a time (a frame still drawing skips the next).
 */
function paintStudio(el: HTMLElement, st: MeshRenderer | null, m: MeshOut, yaw: number, pitch: number, tint?: number[], scale = 1, field?: FieldDraw) {
  const x = el as any
  if (!x.__studio) {
    const cv = document.createElement('canvas'); cv.className = 'studio-canvas'
    el.querySelector('canvas')!.after(cv)
    // on RENAT's GPU device when there is one: its compute's buffers are drawn as they are
    x.__studio = new StudioRenderer(cv, undefined, st?.gpuDevice)
    void (x.__studio as StudioRenderer).backend.then(b => { x.__studioBackend = b; paintLane(el) })
  }
  const sr = x.__studio as StudioRenderer
  const wd = (el as any).__data
  if (wd && isMeshView(wd.node)) {
    const look = studioLookOf(wd.node)
    // while the sun is being dragged, where the hand is (the work gets it on release)
    // the sun as the work has it at this moment (its time ranges and any signal moving it, 0.1.18: viewControls)
    const vc = viewControls(wd.node)
    look.sun_elevation = vc.sun_elevation; look.sun_azimuth = vc.sun_azimuth
    const pv = (el as any).__sunPreview as { el: number; az: number } | null
    if (pv) { look.sun_elevation = pv.el; look.sun_azimuth = pv.az }
    sr.setLook(look)
    { const vc = viewControls(wd.node); sr.setShot(vc.aim, vc.zoom) } // (time ranges move them)
    // the work's light: the room, or a sky whose one sun lights, reflects and stands behind the form (0.1.16)
    // (a film follows the sun to a quarter degree each frame; the live view rebuilds the sky only every degree)
    // These are set once the renderer is ready, after this paint has drawn: when they change, the view is painted once
    // more (a still view showed the look from before them — in the container, the default room and colour)
    const lookKey = JSON.stringify([look.aperture, look.focus, look.tone, look.gi, look.reflect, look.bloom > 0, look.godrays > 0, look.environment, look.clouds, look.haze])
    void sr.whenReady().then(() => {
      sr.setLens(look.aperture, look.focus, look.tone); sr.setGi(look.gi); sr.setReflect(look.reflect); sr.setFinish(look.bloom, look.vignette, look.film_grain); sr.setAir(look.fog, look.godrays, look.environment === 'sky')
      sr.setEnvironment(look.environment, look.sun_elevation, look.sun_azimuth, (el as any).__film ? 0.25 : 1, look.clouds, look.haze)
      if (x.__lookKey !== lookKey) { x.__lookKey = lookKey; paintLane(el) }
    })
    // a still plane the motion stands on (solid "p.z + c" or "p.z - c") is the floor drawn: one floor, not two
    const pl = /^\s*p\.z\s*([+-])\s*(\d+(?:\.\d+)?)\s*$/.exec(motionOf(wd.node)?.solid ?? '')
    // (grains are centred on their points: the floor drawn one grain lower, so they rest on it instead of sinking in)
    const gr = studioLookOf(wd.node).grain
    sr.setGround(pl ? (pl[1] === '+' ? -1 : 1) * Number(pl[2]) - gr : null)
    // a moving solid under rigid pieces: the floor where it is at this step (from the same run)
    sr.setGroundPlane((el as any).__plane ?? null)
    sr.setSolid((el as any).__solid ?? null)
    // surface laws (0.1.26): compiled by the engine, run per pixel; t and s1..s4 as the shape and colour see them
    const law = (id: string, name: 'surface' | 'bump') => { const src = stringControl(wd.node, id); if (!src) return null; const f = fieldFor(src, () => paintLane(el), name, name === 'bump' ? '&type=f' : ''); return f && 'wgsl' in f ? f.wgsl : null }
    const sv = new Float32Array(4); batchSignalsAt(wd.node, viewTime(), sv, 0)
    sr.setSurfaceTime(viewTime(), sv)
    sr.setSurface('form', law('surface', 'surface'), law('bump', 'bump'))
    sr.setSurface('solid', law('solid_surface', 'surface'), law('solid_bump', 'bump'))
    sr.setSurface('floor', law('floor_surface', 'surface'), law('floor_bump', 'bump'))
    sr.setEmission(law('emission', 'surface'))
    // one world of things (0.1.35): each joined view's part of the form drawn with that view's own matter, colour
    // (its hue, or its colour expression as a surface law) and surface laws, read from that node as it is now
    const parts = (m as unknown as { parts?: { at: number[]; from: number; count: number; faces_from: number; faces_count: number; body?: { motion: string } }[] }).parts
    // a world framed on its still things (the view's own form and joined views without a motion)
    sr.frameOn(parts && parts.length > 1 ? parts.filter((q, i) => i === 0 || !q.body?.motion.trim()).map(q => [q.from, q.count] as [number, number]) : null)
    if (parts && parts.length > 1) {
      const lawOf = (nid: string, id: string, name: 'surface' | 'bump') => { const src = stringControl(nid, id); if (!src) return null; const f = fieldFor(src, () => paintLane(el), name, name === 'bump' ? '&type=f' : ''); return f && 'wgsl' in f ? f.wgsl : null }
      sr.setParts(parts.slice(1).map(q => {
        const nid = nodeAtPath(wd.node, q.at)
        if (!nid || !isMeshView(nid)) return { faces_from: q.faces_from, faces_count: q.faces_count, from: q.from, count: q.count, look: {}, tint: tint ?? [0.5, 0.82, 0.78], colour: null, bump: null }
        const vc = viewControls(nid)
        return { faces_from: q.faces_from, faces_count: q.faces_count, from: q.from, count: q.count, look: studioLookOf(nid), tint: hueTint(vc.hue), colour: lawOf(nid, 'surface', 'surface') ?? lawOf(nid, 'colour', 'surface'), bump: lawOf(nid, 'bump', 'bump'), emission: lawOf(nid, 'emission', 'surface') }
      }))
    } else sr.setParts(null)
  }
  // over the plain canvas, at its size (the plain one keeps taking the drags)
  const plain = el.querySelector('canvas:not(.studio-canvas)') as HTMLCanvasElement, sc = el.querySelector('.studio-canvas') as HTMLCanvasElement
  sc.style.top = `${plain.offsetTop}px`; sc.style.left = `${plain.offsetLeft}px`; sc.style.width = `${plain.clientWidth}px`; sc.style.height = `${plain.clientHeight}px`
  if (x.__studioMesh !== m) { sr.setMesh(m.vertices, m.faces, m !== (el as any).__data?.out); x.__studioMesh = m }
  if (x.__studioBusy) { x.__studioAgain = true; return }
  x.__studioBusy = true
  const seq = x.__studioSeq = (x.__studioSeq ?? 0) + 1
  x.__studioArgs = [yaw, pitch, tint, scale]
  void (async () => {
    try {
      await sr.whenReady()
      const grain = wd && isMeshView(wd.node) ? studioLookOf(wd.node).grain : 0, ms = st?.motionBuffer() ?? null
      if (grain > 0 && ms && field?.motion) {
        // grains: the moving points straight from the motion's state (shared device), or read back (WebGL 2)
        if (sr.sharesDevice(st!.gpuDevice)) { sr.showGrains(grain, ms.count, ms.buf); x.__studioPath = 'GPU grains' }
        else { sr.showGrains(grain, ms.count, null); const stt = await st!.motionState(); if (stt) sr.setGrainsFrom(stt); x.__studioPath = 'readback grains' }
      } else if (field && st && sr.sharesDevice(st.gpuDevice)) {
        sr.hideGrains()
        // one device: the compute writes the deformed form into its buffers, Three.js draws them (no round trip)
        const g = st.deformInPlace(field)
        if (g) sr.bindGpuForm(g.pos, g.nrm, g.count, g.col, g.lit, (el as any).__fieldr ?? null)
        x.__studioPath = g ? 'GPU' : 'rest'
      } else {
        sr.hideGrains()
        // WebGL 2 (no shared device): the deformed form read back once a frame
        const d = field && st ? await st.deformed(field) : null
        if (d) sr.setDeformed(d.pos, d.nrm, d.col, d.lit)
        x.__studioPath = d ? 'readback' : 'rest'
      }
      // while filming, the frame is drawn once, at the film's size, by the capture (no second render, no resize back and forth)
      if (!x.__film) await sr.draw(yaw, pitch, tint, scale)
    } catch (e) { el.querySelector('.why')!.textContent = `스튜디오 그리기 실패: ${(e as Error).message}` }
    finally { x.__studioBusy = false; x.__studioDone = seq; placeMarks(el); if (x.__studioAgain) { x.__studioAgain = false; paintLane(el) } }
  })()
}

/**
 * A film of a mesh lane in its studio view: the playhead stepped frame by frame (the motion stepped to each frame
 * from rest, as in playback), each frame drawn at the film's size and sent to the host, which writes the frames,
 * the work's sound and, where ffmpeg is installed, an MP4 (src/host/film.ts). Deterministic: the same revision
 * gives the same frames. A second press stops it.
 */
// for browser checks: a field living on a view's form, on the GPU against its host frames at the drawn step — the
// motion state (rest + normal·height·r.x) and the state the surface and emission laws read (largest differences)
;(window as any).__renatFieldCheck = async (node: string) => {
  const el = [...document.querySelectorAll<HTMLElement>('.lane.mesh')].find(l => (l as any).__data?.node === node) as any
  const st = el?.__gpu as MeshRenderer | undefined, ms = el?.__motion, P = ms?.poses as RigidPoses | undefined
  if (!st || !P?.field) return null
  const F = P.bodies * 3, a = Math.max(1, Math.min(P.steps, ms.step)), r = P.field.state.subarray((a - 1) * F, a * F)
  const [mot, fr] = await Promise.all([st.motionState(), st.fieldState()])
  let dp = 0, dr = 0, lift = 0
  for (let i = 0; i < P.bodies; i++) for (let c = 0; c < 3; c++) {
    const want = P.origin[3 * i + c]! + P.field.normals[3 * i + c]! * P.field.height * r[3 * i]!
    dp = Math.max(dp, Math.abs(mot[8 * i + c]! - want)); dr = Math.max(dr, Math.abs(fr[4 * i + c]! - r[3 * i + c]!)); lift = Math.max(lift, Math.abs(want - P.origin[3 * i + c]!))
  }
  return { step: a, vertices: P.bodies, position_err: dp, state_err: dr, lift, path: el.__studioPath ?? null }
}
// for browser checks: still images through the hand model and tracker the camera uses
;(window as any).__renatHands = (urls: string[], prefer?: ('GPU' | 'CPU')[]) => handsOfImages(urls, prefer)
;(window as any).__renatHandsWorker = (urls: string[], prefer?: ('GPU' | 'CPU')[]) => handsOfImagesInWorker(urls, prefer)
;(window as any).__renatVoiceRoundTrip = (text: string, lang?: string, keep?: boolean) => voiceRoundTrip(text, lang, keep)
;(window as any).__renatVoiceBargeIn = (text: string, lang?: string, ms?: number) => voiceBargeIn(text, lang, ms)
;(window as any).__renatHandCost = (url: string, how: 'inline' | 'worker', seconds?: number) => handCost(url, how, seconds)
// for browser checks: one raster and one path traced frame of a studio view at the drawn instant (the same work state
// and laws: V2-IMPL-71), as PNG data URLs, and what the trace cost
;(window as any).__renatTraceCheck = async (node: string, width: number, height: number, samples: number) => {
  const el = [...document.querySelectorAll<HTMLElement>('.lane.mesh')].find(l => (l as any).__data?.node === node) as any
  const sr = el?.__studio as StudioRenderer | undefined
  if (!sr || !el.__studioArgs) return null
  const [yaw, pitch, tint, scale] = el.__studioArgs
  const raster = await sr.capture(yaw, pitch, tint, scale, width, height, 'image/png')
  const traced = await sr.trace(yaw, pitch, tint, scale, width, height, samples, 'image/png')
  return { raster, traced, times: sr.traceTimes }
}
// for browser checks: film the n-th mesh lane at another rate or size than the button's
;(window as any).__renatFilm = (node: string, fps: number, width: number, height: number, blur = 1, keepFrames = true) =>
  filmLane([...document.querySelectorAll<HTMLElement>('.lane.mesh')].find(l => (l as any).__data?.node === node)!, fps, width, height, blur, keepFrames)
async function filmLane(el: HTMLElement, fps: number, width: number, height: number, blur = 1, keepFrames = false): Promise<void> {
  const x = el as any, w = x.__data
  if (!view || !w || w.out?.kind !== 'mesh') return
  if (x.__film) { x.__film.stop = true; return }
  const film = x.__film = { stop: false }
  const info = el.querySelector('.v')!, keepT = t01, dur = view.content.clock.duration_s
  const head = view.head
  try {
    if (!el.classList.contains('studio')) { el.dataset.studioView = 'on'; paintLane(el) }
    ;(x.__studio as StudioRenderer | undefined)?.invalidateSky()
    // the camera this lane is seen from (dragged by hand, not part of the work): recorded with the film so it can be made again
    const cam = meshView.get(w.key) ?? { yaw: 0.6, pitch: 0.5 }
    const start = await api('/api/film', { node: w.node, fps, width, height, revision: head.revision, hash: head.hash, camera: { yaw: cam.yaw, pitch: cam.pitch }, blur, keepFrames })
    if (!start.ok) throw new Error(start.message)
    const n = start.frames as number
    const frame = (resolve: () => void) => requestAnimationFrame(() => resolve())
    const settle = async () => {
      // the motion at this frame's step, the form at this frame's time (a field that reads t), then one studio
      // paint begun after them
      for (let k = 0; k < 6000; k++) {
        const ms = x.__motion, mo = isMeshView(w.node) ? motionOf(w.node) : null
        const moving = mo && ms && ms.key && (ms.busy || ms.step !== Math.floor(viewTime() * (ms.hz ?? mo.hz) + 1e-9)) // (ms.hz: the rate its steps are counted at; soft forms 30)
        if (!moving && !x.__studioBusy && !timedMeshPending(w.node)) break
        await new Promise<void>(frame)
      }
      const need = (x.__studioSeq ?? 0) + 1
      paintLane(el)
      for (let k = 0; k < 6000 && (x.__studioDone ?? 0) < need; k++) await new Promise<void>(frame)
    }
    // motion blur: the frame is the average of `blur` instants spread over a half-frame shutter (180 degrees), each
    // the work at that time (the motion stepped to it, as in playback): the same every time, like everything else
    // a form that changes over time is asked for at each frame's (and shutter instant's) own time
    fieldQuantum = fps * Math.max(1, blur) * 2
    const acc = blur > 1 ? new Float32Array(width * height * 4) : null
    const c2 = blur > 1 ? Object.assign(document.createElement('canvas'), { width, height }) : null
    const g2 = c2?.getContext('2d', { willReadFrequently: true }) ?? null
    for (let i = 0; i < n; i++) {
      if (film.stop) { await api(`/api/film/${start.id}/cancel`, {}); info.textContent = '영상 내보내기를 멈췄습니다'; return }
      let bytes: Uint8Array<ArrayBuffer>
      if (acc && g2 && c2) {
        acc.fill(0)
        for (let k = 0; k < blur; k++) {
          t01 = Math.min(1, ((i + (k / blur) * 0.5) / fps) / dur)
          paintLane(el)
          await settle()
          const [yaw, pitch, tint, scale] = x.__studioArgs
          await (x.__studio as StudioRenderer).captureInto(g2, yaw, pitch, tint, scale, width, height)
          const px = g2.getImageData(0, 0, width, height).data
          for (let q = 0; q < px.length; q++) acc[q]! += px[q]!
        }
        const im = g2.createImageData(width, height)
        for (let q = 0; q < acc.length; q++) im.data[q] = Math.round(acc[q]! / blur)
        g2.putImageData(im, 0, 0)
        bytes = new Uint8Array(await (await new Promise<Blob>(r => c2.toBlob(b => r(b!), 'image/png'))).arrayBuffer())
      } else {
        t01 = Math.min(1, (i / fps) / dur)
        const F0 = performance.now()
        paintLane(el)
        await settle()
        const F1 = performance.now()
        const [yaw, pitch, tint, scale] = x.__studioArgs
        // path traced (mesh_view 0.1.31 path_samples > 0): the same frame, its light traced to that many samples
        const ps = Number(view?.surfaces[w.node]?.controls.find(c => c.id === 'path_samples')?.value ?? 0)
        // (the title: the tracer's stage, and where the last frame's time went, settling and sending included)
        const tt = (x.__studio as StudioRenderer).traceTimes, lastAll = x.__filmLast as Record<string, number> | undefined
        const spent = lastAll ? ' · ' + Object.entries({ ...lastAll, ...tt }).map(([k, v]) => `${k} ${(v / 1000).toFixed(1)}`).join(' ') : ''
        if (ps > 0) (x.__studio as StudioRenderer).traceReport = (st: string) => { document.title = `film ${i + 1}/${n} · ${st}${spent}` }
        const url = ps > 0 ? await (x.__studio as StudioRenderer).trace(yaw, pitch, tint, scale, width, height, ps, 'image/png') : await (x.__studio as StudioRenderer).capture(yaw, pitch, tint, scale, width, height, 'image/png')
        bytes = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), c => c.charCodeAt(0))
        x.__filmLast = { settle: F1 - F0 }
      }
      const P0 = performance.now()
      const r = await fetch(`/api/film/${start.id}/frame/${i}`, { method: 'POST', headers: { 'content-type': 'image/png', 'x-renat-human': '1' }, body: bytes })
      if (!r.ok) throw new Error((await r.json()).message)
      if (x.__filmLast) x.__filmLast.send = performance.now() - P0
      info.textContent = `영상 ${i + 1}/${n} 프레임`
    }
    const done = await api(`/api/film/${start.id}/finish`, {})
    if (!done.ok) throw new Error(done.message)
    x.__filmMsg = `영상: ${done.frames} 프레임 · ${done.mp4 ? 'MP4' : '프레임과 소리(ffmpeg 없음)'}${done.mp4 && done.framesKept ? ' + 프레임' : ''} · ${done.dir}`; x.__filmId = done.id; x.__filmMp4 = done.mp4
    if (done.problems?.length) showSilent(done.problems)
  } catch (e) { el.querySelector('.why')!.textContent = `영상 내보내기 실패: ${(e as Error).message}`; x.__filmError = (e as Error).message }
  finally {
    x.__film = null; t01 = keepT; fieldQuantum = 24; paintLane(el)
    // the result stays readable (the lane's own text comes back on its next paint)
    if (x.__filmMsg) {
      const why = el.querySelector('.why')!
      why.textContent = x.__filmMsg
      // the film itself, to watch (the host serves it from the work's folder)
      if (x.__filmId && x.__filmMp4) { const a = document.createElement('a'); a.href = `/api/films/${encodeURIComponent(x.__filmId)}/film.mp4`; a.target = '_blank'; a.rel = 'noopener'; a.textContent = ' 영상 보기'; why.append(a) }
      x.__filmMsg = null
    }
  }
}

/** The studio material of a mesh_view (0.1.14), each value at the playhead (time ranges as the plain view's controls). */
function studioLookOf(node: string): { studio: boolean; roughness: number; metalness: number; clearcoat: number; exposure: number; grain: number; environment: 'room' | 'sky' | 'stage'; sun_elevation: number; sun_azimuth: number; clouds: number; haze: number; aperture: number; focus: number; tone: 'agx' | 'neutral' | 'aces'; gi: number; reflect: number; bloom: number; vignette: number; film_grain: number; fog: number; godrays: number; transmission: number; ior: number; thickness: number; sheen: number; iridescence: number; aim: number; zoom: number } {
  const n = view?.content.nodes[node], surf = view?.surfaces[node]
  const val = (k: string, d: number) => {
    const c = surf?.controls.find(x => x.id === k), base = typeof c?.value === 'number' ? c.value : d
    const regs = n?.regions?.[k]
    return regs?.length ? regionValueAt(regs as any, base, viewTime(), view?.content.clock.rate_hz ?? 100) : base
  }
  const r = surf?.controls.find(x => x.id === 'render')?.value
  const env = surf?.controls.find(x => x.id === 'environment')?.value
  return { studio: r === 'studio', roughness: val('roughness', 0.38), metalness: val('metalness', 0), clearcoat: val('clearcoat', 0.35), exposure: val('exposure', 1), grain: val('grain', 0),
    environment: env === 'sky' || env === 'stage' ? env : 'room', sun_elevation: val('sun_elevation', 35), sun_azimuth: val('sun_azimuth', -40), clouds: val('clouds', 0), haze: val('haze', 4), aperture: val('aperture', 0), focus: val('focus', 0), gi: val('gi', 0), reflect: val('reflect', 0), bloom: val('bloom', 0), vignette: val('vignette', 0), film_grain: val('film_grain', 0), fog: val('fog', 0), godrays: val('godrays', 0), transmission: val('transmission', 0), ior: val('ior', 1.5), thickness: val('thickness', 0.1), sheen: val('sheen', 0), iridescence: val('iridescence', 0), aim: val('aim', 0), zoom: val('zoom', 1),
    tone: ((t => (t === 'neutral' || t === 'aces' ? t : 'agx'))(surf?.controls.find(x => x.id === 'tone')?.value)) as 'agx' | 'neutral' | 'aces' }
}

// ------------------------------------------------- reaching a drawn goal (V2-IMPL-121)
type GoalFeatureUI = 'value' | 'level' | 'pitch' | 'brightness'
interface GoalState { feature: GoalFeatureUI; pts: [number, number][]; segs: number; follow?: { node: string; port: string }; alsoIndex?: number; partnerOf?: string; running?: boolean; progress?: string; result?: any; lo: number; hi: number; morph?: { t: number; measured: (number | null)[]; distance: number; ops: Op[] } }
const GOAL_FEATURES: Record<GoalFeatureUI, { label: string; unit: string; range?: [number, number] }> = {
  value: { label: '값', unit: '' }, level: { label: '크기', unit: 'dB', range: [-60, 0] },
  pitch: { label: '음높이', unit: '반음', range: [12, 96] }, brightness: { label: '밝기', unit: '반음', range: [24, 120] },
}
let goalLane: HTMLElement | null = null
/** the lane's vertical range for a feature: the signal's own for values, fixed ranges for the others */
function goalRange(el: HTMLElement, f: GoalFeatureUI): [number, number] {
  if (GOAL_FEATURES[f].range) return GOAL_FEATURES[f].range!
  const st = (el as any).__wave?.data as { min: number; max: number } | undefined
  const lo = st?.min ?? 0, hi = st?.max ?? 1, pad = (hi - lo || 1) * 0.15
  return [lo - pad, hi + pad]
}
function goalStart(el: HTMLElement) {
  // several lanes can hold goals at once: one search meets them together (V2-IMPL-128)
  const w = (el as any).__data
  if ((el as any).__goal) { goalEnd(el); return }
  const isSound = view && render ? (render.nodes[w.node]?.outputs[w.port] as any)?.length === Math.round(view.content.clock.duration_s * (view.content.clock.audio_hz ?? 48000)) : false
  const feature: GoalFeatureUI = isSound ? 'level' : 'value'
  const [lo, hi] = goalRange(el, feature)
  ;(el as any).__goal = { feature, pts: [], segs: 2, lo, hi } as GoalState
  goalLane = el; el.classList.add('goal')
  const bar = document.createElement('div'); bar.className = 'goal-bar'
  const sel = document.createElement('select'); sel.setAttribute('aria-label', '무엇의 목표인지')
  for (const [k, v] of Object.entries(GOAL_FEATURES)) { if (k === 'value' && isSound) continue; const o = document.createElement('option'); o.value = k; o.textContent = v.label; o.selected = k === feature; sel.append(o) }
  sel.onchange = () => { const gs = (el as any).__goal as GoalState; gs.feature = sel.value as GoalFeatureUI; [gs.lo, gs.hi] = goalRange(el, gs.feature); gs.pts = []; gs.result = undefined; paintLane(el); say() }
  const segs = document.createElement('select'); segs.className = 'goal-segs'; segs.setAttribute('aria-label', '시간에 따른 변화')
  for (const [v, t] of [['0', '값만 (시간에 따라 바꾸지 않음)'], ['1', '시간에 따라 한 번 바뀜'], ['2', '두 구간'], ['4', '네 구간']] as const) { const o = document.createElement('option'); o.value = v; o.textContent = t; o.selected = v === '2'; segs.append(o) }
  segs.onchange = () => { ((el as any).__goal as GoalState).segs = Number(segs.value) }
  // the goal from another lane instead of drawn (V2-IMPL-127): a hummed take's pitch, a sound's level for a motion
  const follow = document.createElement('select'); follow.className = 'goal-follow'; follow.setAttribute('aria-label', '목표를 어디서')
  { const o = document.createElement('option'); o.value = ''; o.textContent = '그려서'; follow.append(o) }
  for (const other of document.querySelectorAll<HTMLElement>('#lanes .lane')) {
    const od = (other as any).__data
    if (other === el || od?.out?.kind !== 'signal') continue
    const o = document.createElement('option'); o.value = JSON.stringify({ node: od.node, port: od.port })
    o.textContent = `${view?.content.nodes[od.node]?.label ?? od.node} ${od.port} 따라가기`; follow.append(o)
  }
  follow.onchange = () => { const gs = (el as any).__goal as GoalState; gs.follow = follow.value ? JSON.parse(follow.value) : undefined; gs.pts = []; gs.result = undefined; gs.morph = undefined; paintLane(el); say() }
  const go = document.createElement('button'); go.type = 'button'; go.className = 'goal-go'; go.textContent = '찾기'
  const clear = document.createElement('button'); clear.type = 'button'; clear.className = 'ghost'; clear.textContent = '지우기'
  clear.onclick = () => { const gs = (el as any).__goal as GoalState; gs.pts = []; gs.result = undefined; paintLane(el); say() }
  const close = document.createElement('button'); close.type = 'button'; close.className = 'ghost'; close.textContent = '닫기'; close.onclick = () => goalEnd(el)
  const info = document.createElement('span'); info.className = 'goal-info quiet'; info.setAttribute('aria-live', 'polite')
  const acts = document.createElement('span'); acts.className = 'goal-acts'
  const say = () => {
    const gs = (el as any).__goal as GoalState
    acts.replaceChildren()
    if (gs.running) { info.textContent = gs.progress ?? '찾는 중…'; go.textContent = '멈춤'; return }
    go.textContent = '찾기'
    if (gs.result && gs.alsoIndex !== undefined) {
      const a = gs.result.reach.also[gs.alsoIndex], u = GOAL_FEATURES[gs.feature].unit
      info.textContent = `함께 찾음: 목표와의 차이 ${a.base_distance.toFixed(2)} → ${a.distance.toFixed(2)}${u ? ' ' + u : ''} · 듣기와 적용은 ${gs.partnerOf} 줄에서`
      return
    }
    if (!gs.result) { info.textContent = gs.follow ? '고른 줄을 따라가도록 찾기를 누르세요' : gs.pts.length < 2 ? '이 줄 위에 원하는 모양을 그리세요' : `점 ${gs.pts.length}개 · 찾기를 누르세요`; return }
    const r = gs.result.reach, u = GOAL_FEATURES[gs.feature].unit
    // with goals on other lanes too, this lane's own miss (the search's number combines them)
    const now = gs.morph && gs.morph.t !== 1 ? gs.morph.distance : (r.first?.distance ?? r.distance)
    info.textContent = `목표와의 차이 ${(r.first?.base_distance ?? r.base_distance).toFixed(2)} → ${now.toFixed(2)}${u ? ' ' + u : ''} · ${r.params.map((p: any) => `${view?.content.nodes[p.node]?.label ?? p.node}.${p.param}${p.literal !== undefined ? ` 상수 ${p.from}` : ''}`).join(', ')} · 시도 ${r.evals + r.selection_renders}번, ${r.seconds.toFixed(1)} s${r.stopped ? ' · 멈춤' : ''}`
    // the goal made into a control (V2-IMPL-125): one slider takes every found value from the work as it was (0)
    // to what was found (100%) and past it; the lane shows what that gives, listening follows it
    const id = gs.result.id, t = gs.morph?.t ?? 1
    const planUrl = (tt: number) => `/api/reach/${encodeURIComponent(id)}/morph-plan?t=${tt}`
    const amt = document.createElement('label'); amt.className = 'goal-amount'
    const range = document.createElement('input'); range.type = 'range'; range.min = '0'; range.max = '150'; range.step = '1'; range.value = String(Math.round(t * 100))
    range.setAttribute('aria-label', '목표 쪽으로 얼마나')
    const pct = document.createElement('output'); pct.textContent = `${Math.round(t * 100)}%`
    amt.append('목표 쪽으로 ', range, pct)
    let timer = 0
    range.oninput = () => {
      const tt = Number(range.value) / 100; pct.textContent = `${range.value}%`
      // while this morph is heard, its constant live values move on the audio thread at once (no new plan): the
      // same interpolation as the host's (reachMorph), so what is heard is continuous as the hand moves
      if (audio && hearingVersion?.id === `${id}/m`) for (const op of gs.result.candidates[1].ops as Op[]) {
        if (op.op !== 'setParam' || typeof op.value !== 'number') continue
        const p = r.params.find((x: any) => x.node === op.node && x.param === op.param), c = view?.surfaces[op.node]?.controls.find(x => x.id === op.param)
        if (!p || !c || c.update !== 'live' || view?.surfaces[op.node]?.module.runtime !== 'native') continue
        const sc = scaleOf(p.min, p.max, p.from), u0 = sc.to01(p.from)
        const v = sc.from01(Math.min(1, Math.max(0, u0 + Math.max(-1, Math.min(2, tt)) * (sc.to01(op.value) - u0))))
        audio.node.port.postMessage({ type: 'param', node: op.node, id: op.param, value: usedValue(op.node, c, v) })
      }
      clearTimeout(timer)
      timer = window.setTimeout(async () => {
        const m = await api(`/api/reach/${encodeURIComponent(id)}/morph?t=${tt}`)
        if (!m.ok || !(el as any).__goal || gs.result?.id !== id) return
        gs.morph = { t: tt, measured: m.measured, distance: m.distance, ops: m.ops }
        paintLane(el)
        info.textContent = info.textContent!.replace(/→ [\d.]+/, `→ ${m.distance.toFixed(2)}`)
        if (hearingVersion?.id === `${id}/m`) listenAlternative(`${id}/m`, `목표 쪽으로 ${range.value}%`, planUrl(tt))
      }, 120)
    }
    const hear = document.createElement('button'); hear.type = 'button'; hear.textContent = '듣기'
    hear.onclick = () => listenAlternative(`${id}/m`, `목표 쪽으로 ${range.value}%`, planUrl(Number(range.value) / 100))
    const apply = document.createElement('button'); apply.type = 'button'; apply.className = 'primary'; apply.textContent = '적용'
    apply.onclick = async () => {
      const tt = Number(range.value) / 100
      const ops = gs.morph && gs.morph.t === tt ? gs.morph.ops : tt === 1 ? gs.result.candidates[1].ops : (await api(`/api/reach/${encodeURIComponent(id)}/morph?t=${tt}`)).ops
      if (ops && await commit(`목표에 맞춤${tt === 1 ? '' : ` ${range.value}%`}: ${(el as any).__data.node}`, ops)) { gs.result = undefined; gs.morph = undefined; gs.pts = []; goalEnd(el) }
    }
    const keep = document.createElement('button'); keep.type = 'button'; keep.className = 'ghost goal-keep'; keep.textContent = '패드에 담기'
    keep.title = '이 결과를 의도 패드에 담습니다. 둘 이상 담으면 그 사이를 끌어 섞을 수 있습니다'
    keep.onclick = () => intentKeep({ id, label: `${view?.content.nodes[(el as any).__data.node]?.label ?? (el as any).__data.node} ${GOAL_FEATURES[gs.feature].label}`, base: gs.result.base_hash, reach: r, ops: gs.result.candidates[1].ops })
    acts.append(amt, hear, apply, keep)
  }
  go.onclick = async () => {
    const gs = (el as any).__goal as GoalState
    if (gs.running) { void api('/api/reach/stop', {}); return }
    if (!gs.follow && gs.pts.length < 2) { toast('먼저 줄 위에 목표를 그리세요'); return }
    const w = (el as any).__data
    // at most 48 goal points, spread over the drawing
    const step = Math.max(1, Math.floor(gs.pts.length / 48)), goal = gs.pts.filter((_, i) => i % step === 0)
    // goals drawn on other lanes are met by the same search
    const partners = [...document.querySelectorAll<HTMLElement>('#lanes .lane.goal')].filter(o => o !== el && ((o as any).__goal as GoalState | undefined)?.pts.length! >= 2 && !((o as any).__goal as GoalState).follow).slice(0, 4)
    const also = partners.map(o => { const og = (o as any).__goal as GoalState, od = (o as any).__data, st = Math.max(1, Math.floor(og.pts.length / 48)); return { output: { node: od.node, port: od.port }, feature: og.feature, goal: og.pts.filter((_, i) => i % st === 0) } })
    for (const o of partners) { const og = (o as any).__goal as GoalState; og.result = undefined; og.alsoIndex = undefined; og.morph = undefined; paintLane(o); (o as any).__goalSay?.() }
    gs.alsoIndex = undefined
    gs.running = true; gs.progress = '찾는 중…'; gs.result = undefined; gs.morph = undefined; say()
    const onStep = (ev: Event) => { const st = JSON.parse((ev as MessageEvent).data); gs.progress = `찾는 중 · 시도 ${st.evals}번 · 차이 ${Number(st.best).toFixed(2)}`; say() }
    es.addEventListener('reach', onStep)
    try {
      const r = await api('/api/reach', { output: { node: w.node, port: w.port }, feature: gs.feature, goal, over_time: gs.segs, ...(gs.follow ? { goal_from: gs.follow } : {}), ...(also.length ? { also } : {}) })
      if (r.ok) {
        gs.result = r.sweep
        partners.forEach((o, i) => { const og = (o as any).__goal as GoalState; og.result = r.sweep; og.alsoIndex = i; og.partnerOf = view?.content.nodes[w.node]?.label ?? w.node; paintLane(o); (o as any).__goalSay?.() })
        if (gs.follow) {
          // a followed goal is shown at its own scale (at least an octave / 12 dB tall), not the drawing range
          gs.pts = r.sweep.reach.goal
          const ys = [...gs.pts.map(p => p[1]), ...r.sweep.reach.measured_base, ...r.sweep.reach.measured_best].filter((v: any) => typeof v === 'number' && Number.isFinite(v)) as number[]
          const lo = Math.min(...ys), hi = Math.max(...ys), mid = (lo + hi) / 2, half = Math.max(gs.feature === 'value' ? 1e-6 : 6, (hi - lo) / 2) * 1.15
          gs.lo = mid - half; gs.hi = mid + half
        }
      } else toast(refusal(r, '목표를 찾지 못했습니다'), true)
    } finally { es.removeEventListener('reach', onStep); gs.running = false; say(); paintLane(el) }
  }
  bar.append(sel, follow, segs, go, clear, close, info, acts)
  ;(el as any).__goalSay = say
  el.querySelector('header')!.after(bar)
  say()
  // drawing: press and drag on the lane draws the goal (time across, the feature up)
  const cv = el.querySelector('canvas')!
  const draw = (e: PointerEvent) => {
    const gs = (el as any).__goal as GoalState | undefined
    if (!gs || gs.running || !view || gs.follow) return
    const r = cv.getBoundingClientRect(), d = view.content.clock.duration_s
    const t = Math.max(0, Math.min(d, x2u((e.clientX - r.left) / r.width) * d))
    const v = gs.hi - ((e.clientY - r.top) / r.height) * (gs.hi - gs.lo)
    // a stroke replaces what was drawn under it (drawing again over a part redraws that part)
    gs.pts = gs.pts.filter(p => Math.abs(p[0] - t) > d / 400).concat([[t, v]]).sort((a, b) => a[0] - b[0])
    gs.result = undefined
    paintLane(el); say()
  }
  const down = (e: PointerEvent) => { if (!(el as any).__goal || e.button !== 0) return; e.stopImmediatePropagation(); e.preventDefault(); cv.setPointerCapture(e.pointerId); draw(e); cv.addEventListener('pointermove', draw) }
  const up = () => cv.removeEventListener('pointermove', draw)
  cv.addEventListener('pointerdown', down, true); cv.addEventListener('pointerup', up)
  ;(el as any).__goalOff = () => { cv.removeEventListener('pointerdown', down, true); cv.removeEventListener('pointerup', up); cv.removeEventListener('pointermove', draw); bar.remove() }
  paintLane(el)
}
function goalEnd(el: HTMLElement) {
  ;(el as any).__goalOff?.(); delete (el as any).__goal; delete (el as any).__goalOff
  el.classList.remove('goal'); if (goalLane === el) goalLane = null
  paintLane(el)
}
function paintGoal(g: CanvasRenderingContext2D, gs: GoalState, W: number, H: number, _s: unknown) {
  if (!view) return
  const d = view.content.clock.duration_s
  const y = (v: number) => H - ((v - gs.lo) / (gs.hi - gs.lo || 1)) * H
  const line = (pts: [number, number | null][], color: string, dash: number[], width: number) => {
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); const dpr = window.devicePixelRatio || 1; g.scale(dpr, dpr)
    g.strokeStyle = color; g.setLineDash(dash); g.lineWidth = width; g.beginPath()
    let on = false
    for (const [t, v] of pts) { if (v === null || !Number.isFinite(v)) { on = false; continue } const x = u2x(t / d, W); on ? g.lineTo(x, y(v)) : g.moveTo(x, y(v)); on = true }
    g.stroke(); g.restore()
  }
  // the signal itself steps back while a goal is drawn over it: the goal and what is reached are what is read
  g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = withAlpha(css('--color-surface'), 0.62); g.fillRect(0, 0, g.canvas.width, g.canvas.height); g.restore()
  // the feature's grid: a quiet line at each 12 dB / octave
  if (gs.feature !== 'value') { const st = gs.feature === 'level' ? 12 : 12; for (let v = Math.ceil(gs.lo / st) * st; v <= gs.hi; v += st) line([[0, v], [d, v]], withAlpha(css('--color-line'), 0.6), [2, 4], 1) }
  if (gs.result?.reach) {
    const r = gs.alsoIndex !== undefined ? gs.result.reach.also[gs.alsoIndex] : gs.result.reach
    line(r.goal.map((p: [number, number], i: number) => [p[0], r.measured_base[i]]), withAlpha(css('--color-text-tertiary'), 0.9), [], 1.5)
    const now = gs.morph && gs.morph.t !== 1 && gs.alsoIndex === undefined ? gs.morph.measured : r.measured_best
    line(r.goal.map((p: [number, number], i: number) => [p[0], now[i] ?? null]), css('--color-signal'), [], 2)
  }
  line(gs.pts, css('--color-human'), [5, 4], 2.5)
}
// ------------------------------------------------- the intention pad (V2-IMPL-129)
// Reach results kept side by side and blended: a control whose axes are the person's own intentions. Two results
// make an XY pad (x: toward the first, y: toward the second); up to four have a weight each.
interface Kept { id: string; label: string; base: string; reach: any; ops: Op[]; by?: string }
const intent: { kept: Kept[]; w: number[]; timer: number; last?: { ops: Op[]; goals: { id: string; distance: number }[] }; sites: [number, number][]; q: [number, number] } = { kept: [], w: [], timer: 0, sites: [[0.15, 0.15]], q: [0.15, 0.15] }
// where each result sits on the pad (site 0 is the work as it was); new ones go to the free corners
const SITE_SPOTS: [number, number][] = [[0.85, 0.15], [0.15, 0.85], [0.85, 0.85], [0.5, 0.92]]
/** The weights at the pad's point: natural-neighbour coordinates among the sites (V2-IMPL-130). */
function intentFromPad() { const nn = naturalNeighbour(intent.sites, intent.q, 48); intent.w = intent.kept.map((_, i) => Math.round(nn[i + 1]! * 1000) / 1000) }
async function intentKeep(k: Kept) {
  if (intent.kept.some(x => x.id === k.id)) { toast('이미 담겨 있습니다'); return }
  // the pad lives with the work (V2-IMPL-131): an agent's proposals land on it too; the page follows its events
  const r = await api('/api/pad', { add: { id: k.id, label: k.label } })
  if (!r.ok) toast(r.code === 'other-version' ? '다른 버전에서 찾은 결과와는 섞을 수 없습니다. 패드를 비우고 다시 담으세요' : r.code === 'full' ? '패드에는 넷까지 담깁니다' : refusal(r, '담지 못했습니다'), true)
  else await intentLoad()
}
/** The pad as the host keeps it: its results (with what each found) and where they sit. */
async function intentLoad() {
  // (lists: fetched as they are; api() spreads an answer into an object)
  const list = async (u: string) => { try { return await (await fetch(u)).json() } catch { return null } }
  const [pad, sweeps] = await Promise.all([list('/api/pad'), list('/api/sweeps')])
  if (!Array.isArray(pad) || !Array.isArray(sweeps)) return
  const before = intent.kept.length
  intent.kept = pad.flatMap((e: any) => { const sw = sweeps.find((x: any) => x.id === e.id); return sw?.reach ? [{ id: e.id, label: e.label, base: sw.base_hash, reach: sw.reach, ops: sw.candidates[1].ops, by: e.by }] : [] })
  intent.sites = [[0.15, 0.15], ...pad.filter((e: any) => intent.kept.some(k => k.id === e.id)).map((e: any) => e.site as [number, number])]
  if (intent.kept.length >= 2) { if (before < 2) intent.q = [0.5, 0.5]; intentFromPad() } else intent.w = intent.kept.map(() => 1)
  intentDraw(); intentFetch()
}
function intentDraw() {
  const sec = $('blend') as HTMLElement
  sec.hidden = intent.kept.length === 0
  if (sec.hidden) return
  const rows = sec.querySelector('.blend-rows')!
  rows.replaceChildren(...intent.kept.map((k, i) => {
    const row = document.createElement('label'); row.className = 'blend-row'
    const r = document.createElement('input'); r.type = 'range'; r.min = '0'; r.max = '150'; r.value = String(Math.round(intent.w[i]! * 100)); r.setAttribute('aria-label', `${k.label} 쪽으로`)
    const o = document.createElement('output'); o.textContent = `${r.value}%`
    const d = intent.last?.goals.find(g => g.id === k.id)
    const dist = document.createElement('span'); dist.className = 'quiet'; dist.textContent = d ? `차이 ${d.distance.toFixed(2)}${GOAL_FEATURES[k.reach.feature as GoalFeatureUI]?.unit ? ' ' + GOAL_FEATURES[k.reach.feature as GoalFeatureUI].unit : ''}` : ''
    r.oninput = () => { intent.w[i] = Number(r.value) / 100; o.textContent = `${r.value}%`; intentPaint(); intentLive(); intentFetch() }
    const name = document.createElement('span'); name.className = 'blend-name'; name.textContent = `${String.fromCharCode(65 + i)} ${k.label}${k.by && k.by !== 'human' ? ' · AI 제안' : ''}`
    row.append(name, r, o, dist)
    return row
  }))
  const pad = sec.querySelector('.blend-pad') as HTMLCanvasElement
  pad.hidden = intent.kept.length < 2
  intentPaint()
}
function intentPaint() {
  const pad = ($('blend') as HTMLElement).querySelector('.blend-pad') as HTMLCanvasElement
  if (pad.hidden) return
  const g = pad.getContext('2d')!, W = pad.width, H = pad.height
  const X = (u: number) => u * W, Y = (v: number) => H - v * H
  g.clearRect(0, 0, W, H)
  g.fillStyle = css('--color-raised'); g.fillRect(0, 0, W, H)
  // each site's region (its Voronoi cell), quietly: where the pad belongs to that result alone
  const img = g.createImageData(W, H)
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    const px = x / W, py = 1 - y / H
    let best = 0, bd = Infinity
    intent.sites.forEach((st, i) => { const dd = (st[0] - px) ** 2 + (st[1] - py) ** 2; if (dd < bd) { bd = dd; best = i } })
    const k = (y * W + x) * 4, on = (best % 2) ? 10 : 0
    img.data[k] = 255; img.data[k + 1] = 255; img.data[k + 2] = 255; img.data[k + 3] = on
  }
  // (putImageData replaces pixels: the regions are drawn through a scratch canvas onto the background)
  const off = document.createElement('canvas'); off.width = W; off.height = H; off.getContext('2d')!.putImageData(img, 0, 0); g.drawImage(off, 0, 0)
  g.strokeStyle = css('--color-line'); g.lineWidth = 1; g.strokeRect(0.5, 0.5, W - 1, H - 1)
  g.font = '11px sans-serif'
  intent.sites.forEach((st, i) => {
    g.fillStyle = i === 0 ? css('--color-text-tertiary') : css('--color-signal')
    g.beginPath(); g.arc(X(st[0]), Y(st[1]), 5, 0, Math.PI * 2); g.fill()
    g.fillStyle = css('--color-text'); g.fillText(i === 0 ? '지금' : String.fromCharCode(64 + i), X(st[0]) + 7, Y(st[1]) - 6)
  })
  g.strokeStyle = css('--color-human'); g.lineWidth = 2
  g.beginPath(); g.arc(X(intent.q[0]), Y(intent.q[1]), 8, 0, Math.PI * 2); g.stroke()
}
/** While the blend is heard, its constant live values move on the audio thread at once (as the goal slider). */
function intentLive() {
  if (!audio || hearingVersion?.id !== 'intent' || !view) return
  const vals = new Map<string, { p: any; acc: number; c: ControlSpec }>()
  intent.kept.forEach((k, i) => {
    for (const op of k.ops) {
      if (op.op !== 'setParam' || typeof op.value !== 'number') continue
      const p = k.reach.params.find((x: any) => x.node === op.node && x.param === op.param && x.literal === undefined), c = view!.surfaces[op.node]?.controls.find(x => x.id === op.param)
      if (!p || !c || c.update !== 'live' || view!.surfaces[op.node]?.module.runtime !== 'native') continue
      const sc = scaleOf(p.min, p.max, p.from), u0 = sc.to01(p.from), key = `${op.node}.${op.param}`
      if (!vals.has(key)) vals.set(key, { p, acc: u0, c })
      vals.get(key)!.acc += intent.w[i]! * (sc.to01(op.value) - u0)
    }
  })
  for (const [key, { p, acc, c }] of vals) {
    const [node, param] = [key.slice(0, key.indexOf('.')), key.slice(key.indexOf('.') + 1)]
    const v = scaleOf(p.min, p.max, p.from).from01(Math.min(1, Math.max(0, acc)))
    audio.node.port.postMessage({ type: 'param', node, id: param, value: usedValue(node, c, v) })
  }
}
/** While the blend is heard, the lanes show it too (V2-IMPL-133): the blended work rendered whole, in place of the
 * work's own render until listening returns to the work. What is heard and what is seen stay one thing. */
let previewing = ''
async function intentPreview(q: string) {
  if (hearingVersion?.id !== 'intent') return
  previewing = q
  let r: any
  try { r = await (await fetch(`/api/reach-blend-render?${q}`)).json() } catch { return }
  if (previewing !== q || hearingVersion?.id !== 'intent' || !r?.nodes) return
  for (const n of Object.values<any>(r.nodes ?? {})) for (const [k, o] of Object.entries<any>(n.outputs ?? {})) if (o?.kind === 'mesh' && o.ref !== undefined) n.outputs[k] = { kind: 'mesh', ...r.meshes[o.ref] }
  render = r; document.body.classList.add('previewing')
  drawStage(); $('render-info').textContent = '의도 패드의 섞음을 보는 중 · 지금 작품으로 돌아가면 원래대로'
}
function previewEnd() { if (!previewing) return; previewing = ''; document.body.classList.remove('previewing'); refresh() }
const intentQuery = () => `ids=${intent.kept.map(k => encodeURIComponent(k.id)).join(',')}&w=${intent.w.map(w => w.toFixed(3)).join(',')}`
function intentFetch() {
  clearTimeout(intent.timer)
  intent.timer = window.setTimeout(async () => {
    if (!intent.kept.length) return
    const q = intentQuery(), r = await api(`/api/reach-blend?${q}`)
    if (!r.ok) { ($('blend') as HTMLElement).querySelector('.blend-info')!.textContent = refusal(r, '섞지 못했습니다'); return }
    intent.last = { ops: r.ops, goals: r.goals }
    ;($('blend') as HTMLElement).querySelectorAll('.blend-row').forEach((row, i) => { const d = r.goals[i]; const sp = row.querySelector('span.quiet'); if (sp && d) sp.textContent = `차이 ${d.distance.toFixed(2)}${GOAL_FEATURES[intent.kept[i]!.reach.feature as GoalFeatureUI]?.unit ? ' ' + GOAL_FEATURES[intent.kept[i]!.reach.feature as GoalFeatureUI].unit : ''}` })
    if (hearingVersion?.id === 'intent') { listenAlternative('intent', '의도 패드', `/api/reach-blend-plan?${q}`); void intentPreview(q) }
  }, 140)
}
{
  const sec = $('blend') as HTMLElement, pad = sec.querySelector('.blend-pad') as HTMLCanvasElement
  const sync = () => {
    sec.querySelectorAll<HTMLInputElement>('.blend-row input').forEach((inp, i) => { inp.value = String(Math.round(intent.w[i]! * 100)); inp.nextElementSibling!.textContent = `${inp.value}%` })
    intentPaint(); intentLive(); intentFetch()
  }
  let dragging = -1   // -1: the point; 1..: a result's site (0, the work as it was, stays put)
  const posOf = (e: PointerEvent): [number, number] => { const r = pad.getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height))] }
  const move = (e: PointerEvent) => {
    const at = posOf(e)
    if (dragging > 0) intent.sites[dragging] = at; else intent.q = at
    intentFromPad(); sync()
  }
  pad.addEventListener('pointerdown', e => {
    e.preventDefault(); pad.setPointerCapture(e.pointerId)
    const at = posOf(e), r = pad.getBoundingClientRect()
    // pressing on a result's site (within 10 px) moves the site: the person arranges the pad
    dragging = intent.sites.findIndex((st, i) => i > 0 && Math.hypot((st[0] - at[0]) * r.width, (st[1] - at[1]) * r.height) < 10)
    move(e); pad.addEventListener('pointermove', move)
  })
  pad.addEventListener('pointerup', () => {
    pad.removeEventListener('pointermove', move)
    if (dragging > 0 && intent.kept[dragging - 1]) void api('/api/pad', { move: { id: intent.kept[dragging - 1]!.id, site: intent.sites[dragging] } })
    dragging = -1
  })
  pad.addEventListener('keydown', e => {
    const d = e.key === 'ArrowRight' ? [0.04, 0] : e.key === 'ArrowLeft' ? [-0.04, 0] : e.key === 'ArrowUp' ? [0, 0.04] : e.key === 'ArrowDown' ? [0, -0.04] : null
    if (!d) return
    e.preventDefault(); intent.q = [Math.min(1, Math.max(0, intent.q[0] + d[0]!)), Math.min(1, Math.max(0, intent.q[1] + d[1]!))]; intentFromPad(); sync()
  })
  ;(sec.querySelector('.blend-hear') as HTMLButtonElement).onclick = async () => { await listenAlternative('intent', '의도 패드', `/api/reach-blend-plan?${intentQuery()}`); void intentPreview(intentQuery()) }
  ;(sec.querySelector('.blend-apply') as HTMLButtonElement).onclick = async () => {
    const r = await api(`/api/reach-blend?${intentQuery()}`)
    if (!r.ok) { toast(refusal(r, '섞지 못했습니다'), true); return }
    if (await commit(`의도 패드: ${intent.kept.map((k, i) => `${String.fromCharCode(65 + i)} ${k.label} ${Math.round(intent.w[i]! * 100)}%`).join(' · ')}`, r.ops)) { intent.last = undefined; await api('/api/pad', { clear: true }); await intentLoad() }
  }
  ;(sec.querySelector('.blend-clear') as HTMLButtonElement).onclick = async () => { if (hearingVersion?.id === 'intent') $('version-off').click(); intent.last = undefined; await api('/api/pad', { clear: true }); await intentLoad() }
}
const laneOpen = new Map<string, boolean>()
function paintLane(el: HTMLElement) {
  if (el.classList.contains('folded')) return   // (a folded lane draws nothing: no GPU work for what is not seen)
  const w = (el as any).__data
  if (w?.out?.kind === 'mesh') {
    // studio when the work says so (mesh_view render = studio), unless this lane's view was switched by hand
    const work = isMeshView(w.node) && studioLookOf(w.node).studio, o = el.dataset.studioView
    const on = o === 'on' ? true : o === 'off' ? false : work
    el.classList.toggle('studio', on)
    const b = el.querySelector('.studio-toggle'); if (b) { b.setAttribute('aria-pressed', String(on)); b.textContent = work ? '스튜디오 (작품)' : '스튜디오' }
  }
  const cv = el.querySelector('canvas')!
  const out = w?.out
  if (!out) return
  if (out.kind === 'mesh') {
    // GPU first (WebGPU); the 2D painter is the fallback when the browser has no adapter
    const st = (el as any).__gpu as MeshRenderer | null | 'pending' | undefined
    if (st === undefined) {
      (el as any).__gpu = 'pending'
      MeshRenderer.create(cv).then(r => { (el as any).__gpu = r; paintLane(el) })
      return
    }
    if (st === 'pending') return
    if (!st && el.classList.contains('studio')) {
      // no WebGPU here: the studio view (Three.js on WebGL 2) still draws the form, at rest or (a field that reads t)
      // as the host computes it at the playhead's time
      const v = meshView.get(w.key) ?? { yaw: 0.6, pitch: 0.5 }
      const c = isMeshView(w.node) ? viewControls(w.node) : null
      const m = (isMeshView(w.node) && !motionOf(w.node) ? timedFieldMesh(w.node, () => paintLane(el)) : null) ?? out as MeshOut
      paintStudio(el, null, m, v.yaw + (c ? c.turn * 2 * Math.PI + (c.orbit * Math.PI) / 180 : 0), camPitch(v.pitch, c?.tilt ?? 0), c ? hueTint(c.hue) : undefined, c?.scale ?? 1)
      el.querySelector('.v')!.textContent = `${(out as MeshOut).vertices.length} 정점 · 스튜디오(${(el as any).__studioBackend ?? '준비 중'}) · 움직임·모양 식은 WebGPU에서`
      return
    }
    if (st) {
      // a field_mesh (≥ 0.1.2) whose field reads t, drawn without a motion: its form at the playhead's time
      const m = (isMeshView(w.node) && !motionOf(w.node) ? timedFieldMesh(w.node, () => paintLane(el)) : null) ?? out as MeshOut
      if ((el as any).__meshRef !== m) { st.setMesh(m.vertices, m.faces, m !== out && !!(el as any).__meshRef); (el as any).__meshRef = m }
      const v = meshView.get(w.key) ?? { yaw: 0.6, pitch: 0.5 }
      if (isMeshView(w.node)) {
        const c = viewControls(w.node)
        const shape = shapeOf(w.node), f = shape ? fieldFor(shape, () => paintLane(el)) : null
        const colour = colourOf(w.node), fc = colour ? fieldFor(colour, () => paintLane(el), 'colour') : null
        // (0.1.43 bodies = field: `motion` is the field's law, not a force — the surface is drawn from the host's frames,
        // never pushed by the GPU motion kernel)
        const livingField = view?.surfaces[w.node]?.controls.find(x => x.id === 'bodies')?.value === 'field'
        const mo = motionOf(w.node), fm = mo && !livingField ? fieldFor(mo.src, () => paintLane(el), 'motion', (mo.solid ? `&solid=${encodeURIComponent(mo.solid)}&bounce=${mo.bounce}${mo.moving ? '&moving=1' : ''}${mo.friction > 0 ? `&friction=${mo.friction}` : ''}` : '') + (mo.spacing > 0 ? `&spacing=${mo.spacing}${mo.moving && !mo.solid ? '&moving=1' : ''}` : '') + (mo.rev ? `&rev=${mo.rev}` : '')) : null
        const li = lightOf(w.node), fl = li ? fieldFor(li, () => paintLane(el), 'light') : null
        let sw = f && 'wgsl' in f ? f.wgsl : ''
        const cw = fc && 'wgsl' in fc ? fc.wgsl : '', mw = fm && 'wgsl' in fm ? fm.wgsl : '', lw = fl && 'wgsl' in fl ? fl.wgsl : ''
        // one world of things (0.1.35): each joined view's form deformed by its own `shape` (one kernel: each vertex
        // takes the field of the part it is in; the view's own form its own)
        sw = worldShape(w.node, m as unknown as { parts?: { at: number[]; from: number; count: number }[] }, sw, () => paintLane(el))
        // a crowd's size bound (rust/renat-ir motion.rs CROWD_MAX): larger forms do not move
        const tooMany = !!mo && mo.spacing > 0 && m.vertices.length > 32768
        if (mo && livingField) poseLaneMotion(el, st, w.node, mo.hz, m)
        else if (mo && mw && !tooMany) { if (mo.pieces) poseLaneMotion(el, st, w.node, mo.hz, m); else stepLaneMotion(el, st, w.node, mw, mo, m) }
        // (a living field moves the form through the motion state too — written from its frames, not by a kernel: without
        // this the skin was drawn at rest, 2026-12-15)
        const moved = !!mw || (!!mo && livingField)
        const field: FieldDraw | undefined = sw || cw || moved || lw ? { wgsl: sw, colour: cw, motion: moved, light: lw, t: viewTime(), s: [c.s1, c.s2, c.s3, c.s4] } : undefined
        if (el.classList.contains('studio')) paintStudio(el, st, m, v.yaw + c.turn * 2 * Math.PI + (c.orbit * Math.PI) / 180, camPitch(v.pitch, c.tilt), hueTint(c.hue), c.scale, field)
        else st.draw(v.yaw + c.turn * 2 * Math.PI, v.pitch, hueTint(c.hue), c.scale, c.swell, field)
        const say = (src: string | null, x: { wgsl: string } | { error: string } | null, what: string) => src ? (x && 'error' in x ? ` · ${what} 오류: ${x.error}` : x ? ` · ${what}` : ` · ${what} 준비 중`) : ''
        el.querySelector('.v')!.textContent = `${m.vertices.length} 정점 · GPU · ${audio && live.taps.some(tp => tp.view === w.node) ? '실시간 입력' : '재생 위치 기준'} · 회전 ${c.turn.toFixed(2)} · 크기 ${c.scale.toFixed(2)} · 부풀림 ${c.swell.toFixed(2)}${say(shape, f, '모양 식')}${say(colour, fc, '색 식')}${say(mo?.src ?? null, fm, '움직임 식')}${say(li, fl, '빛 식')}${mo && mw ? ` ${(el as any).__motion?.step ?? 0}걸음` : ''}${tooMany ? ` · 점끼리 간격은 정점 32768개까지(이 형상 ${m.vertices.length}개): 움직이지 않음` : ''}`
      } else {
        if (el.classList.contains('studio')) paintStudio(el, st, m, v.yaw, v.pitch)
        else st.draw(v.yaw, v.pitch)
        el.querySelector('.v')!.textContent = `${m.vertices.length} 정점 · ${m.faces.length} 면 · GPU · 끌어서 회전${el.classList.contains('studio') ? ` · 스튜디오(${(el as any).__studioBackend ?? '준비 중'})` : ''}`
      }
      return
    }
  }
  // the 2D mesh painter (no WebGPU) costs tens of ms for a dense mesh: while sound plays, a live view is
  // redrawn at most 10 times a second (a still view is redrawn every time)
  if (out.kind === 'mesh' && audio && isMeshView(w.node)) {
    const now = performance.now()
    if (now - ((el as any).__last2d ?? 0) < 100) return
    ;(el as any).__last2d = now
  }
  const { g, w: W, h: H } = fit(cv)
  if (out.kind === 'signal') {
    const s = laneData(el, out as SignalOut, Math.max(10, Math.round(W)))
    const n = s.lo.length
    // the waveform only changes with the data or the size: draw it once into an offscreen canvas, and each
    // frame (the playhead moves 60 times a second while sound plays) copy it and draw the cursor only
    const key = `${cv.width}x${cv.height}`, dpr = window.devicePixelRatio || 1
    let wave = (el as any).__wave as { key: string; data: SignalOut; bmp: HTMLCanvasElement } | undefined
    if (!wave || wave.key !== key || wave.data !== s) {
      const bmp = document.createElement('canvas'); bmp.width = cv.width; bmp.height = cv.height
      const o = bmp.getContext('2d')!; o.setTransform(dpr, 0, 0, dpr, 0, 0)
      const span = s.max - s.min || 1
      const y = (v: number) => H - 6 - ((v - s.min) / span) * (H - 12)
      if (s.min < 0 && s.max > 0) { o.strokeStyle = css('--line'); o.beginPath(); o.moveTo(0, y(0)); o.lineTo(W, y(0)); o.stroke() }
      o.fillStyle = withAlpha(css('--signal'), 0.33)
      o.strokeStyle = css('--signal')
      o.beginPath()
      for (let i = 0; i < n; i++) o.lineTo((i / Math.max(1, n - 1)) * W, y(s.hi[i]!))
      for (let i = n - 1; i >= 0; i--) o.lineTo((i / Math.max(1, n - 1)) * W, y(s.lo[i]!))
      o.closePath(); o.fill(); o.lineWidth = 1.2; o.stroke()
      wave = { key, data: s, bmp }; (el as any).__wave = wave
    }
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(wave.bmp, 0, 0); g.restore()
    // a drawn goal and what was reached (V2-IMPL-121)
    const gl = (el as any).__goal as GoalState | undefined
    if (gl) paintGoal(g, gl, W, H, s)
    // the repeated section, when on
    const lr = (loopOn || sweep) && view ? loopRange() : null
    if (lr) { const d = view!.content.clock.duration_s, x0 = u2x(lr[0] / d, W), x1 = u2x(lr[1] / d, W); g.fillStyle = withAlpha(css('--human'), 0.13); g.fillRect(x0, 0, x1 - x0, H) }
    const x = u2x(t01, W)
    g.strokeStyle = css('--text'); g.lineWidth = 1
    g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke()
    const i = Math.max(0, Math.min(n - 1, Math.round(((t01 - win.a) / (win.b - win.a)) * (n - 1))))
    el.querySelector('.v')!.textContent = `${fmt((s.lo[i]! + s.hi[i]!) / 2)}   [${fmt(s.min)} … ${fmt(s.max)}]`
  } else if (out.kind === 'mesh') {
    const m = out as MeshOut
    const v0 = meshView.get(w.key) ?? { yaw: 0.6, pitch: 0.5 }
    const vc = isMeshView(w.node) ? viewControls(w.node) : null
    const v = { yaw: v0.yaw + (vc ? vc.turn * 2 * Math.PI : 0), pitch: v0.pitch }
    const cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), cp = Math.cos(v.pitch), sp = Math.sin(v.pitch)
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
    for (const p of m.vertices) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, p[k]!); hi[k] = Math.max(hi[k]!, p[k]!) }
    const c = lo.map((l, k) => (l + hi[k]!) / 2), r = Math.max(1e-9, ...hi.map((h, k) => h - lo[k]!)) / 2
    const proj = m.vertices.map(p => {
      const x = (p[0]! - c[0]!) / r, yy = (p[1]! - c[1]!) / r, z = (p[2]! - c[2]!) / r
      const x1 = cy * x - sy * yy, y1 = sy * x + cy * yy
      return [x1, cp * z - sp * y1, sp * z + cp * y1] // screen x, screen up, depth
    })
    const S = Math.min(W, H) * 0.42 * (vc ? Math.max(0, vc.scale) : 1)
    const rgb = (vc ? hueTint(vc.hue) : [0.5, 0.82, 0.78]).map(x => Math.round(x * 255)).join(',')
    const faces = m.faces.map(f => ({ f, d: f.reduce((a, i) => a + proj[i]![2]!, 0) / f.length })).sort((a, b) => b.d - a.d)
    const edges = faces.length < 4000 // on a dense mesh the outlines cannot be told apart anyway, and they cost most
    for (const { f, d } of faces) {
      const t = Math.max(0, Math.min(1, (1 - d) / 2))
      g.fillStyle = `rgba(${rgb},${0.12 + 0.5 * t})`
      if (edges) g.strokeStyle = `rgba(230,234,241,${0.05 + 0.2 * t})`
      g.beginPath()
      for (const i of f) g.lineTo(W / 2 + proj[i]![0]! * S, H / 2 - proj[i]![1]! * S)
      g.closePath(); g.fill(); if (edges) g.stroke()
    }
    el.querySelector('.v')!.textContent = vc
      ? `${m.vertices.length} 정점 · 2D · ${audio && live.taps.some(tp => tp.view === w.node) ? '실시간 입력' : '재생 위치 기준'} · 회전 ${vc.turn.toFixed(2)} · 크기 ${vc.scale.toFixed(2)} · 부풀림 ${vc.swell.toFixed(2)} (2D는 부풀림 미표시)`
      : `${m.vertices.length} 정점 · ${m.faces.length} 면 · 끌어서 회전`
  }
}

// ---------------------------------------------------------------- inspector
/** Every node the given one depends on (up) and every node that depends on it (down), through any wire. */
function chainOf(id: string): { up: Set<string>; down: Set<string> } {
  const edges = Object.values(view!.content.edges), up = new Set<string>(), down = new Set<string>()
  const walk = (from: string, into: Set<string>, dir: 'up' | 'down') => {
    for (const e of edges) {
      const next = dir === 'up' ? (e.to.node === from ? e.from.node : null) : (e.from.node === from ? e.to.node : null)
      if (next && next !== id && !into.has(next)) { into.add(next); walk(next, into, dir) }
    }
  }
  walk(id, up, 'up'); walk(id, down, 'down')
  return { up, down }
}
/** The selected node's lanes on the stage are marked and brought into view (the same selection in both places). */
function markLanes() {
  let first: HTMLElement | null = null
  for (const el of document.querySelectorAll<HTMLElement>('#lanes .lane')) {
    const on = !!selected && (el as any).__data?.node === selected
    el.classList.toggle('sel', on)
    if (on && !first) first = el
  }
  first?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
}
function setFocusMode(on: boolean) {
  if (document.body.classList.contains('screening')) { screening(false); return }
  document.body.classList.toggle('focus-mode', on)
  try { localStorage.setItem('renat.focus', on ? '1' : '0') } catch { /* this visit only */ }
  $('graph-said').textContent = on ? '집중 보기: 옆 패널을 접었습니다(\\ 로 다시 폅니다)' : '옆 패널을 다시 폈습니다'
  requestAnimationFrame(() => drawStage())
}
try { if (localStorage.getItem('renat.focus') === '1') document.body.classList.add('focus-mode') } catch { /* fine */ }
function select(id: string | null) {
  document.body.classList.toggle('peek', !!id)
  selected = id
  selectedEdge = null
  drawGraph()
  drawInspector()
  markLanes()
  selNodes = id ? [id] : []
  sayAttention(pointedAt ? { nodes: pointedAt.nodes, view: pointedAt.view, point: pointedAt.point } : { nodes: selNodes })
}

// ------------------------------------------------- working together (V2-IMPL-76)
/** what the agent attends to now (from the host's presence events): drawn on the graph, the timeline, the bar */
let agentAt: { nodes?: string[]; time?: [number, number]; say?: string; doing?: string; view?: string; point?: number[] } | null = null
/** the person's attention, sent to the host (selection, a pointing hand): what "this" means to the agent. At most
 * every 100 ms, and only when it changed */
let attnLast = '', attnTimer = 0
function sayAttention(a: { nodes?: string[]; view?: string; point?: number[]; time?: number[] }) {
  const k = JSON.stringify(a)
  if (k === attnLast) return
  attnLast = k
  clearTimeout(attnTimer)
  attnTimer = window.setTimeout(() => void api('/api/presence', a), 100)
}
// ------------------------------------------------- pointing at the work (V2-IMPL-78)
/** the person's selection (what they picked) and what they point at in a studio view (mouse or a pointing hand):
 * the agent reads the pointed thing as "this" while it is pointed at, the selection otherwise */
let selNodes: string[] = []
let pointedAt: { view: string; point: [number, number, number]; nodes: string[]; by: 'mouse' | 'hand' } | null = null
/** the marks over a studio lane: the person's point and the agent's (with what it says), at their places on the work */
function marksOf(el: HTMLElement): { human: HTMLElement; agent: HTMLElement } {
  const x = el as any
  if (!x.__marks) {
    const human = document.createElement('div'); human.className = 'point-mark human'; human.hidden = true
    const agent = document.createElement('div'); agent.className = 'point-mark agent'; agent.hidden = true
    agent.append(document.createElement('span'))
    el.append(human, agent); x.__marks = { human, agent }
  }
  return x.__marks
}
const studioLaneOf = (node: string) => [...document.querySelectorAll<HTMLElement>('.lane.mesh.studio')].find(l => (l as any).__data?.node === node) ?? null
/** puts each mark where its point is in the view as drawn now (called after each studio frame and on presence) */
function placeMarks(el: HTMLElement) {
  const x = el as any, sr = x.__studio as StudioRenderer | undefined, node = x.__data?.node
  if (!sr || !node) return
  const sc = el.querySelector('.studio-canvas') as HTMLCanvasElement | null
  if (!sc) return
  const put = (m: HTMLElement, p: [number, number, number] | undefined | null) => {
    const q = p ? sr.project(p) : null
    m.hidden = !q || !el.classList.contains('studio')
    if (q) { m.style.left = `${sc.offsetLeft + q[0] * sc.clientWidth}px`; m.style.top = `${sc.offsetTop + q[1] * sc.clientHeight}px` }
  }
  const mk = marksOf(el), hp = pointedAt, ap = agentAt
  put(mk.human, hp && hp.view === node ? hp.point : null)
  put(mk.agent, ap && ap.view === node && ap.point?.length === 3 ? ap.point as [number, number, number] : null)
  mk.agent.querySelector('span')!.textContent = agentAt?.say ?? ''
}
/** the place under (nx, ny) of a studio lane's view, as the person's attention: the point and the thing it is on */
async function pointAt(el: HTMLElement | null, nx: number, ny: number, by: 'mouse' | 'hand'): Promise<{ point: [number, number, number]; part: number; ms: number; via: string } | null> {
  const x = el as any, sr = x?.__studio as StudioRenderer | undefined, node = x?.__data?.node as string | undefined
  // the form as it is now (GPU: what moves and grows is where it is), else the CPU's triangles (V2-IMPL-86)
  let hit: { point: [number, number, number]; part: number; ms: number; via: string } | null = null
  if (sr && node) {
    const g = await sr.pickGpu(nx, ny).catch(() => undefined)
    if (g !== undefined) hit = g && { ...g, via: 'gpu' }
    else { const c = sr.pick(nx, ny); hit = c && { point: c.point, part: c.part, ms: c.ms, via: 'cpu' } }
  }
  if (!hit || !node) { if (pointedAt?.by === by) { pointedAt = null; if (el) placeMarks(el); sayAttention({ nodes: selNodes }) } return null }
  const parts = (x.__studioMesh as { parts?: { at: number[] }[] } | undefined)?.parts
  const thing = parts && parts.length > 1 && parts[hit.part] ? nodeAtPath(node, parts[hit.part]!.at) ?? node : node
  const r3 = (v: number) => Math.round(v * 1000) / 1000
  pointedAt = { view: node, point: hit.point.map(r3) as [number, number, number], nodes: [thing], by }
  placeMarks(el!)
  sayAttention({ nodes: pointedAt.nodes, view: node, point: pointedAt.point })
  return hit
}
// the mouse over a studio view (no button down): pointing; leaving it stops (picked at most once a display frame)
let mousePick = 0
document.addEventListener('pointermove', e => {
  if (e.buttons || e.pointerType === 'touch') return
  const el = (e.target as HTMLElement | null)?.closest?.('.lane.mesh.studio') as HTMLElement | null
  if (!el) { if (pointedAt?.by === 'mouse') { const l = studioLaneOf(pointedAt.view); pointedAt = null; if (l) placeMarks(l); sayAttention({ nodes: selNodes }) } return }
  if (mousePick) return
  const cx = e.clientX, cy = e.clientY
  mousePick = requestAnimationFrame(() => {
    mousePick = 0
    const sc = el.querySelector('.studio-canvas') as HTMLCanvasElement | null, r = sc?.getBoundingClientRect()
    if (!r || cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) return
    void pointAt(el, ((cx - r.left) / r.width) * 2 - 1, 1 - ((cy - r.top) / r.height) * 2, 'mouse')
  })
})
/** a pointing hand (src/core/pointer.ts): the screen as the mirror the person sees; the studio view it covers */
const pointing = new Pointing()
function handPoints(hs: HandSample | null, now: number, lead = 0) {
  const p = pointing.frame(hs ?? {}, now / 1000, lead)
  if (!p.on) { if (pointedAt?.by === 'hand') { const l = studioLaneOf(pointedAt.view); pointedAt = null; if (l) placeMarks(l); sayAttention({ nodes: selNodes }) } return }
  const cx = p.x * innerWidth, cy = (1 - p.y) * innerHeight
  // the view under that place of the screen (the one on top, as the mouse would find it)
  const el = (document.elementFromPoint(cx, cy)?.closest('.lane.mesh.studio') as HTMLElement | null) ?? null
  const r = el?.querySelector('.studio-canvas')?.getBoundingClientRect()
  void pointAt(el, r ? ((cx - r.left) / r.width) * 2 - 1 : 0, r ? 1 - ((cy - r.top) / r.height) * 2 : 0, 'hand')
}
// for browser checks: point at (nx, ny) of a node's studio view as the mouse or a hand would; where a work point is drawn
;(window as any).__renatPoint = (node: string, nx: number, ny: number) => pointAt(studioLaneOf(node), nx, ny, 'mouse')
;(window as any).__renatPickBoth = async (node: string, nx: number, ny: number) => { const sr = (studioLaneOf(node) as any)?.__studio as StudioRenderer | undefined; return sr ? { gpu: await sr.pickGpu(nx, ny), cpu: sr.pick(nx, ny) } : null }
;(window as any).__renatHandPoint = (ch: Record<string, number>, ms: number) => handPoints(ch, ms)
;(window as any).__renatProject = (node: string, p: [number, number, number]) => (studioLaneOf(node) as any)?.__studio?.project(p) ?? null

function showAgent() {
  const el = $('agent-presence')
  el.hidden = !agentAt
  el.textContent = agentAt ? `AI${agentAt.doing ? ` · ${({ looking: '보는 중', thinking: '생각 중', trying: '시도 중', changing: '바꾸는 중', listening: '듣는 중', done: '끝' } as Record<string, string>)[agentAt.doing] ?? agentAt.doing}` : ''}${agentAt.say ? `: ${agentAt.say}` : ''}` : ''
  if (agentAt?.doing) el.dataset['doing'] = agentAt.doing; else delete el.dataset['doing']
  const band = $('agent-time'), d = view?.content.clock.duration_s ?? 1
  band.hidden = !agentAt?.time
  if (agentAt?.time) { const a = Math.max(0, agentAt.time[0] / d), b = Math.min(1, agentAt.time[1] / d); band.style.left = `${a * 100}%`; band.style.width = `${Math.max(0.5, (b - a) * 100)}%` }
  // only the marks change (the whole graph is not drawn again for a line of attention)
  for (const g of document.querySelectorAll<SVGGElement>('#graph .gnode')) g.classList.toggle('agentfocus', !!agentAt?.nodes?.includes(g.dataset['node'] ?? ''))
  for (const l of document.querySelectorAll<HTMLElement>('.lane.mesh.studio')) placeMarks(l)
}
// ------------------------------------------------- talking (V2-IMPL-80)
let voice: Voice | null = null
/** the agent counts as busy (to be interrupted when the person begins to speak) while it speaks or says it is at work */
const agentBusy = () => !!voice?.speaking || ['thinking', 'trying', 'changing'].includes(agentAt?.doing ?? '')
function caption(text: string, who: 'human' | 'agent', partial = false) {
  const el = $('voice-caption'); el.hidden = !text; el.textContent = text; el.dataset['who'] = who
  if (partial) el.dataset['partial'] = ''; else delete el.dataset['partial']
}
/** what the person attended to when they began to speak: that is "this" in what they say */
let speechAttention: { nodes?: string[]; view?: string; point?: [number, number, number] } | null = null
$('voice').onclick = async () => {
  if (voice) { voice.close(); voice = null; $('voice').setAttribute('aria-pressed', 'false'); caption('', 'human'); return }
  const v = new Voice()
  v.onLoading = (what, f) => caption(`${what === 'listen' ? '듣기' : '말하기'} 준비 ${Math.round(f * 100)}%`, 'human', true)
  v.onSpeech = on => {
    if (!on) return
    speechAttention = pointedAt ? { nodes: pointedAt.nodes, view: pointedAt.view, point: pointedAt.point } : { nodes: selNodes }
    // the person begins to speak: the agent's voice has already stopped (Voice.hush); its work stops too
    if (agentBusy() || agentAt) void api('/api/interrupt', { reason: '사람이 말을 시작함' })
    caption('…', 'human', true)
  }
  v.onHeard = h => {
    caption(h.text, 'human', !h.final)
    if (h.final && h.text) void api('/api/utterance', { text: h.text, ...(speechAttention ?? {}), heard: { seconds: h.seconds, ms: h.ms } })
  }
  try {
    await v.speaker('ko'); await v.listen(true, 'auto')
    voice = v; $('voice').setAttribute('aria-pressed', 'true'); caption('듣고 있습니다', 'human', true)
  } catch (e) {
    v.close(); caption('', 'human')
    const missing = !(await fetch('voice/asr/SHA256').then(r => r.ok, () => false))
    toast(missing ? '음성 파일이 아직 없습니다. 한 번만 node scripts/fetch-voice.ts 를 실행하세요 (이 컴퓨터 안에서만 씁니다)' : `말로 작업할 수 없습니다: ${(e as Error).message}`, true)
  }
}

$('stop-agent').onclick = async () => {
  const r = await api('/api/interrupt', { reason: '사람이 멈춤' })
  if (r?.fence !== undefined) toast('AI를 멈췄습니다. 준비하던 변경은 적용되지 않습니다')
}

function controlValueToSlider(c: ControlSpec, v: number) {
  if (c.scale === 'log') return Math.log(v / c.min!) / Math.log(c.max! / c.min!)
  return (v - c.min!) / (c.max! - c.min!)
}
function sliderToValue(c: ControlSpec, u: number) {
  let v = c.scale === 'log' ? c.min! * Math.pow(c.max! / c.min!, u) : c.min! + u * (c.max! - c.min!)
  if (c.type === 'integer') v = Math.round(v)
  else v = Number(v.toPrecision(5))
  return v
}

// ---------------------------------------------------------------- realtime audio (AudioWorklet)
let audio: { ctx: AudioContext; node: AudioWorkletNode } | null = null
let planHead = ''
/**
 * Live taps from the audio thread: a SharedArrayBuffer when the page is cross-origin isolated (read
 * every display frame), else the copy that comes with each ~100 ms 'time' message.
 */
const TAP_CAPACITY = 64
const live: { taps: { view: string; input: string }[]; nextTaps: { view: string; input: string }[] | null; values: Float64Array | null; cur: Float64Array; shared: boolean; frame: number } =
  { taps: [], nextTaps: null, values: null, cur: new Float64Array(TAP_CAPACITY), shared: false, frame: 0 }

/** Device-clock time of what the listener hears now (output timestamp, advanced to this moment). */
function audibleTime(ctx: AudioContext): number {
  const ts = ctx.getOutputTimestamp?.()
  if (!ts || !(ts.contextTime! > 0)) return ctx.currentTime - ctx.baseLatency - ((ctx as any).outputLatency ?? 0)
  return ts.contextTime! + (performance.now() - ts.performanceTime!) / 1000
}

/** Each display frame: the playhead and the live views show the moment being heard, not the newest block. */
function liveFrame() {
  const t0 = performance.now()
  try { liveFrameBody() } finally { const d = performance.now() - t0; if (d > 30) (window as any).__renatMark?.('live frame (views at the sound time)', d) }
}
function liveFrameBody() {
  live.frame = 0
  if (!audio || !view) return
  if (live.values && !seekingAudio) {
    const pos = tapsAt(live.values, live.taps.length, audibleTime(audio.ctx), live.cur)
    const d = view.content.clock.duration_s
    if (Number.isFinite(pos)) setTime((pos % d) / d)
  }
  if (liveIn) void stepLiveMotion()
  live.frame = requestAnimationFrame(liveFrame)
}

/**
 * Motions the audience moves (plan.live_motion): while the live input is on, each frame the steps up to where the
 * audio thread is, with s1..s4 as the live view reads them now, are stepped on the host (/api/live-motion) and
 * the collisions and centre sent to the audio thread in place of the rendered ones. A control sample goes out
 * once all its steps are in (the steps of one control sample can come in two frames).
 */
const lm = { busy: false, at: new Map<string, number>(), carry: new Map<string, { c: number; v: Record<string, number> }>(), lastS: new Map<string, number[]>(), struck: new Map<string, number>() }
async function stepLiveMotion() {
  const plan = playingPlan, vals = live.values
  if (!liveIn || !audio || !plan?.live_motion?.length || lm.busy || !vals) return
  lm.busy = true
  try {
    const pos = vals[1]!, rate = plan.control_hz
    for (const m of plan.live_motion as { node: string; hz: number; outs: string[] }[]) {
      const want = Math.floor(pos * m.hz + 1e-9)
      let from = lm.at.get(m.node)
      // first, or after a jump or a stall: start where the piece is (the host runs the rendered steps up to it)
      if (from === undefined || want < from || want - from > m.hz) { from = Math.max(0, want - 1); lm.carry.delete(m.node) }
      if (want <= from) continue
      const s = [1, 2, 3, 4].map(k => { const i = live.taps.findIndex(t => t.view === m.node && t.input === `s${k}`); return i >= 0 ? vals[TAP_HEADER + i]! : 0 })
      // from the last frame's values to these, step by step (a moving solid then moves, not jolts at frame rate)
      const was = lm.lastS.get(m.node) ?? s, sig: number[] = [], nSteps = want - from
      for (let k = 1; k <= nSteps; k++) for (let j = 0; j < 4; j++) sig.push(was[j]! + (s[j]! - was[j]!) * (k / nSteps))
      lm.lastS.set(m.node, s)
      const r = await api('/api/live-motion', { node: m.node, from, sig })
      if (!liveIn || !Array.isArray(r?.hits)) { lm.at.delete(m.node); continue }
      lm.at.set(m.node, r.at)
      const out: Record<string, number[]> = Object.fromEntries(m.outs.map(p => [p, []]))
      let carry = lm.carry.get(m.node)
      const emit = (c: { c: number; v: Record<string, number> }) => { for (const p of m.outs) out[p]!.push(c.v[p] ?? 0) }
      for (let j = 0; j < r.hits.length; j++) {
        const k = from + j, c = Math.floor((k * rate) / m.hz + 1e-9)
        // the piece struck (bodies: pieces), held between contacts as the render holds it
        if (Array.isArray(r.struck) && r.struck[j] >= 0) lm.struck.set(m.node, r.struck[j])
        const v = { hits: r.hits[j], impact: r.impact[j], centre_x: r.centre[j * 3], centre_y: r.centre[j * 3 + 1], centre_z: r.centre[j * 3 + 2], struck: lm.struck.get(m.node) ?? 0 }
        if (carry && carry.c !== c) {
          emit(carry)
          // control samples with no step of their own: no new collision, the same centre
          for (let q = carry.c + 1; q < c; q++) emit({ c: q, v: { ...carry.v, hits: 0, impact: 0 } })
          carry = undefined
        }
        if (!carry) carry = { c, v }
        else carry = { c, v: { ...v, hits: carry.v.hits! + v.hits, impact: carry.v.impact! + v.impact } }
      }
      if (carry) lm.carry.set(m.node, carry)
      for (const p of m.outs) if (out[p]!.length) audio.node.port.postMessage({ type: 'live-ext', node: m.node, port: p, values: Float64Array.from(out[p]!) })
    }
  } finally { lm.busy = false }
}

async function loadPlan() {
  if (!audio || !view) return
  const plan = await api('/api/realtime-plan')
  if (plan.status >= 400 || !plan.nodes) { toast(plan.error ?? '실시간 계획을 만들지 못했습니다', true); return }
  if (audio.ctx.sampleRate !== plan.audio_hz) { await stopAudio(); return startAudio() }
  if (hearingVersion) {
    // listening to a saved version: the edit is recorded; it is heard on going back to the work
    toast(`${hearingVersion.label}을(를) 듣는 중입니다. 편집은 기록되었고, "지금 작품으로"를 누르면 들립니다`) // called only after the work changed (planHead)
    lastPlan = plan; playingPlan = plan; waitingMsg = null; planHead = view.head.hash
    return
  }
  // only live values changed (a slider, an undo of one, an agent's value): send them, not a new plan —
  // rebuilding the graph runs on the audio thread
  if (lastPlan && plan.sig && plan.sig === lastPlan.sig) {
    for (const n of plan.nodes) {
      const was = lastPlan.nodes.find((x: any) => x.id === n.id)
      for (const k of n.live ?? []) if (was && JSON.stringify(was.params[k]) !== JSON.stringify(n.params[k])) {
        audio.node.port.postMessage({ type: 'param', node: n.id, id: k, value: n.params[k] })
        // the playing graph took the value too: keep its plan in step (a jump rebuilds from it)
        const pn = playingPlan?.nodes.find((x: any) => x.id === n.id); if (pn && pn !== n) pn.params = { ...pn.params, [k]: n.params[k] }
      }
    }
    if (waitingMsg) waitingMsg = { ...waitingMsg, plan }; else playingPlan = plan
    lastPlan = plan; planHead = view.head.hash
    return
  }
  lastPlan = plan
  // a structural edit during playback: continue now, or at the next boundary the person chose
  const sel = ($('apply-at') as HTMLSelectElement).value
  // "edge:node.port" — at the next rising edge of a gate of this work (a bar clock follows the tempo)
  const edge = sel.startsWith('edge:') ? { node: sel.slice(5, sel.lastIndexOf('.')), port: sel.slice(sel.lastIndexOf('.') + 1) } : null
  const hold = sel === 'hold', atPos = sel === 'at'
  const every_s = edge || hold || atPos ? 0 : sel === 'loop' ? view.content.clock.duration_s : Number(sel)
  const msg = { type: 'plan', plan, ...(every_s > 0 ? { every_s } : {}), ...(edge ? { edge } : {}), ...(hold ? { hold: true } : {}), ...(atPos ? { at_s: t01 * view.content.clock.duration_s } : {}) }
  audio.node.port.postMessage(msg)
  if (every_s > 0 || edge || hold || atPos) waitingMsg = msg; else { playingPlan = plan; waitingMsg = null }
  // the tap layout changes when the audio thread actually switches (now, or at the boundary)
  if (every_s > 0 || edge || hold || atPos) live.nextTaps = plan.taps ?? []
  else { live.taps = plan.taps ?? []; live.nextTaps = null }
  planHead = view.head.hash
  warmSeek(soundingPlan())
  if (!plan.outputs.length && !live.taps.length) toast('Audio out 노드를 연결하면 소리가 납니다')
}

/** the picture/player last opened in the inspector's "보기 · 듣기" block, and for which node */
let senseBox: HTMLDivElement | null = null, senseOf: string | null = null

/** what will not sound and why (the realtime graph's problems): once per distinct list, never hidden as silence */
let lastSilent = ''
function showSilent(list: { node: string; message: string }[]) {
  const text = list.map(p => `${p.node}: ${p.message}`).join(' · ')
  if (text === lastSilent) return
  lastSilent = text
  if (text) toast(`소리가 나지 않는 곳이 있습니다 — ${text}`, true)
}

async function startAudio() {
  lastPlan = null // a new worklet has no plan yet
  const plan = await api('/api/realtime-plan')
  if (plan.status >= 400 || !plan.nodes) { toast(plan.error ?? '실시간 계획을 만들지 못했습니다', true); return }
  const ctx = new AudioContext({ sampleRate: plan.audio_hz, latencyHint: 'interactive' })
  ;(window as any).__renatAudioCtx = ctx   // for the performance hook (__renatPerf)
  await ctx.audioWorklet.addModule('worklet.js')
  const node = new AudioWorkletNode(ctx, 'renat-graph', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] })
  node.connect(ctx.destination)
  node.port.onmessage = e => {
    if (e.data.type === 'time' && typeof e.data.peak === 'number') showLevel(e.data.peak)
    if (e.data.type === 'time' && view) {
      if (e.data.taps) live.values = Float64Array.from(e.data.taps)
      if (!live.shared && !e.data.taps && !seekingAudio) setTime((e.data.t % view.content.clock.duration_s) / view.content.clock.duration_s)
    } else if (e.data.type === 'adopted') {
      if (waitingMsg) { playingPlan = waitingMsg.plan; waitingMsg = null }
      if ((e.data.monitor ?? null) !== monitorNode) { setMonitor(e.data.monitor ?? null); toast('듣던 노드가 없어져 스피커 출력으로 돌아갔습니다') }
      if (live.nextTaps) { live.taps = live.nextTaps; live.nextTaps = null; ($('fire') as HTMLButtonElement).hidden = true }
      armLoop() // a new plan ended the repeat: start it again with that plan
      warmSeek(soundingPlan())
    }
    else if (e.data.type === 'problems') showSilent(e.data.problems ?? [])
    else if (e.data.type === 'held') { ($('fire') as HTMLButtonElement).hidden = false; toast('구조 변경은 기록되었고, 소리는 "보류된 변경 반영"을 누를 때까지 그대로입니다.') }
    else if (e.data.type === 'armed') toast(`구조 변경은 ${e.data.node}.${e.data.port}의 다음 상승 에지 뒤에 소리에 반영됩니다 (기록은 이미 저장됨)`)
    else if (e.data.type === 'scheduled') toast(`구조 변경은 ${Number(e.data.at_s).toFixed(2)} s에 소리에 반영됩니다 (기록은 이미 저장됨)`)
    else if (e.data.type === 'error') toast(e.data.message, true)
    else if (e.data.type === 'sought') {
      seekingAudio = false
      if (seekPlan) { live.taps = seekPlan.taps ?? []; live.nextTaps = null }
      if ((e.data.monitor ?? null) !== monitorNode) setMonitor(e.data.monitor ?? null) // the heard node is not in that plan
      // the jump played the plan that was sounding; a change still waiting for its moment (held, at a bar…) waits again
      if (waitingMsg && !hearingVersion) { audio?.node.port.postMessage(waitingMsg); live.nextTaps = waitingMsg.plan.taps ?? [] }
      toast(hearingVersion ? `${hearingVersion.label}: ${Number(e.data.at_s).toFixed(2)} s부터 듣습니다` : `${Number(e.data.at_s).toFixed(2)} s부터 재생합니다`)
      armLoop()
    }
    else if (e.data.type === 'loop') {
      if (e.data.ok && !e.data.off) toast(`${Number(e.data.a_s).toFixed(2)}–${Number(e.data.b_s).toFixed(2)} s를 반복합니다`)
      else if (!e.data.ok && !e.data.waiting) { toast('구간 반복을 시작하지 못했습니다', true); setLoopOn(false) }
      // waiting: a change is about to take over; armed again when it does ('adopted')
    }
    else if (e.data.type === 'monitor') {
      if (!e.data.ok) toast('이 노드는 들을 수 없습니다(오디오 속도로 실시간 실행되는 출력만 들을 수 있습니다)', true)
      setMonitor(e.data.node)
    } else if (e.data.type === 'guard') {
      // speaker protection: the work is unchanged; the person decides when to listen again
      toast(e.data.reason === 'non-finite'
        ? '출력에 숫자가 아닌 값(NaN/무한대)이 나와 스피커 보호로 소리를 껐습니다. 작품은 바뀌지 않았습니다. 고친 뒤 "소리 켜기"를 누르세요.'
        : monitorNode
        ? `듣던 노드 ${view?.content.nodes[monitorNode]?.label ?? monitorNode}의 출력이 너무 커서(최대 ${Number(e.data.peak).toFixed(1)}, 정상 범위 ±1) 스피커 보호로 소리를 껐습니다. 한 노드만 들을 때는 스피커 이득이 적용되지 않습니다. 작품은 바뀌지 않았습니다. "소리 켜기"로 다시 들을 수 있습니다.`
        : `출력이 폭주해(최대 ${Number(e.data.peak).toFixed(1)}, 정상 범위 ±1) 스피커 보호로 소리를 껐습니다. 되먹임 고리의 이득이 1 이상인지 확인하세요. 작품은 바뀌지 않았습니다. 고친 뒤 "소리 켜기"를 누르세요.`, true, true)
      void stopAudio()
    } else if (e.data.type === 'clipped') toast(`출력이 ±1을 넘어(최대 ${Number(e.data.peak).toFixed(2)}) 스피커로 가는 소리는 잘립니다. WAV와 렌더는 그대로입니다.`)
  }
  audio = { ctx, node }
  live.shared = typeof SharedArrayBuffer !== 'undefined' && (globalThis as any).crossOriginIsolated === true
  live.values = null
  if (live.shared) {
    const sab = new SharedArrayBuffer(8 * tapBufferSize(TAP_CAPACITY))
    live.values = new Float64Array(sab)
    node.port.postMessage({ type: 'taps', buffer: sab })
  }
  live.taps = plan.taps ?? []
  if (!live.frame) live.frame = requestAnimationFrame(liveFrame)
  node.port.postMessage({ type: 'plan', plan })
  lastPlan = plan; playingPlan = plan; waitingMsg = null
  armLoop()
  warmSeek(plan)
  planHead = view?.head.hash ?? ''
  $('sound').textContent = '소리 끄기'
  $('sound').setAttribute('aria-pressed', 'true')
  if (!plan.outputs.length && !live.taps.length) toast('Audio out 노드를 연결하면 소리가 납니다')
}

async function stopAudio() {
  lastPlan = null
  if (!audio) return
  const a = audio
  if (liveIn) { for (const t of liveIn.stream.getTracks()) t.stop(); liveIn = null; $('live-in').setAttribute('aria-pressed', 'false') }
  audio = null // the page is stopped from here on (a second stop does nothing)
  // fade out first (~5 ms in the audio thread), then close the device: no click
  try { a.node.port.postMessage({ type: 'fadeout' }); await new Promise(r => setTimeout(r, 30)) } catch { /* closing anyway */ }
  await a.ctx.close()
  if (live.frame) cancelAnimationFrame(live.frame)
  live.frame = 0
  paintMeshViews()
  $('sound').textContent = '소리 켜기'
  $('sound').setAttribute('aria-pressed', 'false')
  seekingAudio = false; playingPlan = null; waitingMsg = null
  $('level').hidden = true
  setHearing(null)
  setMonitor(null)
}

function setMonitor(node: string | null) {
  monitorNode = node
  const b = $('monitor-off') as HTMLButtonElement
  b.hidden = !node
  b.textContent = node ? `듣는 중: ${view?.content.nodes[node]?.label ?? node} · 스피커로` : ''
  if (selected) drawInspector()
}
function listenTo(node: string | null) {
  if (!audio) { toast('먼저 "소리 켜기"를 누르세요'); return }
  audio.node.port.postMessage({ type: 'monitor', node })
}

/** A live parameter of a native node reaches the audio thread at once; the command follows. */
/** The value a node runs with: the base value with the human's relative override (contract.nodeParams). */
function usedValue(node: string, c: ControlSpec, base: unknown): unknown {
  const o = view?.content.nodes[node]?.overrides?.[c.id]
  if (!o || typeof base !== 'number') return base
  let v = applyOverride(base, o)
  if (c.min !== undefined) v = Math.max(c.min, v)
  if (c.max !== undefined) v = Math.min(c.max, v)
  return c.type === 'integer' ? Math.round(v) : v
}

function liveToAudio(node: string, c: ControlSpec, value: unknown) {
  if (!audio || !view || hearingVersion || c.update !== 'live' || view.surfaces[node]?.module.runtime !== 'native') return
  const v = usedValue(node, c, value)
  audio.node.port.postMessage({ type: 'param', node, id: c.id, value: v })
  // The worklet is now ahead of the durable work. An undo or a refusal must be compared with
  // what we actually sent, even when the host ends up back at its original hash.
  for (const plan of [lastPlan, playingPlan]) {
    const n = plan?.nodes.find((x: any) => x.id === node)
    if (n) n.params = { ...n.params, [c.id]: v }
  }
  planHead = ''
}

type ControlEdits = {
  base: WorkHead
  changes: Map<string, { op: Extract<Op, { op: 'setParam' }>; label: string }>
  timer: number
}
let controls: ControlEdits | undefined
let savingControls: Promise<boolean> | undefined

async function flushControls(): Promise<boolean> {
  if (savingControls) {
    const ok = await savingControls
    return await flushControls() && ok
  }
  if (!controls) return true
  const { changes, base, timer } = controls
  controls = undefined
  clearTimeout(timer)
  const list = [...changes.values()]
  const key = list.length === 1 ? `param:${list[0]!.op.node}:${list[0]!.op.param}` : undefined
  const task = commit(list.map(x => x.label).join(' · '), list.map(x => x.op), key, base)
  savingControls = task
  try {
    const ok = await task
    // A second window may start during the first write. Continue only from our own acknowledgement.
    const queued = controls as ControlEdits | undefined
    if (ok && queued && queued.base.revision === base.revision && view?.head.revision === base.revision + 1) queued.base = view.head
    if (!ok) { planHead = ''; scheduleRefresh() }
    return ok
  } finally { savingControls = undefined }
}

function sendParam(node: string, c: ControlSpec, value: number) {
  if (!view) return
  if (controls && controls.base.revision !== view.head.revision) void flushControls()
  liveToAudio(node, c, value)
  controls ??= { base: view.head, changes: new Map(), timer: window.setTimeout(() => void flushControls(), 70) }
  controls.changes.set(JSON.stringify([node, c.id]), {
    op: { op: 'setParam', node, param: c.id, value },
    label: `${view.content.nodes[node]?.label ?? node}: ${c.label} = ${value}`,
  })
}

/**
 * An expression (mesh_view shape, colour, motion): a text box checked as you type by the host's Rust
 * compiler (the same check the GPU path uses), with where it is wrong marked under the text. Ctrl+Enter
 * or leaving the box commits; a person may commit a wrong one (the view draws without it and says where).
 */
function exprEditor(node: string, c: ControlSpec): HTMLElement {
  const box = document.createElement('div')
  box.className = 'expr'
  const ta = document.createElement('textarea')
  ta.rows = 2; ta.spellcheck = false; ta.value = String(c.value ?? ''); ta.disabled = !c.editable
  ta.setAttribute('aria-label', c.label)
  const note = document.createElement('div')
  note.className = 'expr-note'
  const names = c.id === 'motion' ? 'p 위치 · v 속도 · r 쉬는 자리 · l 이웃 · t 시간 · s1..s4 신호' : c.id === 'world_field' ? 'p 위치 · v 속도 · r 쉬는 자리 · t 시간 · s1..s4 신호 → 이 세계의 모든 것에 더해지는 힘(가속도, m/s²)' : c.id === 'solid' ? 'p 위치 · t 시간 · s1..s4 신호 → 표면까지 거리(안쪽은 음수), 예: p.z + 1 = z −1의 바닥' : c.id === 'field' ? 'p 위치 → 0인 곳이 표면(안쪽은 음수), 예: length(p) - 1 = 공, min(…, …) = 합치기' : c.id === 'light' ? 'p 그려진 위치 · n 그려진 법선 · t 시간 · s1..s4 신호 → 빛 쪽 벡터(길이 = 세기)' : c.id === 'floor_surface' ? 'p 바닥 위의 자리(m) · t · s1..s4 · noise fbm cells → 화소마다 색' : c.id === 'floor_bump' ? 'p 바닥 위의 자리(m) · t · s1..s4 → 높이(m)' : c.id === 'surface' || c.id === 'solid_surface' ? 'p 재질 속 위치 · n 법선 · t 시간 · s1..s4 신호 · noise fbm cells → 화소마다 색(선형 rgb)' : c.id === 'emission' ? 'p 재질 속 위치 · n 법선 · t 시간 · s1..s4 신호 · noise fbm cells → 표면이 내는 빛(선형 rgb, 1 = 흰 종이 밝기)' : c.id === 'pin' ? 'p 쉬는 자리 → 0보다 크면 그 꼭짓점을 그 자리에 붙잡음, 예: p.y - 0.49 = 한 끝' : c.id === 'bump' || c.id === 'solid_bump' ? 'p 재질 속 위치 · n 법선 · t · s1..s4 · noise fbm cells → 높이(m), 기울기가 음영을 바꿈' : 'p 위치 · n 법선 · t 시간 · s1..s4 신호'
  const empty = c.id === 'shape' ? 'p = 그대로' : c.id === 'colour' ? '비우면 색조' : c.id === 'surface' || c.id === 'solid_surface' ? '비우면 고른 재질' : c.id === 'bump' || c.id === 'solid_bump' ? '비우면 매끈함' : c.id === 'pin' ? '비우면 붙잡지 않음' : c.id === 'light' ? '비우면 고정된 빛' : c.id === 'solid' ? '비우면 부딪칠 것 없음(움직임 식과 함께 씀)' : '비우면 멈춤'
  let seq = 0, timer: ReturnType<typeof setTimeout> | undefined
  const check = () => {
    const src = ta.value.trim(), my = ++seq
    if (!src || (c.id === 'shape' && src === 'p')) { note.textContent = `${empty} · ${names}`; note.classList.remove('bad'); return }
    api(`/api/field?src=${encodeURIComponent(src)}${c.id === 'shape' ? '' : c.id === 'world_field' ? '&name=motion' : c.id === 'solid' || c.id === 'field' || c.id === 'pin' ? '&type=f' : c.id === 'bump' || c.id === 'solid_bump' || c.id === 'floor_bump' ? '&type=f&name=bump' : c.id === 'surface' || c.id === 'solid_surface' || c.id === 'floor_surface' || c.id === 'emission' ? '&name=surface' : `&name=${c.id}`}`).then((r: any) => {
      if (my !== seq) return
      if (r.ok) { note.textContent = `식 맞음${r.signals?.length ? ` · 신호 s${r.signals.join(', s')}` : ''}${r.uses_time ? ' · 시간' : ''} · ${names}`; note.classList.remove('bad') }
      else {
        note.classList.add('bad')
        const at = typeof r.at === 'number' ? r.at : null
        // the text up to the error, then a marker under the position (monospace)
        note.textContent = at === null ? r.error : `${at + 1}번째 글자: ${r.error}\n${src.split('\n')[0]}\n${' '.repeat(Math.max(0, at))}^`
      }
    }, () => { if (my === seq) { note.textContent = '호스트에 닿지 않음'; note.classList.add('bad') } })
  }
  ta.oninput = () => { clearTimeout(timer); timer = setTimeout(check, 200) }
  const save = () => { if (ta.value !== String(c.value ?? '')) commit(`${c.label} = ${ta.value}`, [{ op: 'setParam', node, param: c.id, value: ta.value }]) }
  ta.onkeydown = e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save() } }
  ta.onblur = save
  box.append(ta, note)
  check()
  return box
}

/**
 * A Faust program (the faust node's code): a text box compiled by the host's Faust compiler as you type, with
 * the compiler's message, or the program's inputs, outputs and controls (k1..k4 in this order). Ctrl+Enter or
 * leaving the box commits.
 */
function faustEditor(node: string, c: ControlSpec): HTMLElement {
  const box = document.createElement('div')
  box.className = 'expr'
  const ta = document.createElement('textarea')
  ta.rows = 8; ta.spellcheck = false; ta.value = String(c.value ?? ''); ta.disabled = !c.editable
  ta.setAttribute('aria-label', c.label)
  const note = document.createElement('div')
  note.className = 'expr-note'
  let seq = 0, timer: ReturnType<typeof setTimeout> | undefined
  const check = () => {
    const my = ++seq
    api('/api/faust/check', { code: ta.value }).then((r: any) => {
      if (my !== seq) return
      if (r.ok) { note.classList.remove('bad'); note.textContent = `컴파일됨 · 입력 ${r.inputs} · 출력 ${r.outputs}${r.controls.length ? ` · ${r.controls.slice(0, 4).map((x: any, i: number) => `k${i + 1} ${x.address.split('/').at(-1)}`).join(' · ')}` : ''}` }
      else { note.classList.add('bad'); note.textContent = r.message }
    }, () => { if (my === seq) { note.textContent = '호스트에 닿지 않음'; note.classList.add('bad') } })
  }
  ta.oninput = () => { clearTimeout(timer); timer = setTimeout(check, 300) }
  const save = () => { if (ta.value !== String(c.value ?? '')) commit(`${c.label}: Faust 프로그램`, [{ op: 'setParam', node, param: c.id, value: ta.value }]) }
  ta.onkeydown = e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save() } }
  ta.onblur = save
  box.append(ta, note)
  check()
  return box
}

/** parameters whose curve editor was opened (kept across inspector redraws) */
const curvesOpen = new Set<string>()
type Region = { from_s: number; to_s: number; mode: 'set' | 'add' | 'mul' | 'ramp'; amount: number; to?: number; curve?: 'linear' | 'exp' | 'smooth' }
/**
 * The parameter over the piece's time, drawn and edited directly: the base value as a line, each time range
 * as a bar (set), a line (ramp) or a shaded band (×, +). Drag a ramp's end point (time and value; Shift:
 * value only), a bar's height or a range's edge; double-click empty time to add a ramp from the base value to
 * itself (then drag its ends); Alt+click a range to remove it. One gesture = one command (one undo step).
 * The text form (the 구간 button) stays the keyboard path.
 */
function curveEditor(node: string, c: ControlSpec, regs0: Region[]): HTMLElement {
  const cv = document.createElement('canvas')
  cv.className = 'curve'; cv.height = 64
  cv.setAttribute('aria-label', `${c.label} 시간에 따른 값 (끌어서 편집)`)
  cv.title = '끌기: 램프 끝점·막대 높이·구간 가장자리 · Shift: 값만 · 빈 곳 더블클릭: 램프 추가 · 램프 더블클릭: 직선→같은 비율(exp)→부드럽게 · Alt+클릭: 구간 지우기'
  const dur = view!.content.clock.duration_s || 1, base = Number(c.value)
  let regs: Region[] = regs0.map(r => ({ ...r }))
  let lo = 0, hi = 1
  const range = () => {
    const vals = [base, ...regs.flatMap(r => r.mode === 'set' ? [r.amount] : r.mode === 'ramp' ? [r.amount, r.to!] : r.mode === 'add' ? [base + r.amount] : [base * r.amount])]
    lo = Math.min(...vals); hi = Math.max(...vals)
    const pad = Math.max((hi - lo) * 0.2, Math.abs(base) * 0.25, 0.5); lo -= pad; hi += pad
    if (c.min !== undefined) lo = Math.max(c.min, lo)
    if (c.max !== undefined) hi = Math.min(c.max, hi)
    if (hi <= lo) hi = lo + 1
  }
  range()
  const W = () => cv.width, H = () => cv.height
  const tx = (t: number) => (t / dur) * W(), xt = (x: number) => Math.max(0, Math.min(dur, (x / W()) * dur))
  const vy = (v: number) => H() - 6 - ((v - lo) / (hi - lo)) * (H() - 12), yv = (y: number) => lo + ((H() - 6 - y) / (H() - 12)) * (hi - lo)
  const snap = (v: number) => c.type === 'integer' ? Math.round(v) : Number(v.toPrecision(4))
  const paint = () => {
    const w = Math.max(120, Math.round(cv.clientWidth || 240)); if (cv.width !== w) cv.width = w
    const g = cv.getContext('2d')!, css = getComputedStyle(document.documentElement)
    g.clearRect(0, 0, W(), H())
    g.strokeStyle = css.getPropertyValue('--line') || '#555'; g.lineWidth = 1
    g.setLineDash([3, 3]); g.beginPath(); g.moveTo(0, vy(base)); g.lineTo(W(), vy(base)); g.stroke(); g.setLineDash([])
    const ink = css.getPropertyValue('--human') || '#6cf'
    for (const r of regs) {
      const x0 = tx(r.from_s), x1 = tx(r.to_s)
      g.fillStyle = ink; g.globalAlpha = 0.12; g.fillRect(x0, 0, x1 - x0, H()); g.globalAlpha = 1
      g.strokeStyle = ink; g.lineWidth = 2; g.beginPath()
      const a = r.mode === 'set' ? r.amount : r.mode === 'ramp' ? r.amount : r.mode === 'add' ? base + r.amount : base * r.amount
      const b = r.mode === 'ramp' ? r.to! : a
      if (r.mode === 'ramp' && r.curve && r.curve !== 'linear' && !(r.curve === 'exp' && !(a * b > 0))) {
        for (let i = 0; i <= 32; i++) { const u = i / 32, v = r.curve === 'exp' ? a * Math.pow(b / a, u) : a + (b - a) * u * u * (3 - 2 * u); i ? g.lineTo(x0 + (x1 - x0) * u, vy(v)) : g.moveTo(x0, vy(v)) }
      } else { g.moveTo(x0, vy(a)); g.lineTo(x1, vy(b)) }
      g.stroke()
      g.fillStyle = ink
      for (const [x, y] of [[x0, vy(a)], [x1, vy(b)]] as const) { g.beginPath(); g.arc(x, y, 3.5, 0, Math.PI * 2); g.fill() }
    }
    g.fillStyle = css.getPropertyValue('--dim') || '#999'; g.font = '10px system-ui'
    g.fillText(`${Number(hi.toPrecision(3))}`, 2, 10); g.fillText(`${Number(lo.toPrecision(3))}`, 2, H() - 2)
  }
  // what is under the pointer: a ramp/bar end point, a bar body, a range edge
  type Hit = { i: number; what: 'a' | 'b' | 'body' | 'from' | 'to' }
  const hit = (x: number, y: number): Hit | null => {
    let best: Hit | null = null, bd = 9
    regs.forEach((r, i) => {
      const a = r.mode === 'ramp' || r.mode === 'set' ? r.amount : NaN, b = r.mode === 'ramp' ? r.to! : a
      const cand: [Hit['what'], number][] = [['a', Math.hypot(x - tx(r.from_s), y - vy(a))], ['b', Math.hypot(x - tx(r.to_s), y - vy(b))], ['from', Math.abs(x - tx(r.from_s)) + 4], ['to', Math.abs(x - tx(r.to_s)) + 4]]
      for (const [what, d] of cand) if (Number.isFinite(d) && d < bd) { bd = d; best = { i, what } }
      if (!best && x > tx(r.from_s) && x < tx(r.to_s)) best = { i, what: 'body' }
    })
    return best
  }
  const save = (label: string) => {
    const out = [...regs].sort((p, q) => p.from_s - q.from_s).map(r => ({ ...r, from_s: +r.from_s.toFixed(3), to_s: +r.to_s.toFixed(3) }))
    commit(`${c.label} 곡선 ${label}`, [{ op: 'setRegions', node, param: c.id, regions: out }])
  }
  const pos = (e: MouseEvent) => { const b = cv.getBoundingClientRect(); return { x: (e.clientX - b.left) * (cv.width / b.width), y: (e.clientY - b.top) * (cv.height / b.height) } }
  cv.addEventListener('pointerdown', e => {
    if (!c.editable) return
    const { x, y } = pos(e), h = hit(x, y)
    if (!h) return
    if (e.altKey) { regs.splice(h.i, 1); paint(); save('구간 지움'); return }
    cv.setPointerCapture(e.pointerId)
    const r = regs[h.i]!, sorted = [...regs].sort((p, q) => p.from_s - q.from_s), k = sorted.indexOf(r)
    const minT = k > 0 ? sorted[k - 1]!.to_s : 0, maxT = k < sorted.length - 1 ? sorted[k + 1]!.from_s : dur
    let moved = false
    const move = (ev: PointerEvent) => {
      moved = true
      const p = pos(ev), t = xt(p.x), v = snap(yv(p.y))
      const onlyValue = ev.shiftKey
      if ((h.what === 'a' || h.what === 'from') && !onlyValue) r.from_s = Math.max(minT, Math.min(r.to_s - 0.01, t))
      if ((h.what === 'b' || h.what === 'to') && !onlyValue) r.to_s = Math.min(maxT, Math.max(r.from_s + 0.01, t))
      if (h.what === 'a' || (h.what === 'body' && r.mode === 'set')) { if (r.mode === 'ramp' || r.mode === 'set') r.amount = v }
      if (h.what === 'b') { if (r.mode === 'ramp') r.to = v; else if (r.mode === 'set') r.amount = v }
      if (h.what === 'body' && r.mode === 'ramp') { const d = v - (r.amount + r.to!) / 2; r.amount = snap(r.amount + d); r.to = snap(r.to! + d) }
      if (r.curve === 'exp' && !(r.amount * r.to! > 0)) delete r.curve // an exp ramp cannot cross or touch zero
      paint()
    }
    const up = () => { cv.removeEventListener('pointermove', move); cv.removeEventListener('pointerup', up); if (moved) save(`${h.what === 'body' ? '높이' : '끝점'} 이동`) }
    cv.addEventListener('pointermove', move); cv.addEventListener('pointerup', up)
  })
  cv.addEventListener('dblclick', e => {
    if (!c.editable) return
    const { x } = pos(e), t = xt(x)
    // inside a ramp: its curve linear → exp (when both ends share a sign) → smooth → linear
    const inside = regs.find(r => t >= r.from_s && t <= r.to_s)
    if (inside) {
      if (inside.mode !== 'ramp') return
      const order: ('linear' | 'exp' | 'smooth')[] = inside.amount * inside.to! > 0 ? ['linear', 'exp', 'smooth'] : ['linear', 'smooth']
      const next = order[(order.indexOf(inside.curve ?? 'linear') + 1) % order.length]!
      if (next === 'linear') delete inside.curve; else inside.curve = next
      paint(); save(`모양 ${next}`); return
    }
    if (regs.length >= 32) return
    const sorted = [...regs].sort((p, q) => p.from_s - q.from_s)
    const minT = Math.max(0, ...sorted.filter(r => r.to_s <= t).map(r => r.to_s)), maxT = Math.min(dur, ...sorted.filter(r => r.from_s >= t).map(r => r.from_s))
    const half = Math.min(dur / 8, (maxT - minT) / 2)
    regs.push({ from_s: Math.max(minT, t - half), to_s: Math.min(maxT, t + half), mode: 'ramp', amount: base, to: base })
    paint(); save('램프 추가')
  })
  requestAnimationFrame(paint)
  return cv
}

type PanelControl = Extract<SurfaceControl, { kind: 'macro' | 'plane' | 'xy' }>
type Bind = { node: string; param: string }
/** a module's own panel (its parameters on this node) as a work panel (any nodes): one renderer for both */
function asWorkPanel(node: string, pn: Panel, i: number): PanelControl {
  const b = (x: { param: string }): Bind => ({ node, param: x.param })
  if (pn.kind === 'plane') return { kind: 'plane', id: `m${i}`, label: pn.title, width: b(pn.width), depth: b(pn.depth), points: pn.points.map(q => ({ label: q.label, x: b(q.x), y: b(q.y) })) }
  if (pn.kind === 'xy') return { kind: 'xy', id: `m${i}`, label: pn.title, x: b(pn.x), y: b(pn.y) }
  if (pn.kind === 'widget') throw new Error('a widget is not a work panel')
  return { kind: 'macro', id: `m${i}`, label: pn.title, bind: pn.bind.map(x => ({ node, param: x.param, from: x.from, to: x.to })) }
}

/**
 * A control outside the catalog (V2-IMPL-98): the module's own page, in a frame that can run its script but has no
 * origin (no cookies, no Table API, no parent DOM) and a policy with no network at all. It receives the values and
 * ranges of the parameters it declared and may only *ask* to set those: each request is checked here (declared,
 * numeric, finite, within range, not protected) and becomes the same commit as a slider. Anything else is ignored.
 */
function widgetEl(node: string, pn: Extract<Panel, { kind: 'widget' }>): HTMLElement {
  const box = document.createElement('div'); box.className = 'panel'; box.dataset.panel = 'widget'
  const h = document.createElement('div'); h.className = 'panel-title'; h.textContent = pn.title; box.append(h)
  const f = document.createElement('iframe'); f.className = 'panel-widget'
  f.setAttribute('sandbox', 'allow-scripts')   // no allow-same-origin: an opaque origin
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:">`
  // the page's own colour scheme, so the frame is see-through on the dark inspector (a scheme mismatch paints it white).
  // Before the module's script: WebRTC removed (the one route out CSP does not govern).
  const noRtc = `<script>for (const k of ['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCRtpSender','RTCRtpReceiver','RTCRtpTransceiver','RTCSessionDescription','RTCIceCandidate','RTCDtlsTransport','RTCIceTransport','RTCSctpTransport']) { try { Object.defineProperty(window, k, { value: undefined, writable: false, configurable: false }) } catch {} }</script>`
  const key = `${node}|${pn.file}`
  if (leftFrame.has(key)) {
    const p = document.createElement('p'); p.className = 'quiet'; p.textContent = '이 조작 화면은 자기 틀 밖으로 나가려 해서 멈췄습니다(이 작업 동안). 모듈의 값은 그대로입니다.'
    box.append(p); return box
  }
  // Table's design tokens in the frame (as MCP Apps style variables, under their standard names and Table's own) and
  // a base style in Table's type and shapes: a view looks like Table unless it chooses otherwise
  const vars = Object.entries(frameVariables()).map(([k, v]) => `${k}:${v}`).join(';')
  // what the page throws is told to Table (only the message): the view's author sees it in the capability report
  const tell = `<script>addEventListener('error',e=>parent.postMessage({type:'renat/view-error',message:String(e.message||e.error||'error').slice(0,200)},'*'));addEventListener('unhandledrejection',e=>parent.postMessage({type:'renat/view-error',message:String((e.reason&&e.reason.message)||e.reason||'rejection').slice(0,200)},'*'))</script>`
  const head = csp + '<meta http-equiv="x-dns-prefetch-control" content="off"><meta name="color-scheme" content="dark">' +
    `<style>:root{${vars}}${viewBaseCss()}</style>` + noRtc + tell
  // a view that asks for the MCP Apps SDK gets Table's copy inlined (window.McpApps), before its own script
  // (the frame joins the page only with its document set: a load before it would read as a navigation)
  // Table's type comes in with the document (a data: font: the frame loads nothing): figures and Latin as in the page
  const ready: Promise<void> = Promise.all([viewFontCss(), pn.sdk === 'mcp-apps' ? mcpAppsSdk() : Promise.resolve('')]).then(([font, sdk]) => {
    f.srcdoc = head + font + (sdk ? `<script>${sdk}</script>` : '') + (pn.html ?? '')
  })
  // the page may not leave its frame: a second load is a navigation (meta refresh, location): the frame is stopped
  let loads = 0
  f.addEventListener('load', () => {
    if (++loads < 2) return
    leftFrame.add(key); f.remove(); toast(`"${pn.title}" 조작 화면이 자기 틀 밖으로 나가려 해서 멈췄습니다`, true); void drawInspector()
  })
  // how this view behaves in the person's hands, reported to the host in small batches (V2-IMPL-118)
  const mod = view?.surfaces[node]?.module
  const use = { shown: 1, handshake: 0, held: 0, calls: 0, applied: 0, errors: {} as Record<string, number>, refused: {} as Record<string, number> }
  let useTimer = 0
  const report = () => {
    useTimer = 0
    if (!mod) return
    const body = { module: mod.hash, id: mod.id, version: mod.version, trust: mod.trust, file: pn.file, sdk: pn.sdk === 'mcp-apps', ...use }
    use.shown = use.handshake = use.held = use.calls = use.applied = 0; use.errors = {}; use.refused = {}
    void fetch('/api/views/observe', { method: 'POST', headers: { 'content-type': 'application/json', 'x-renat-human': '1' }, body: JSON.stringify(body) }).catch(() => { /* a report lost is not an edit lost */ })
  }
  const noted = () => { if (!useTimer) useTimer = window.setTimeout(report, 2000) }
  const bump = (into: Record<string, number>, k: string) => { into[k] = (into[k] ?? 0) + 1; noted() }
  // the hand comes into the view: the page loses the focus to this frame (an iframe element gets no focus event of its own)
  const handIn = () => setTimeout(() => { if (document.activeElement === f) { use.held++; noted() } }, 0)
  window.addEventListener('blur', handIn)
  noted()
  const ctl = (id: string) => view?.surfaces[node]?.controls.find(c => c.id === id)
  const state = () => ({ type: 'state', params: Object.fromEntries(pn.binds.map(id => [id, { value: ctl(id)?.value, min: ctl(id)?.min, max: ctl(id)?.max, label: ctl(id)?.label, protected: ctl(id)?.protected }])) })
  // its own outputs, as the inspector's lanes have them (≤ 1500 min/max buckets), read-only
  const outputs = () => ({ type: 'outputs', duration_s: render?.clock.duration_s, outputs: Object.fromEntries((pn.reads ?? []).map(id => {
    const o = render?.nodes[node]?.outputs[id]
    return [id, o && o.kind === 'signal' ? { length: o.length, min: o.min, max: o.max, lo: o.lo, hi: o.hi, last: o.last } : null]
  })) })
  // a page may ask only while the person's hand is in it: the frame has the focus (a click or touch in it gave it;
  // a page cannot take it for itself) — not at load, not from the background, not after the hand left
  const held = () => document.activeElement === f
  // requests are gathered and written at most every 150 ms as one edit (a page cannot flood the history)
  let pending: Record<string, Op> = {}, flush = 0
  const write = () => {
    flush = 0
    const ops = Object.values(pending); pending = {}
    if (ops.length && held()) void commit(`${pn.title}`, ops)
  }
  // the bound values, checked and clamped, as edits (the same rules for both dialects)
  const asOps = (values: Record<string, unknown>): Op[] => {
    const ops: Op[] = []
    for (const [id, v] of Object.entries(values).slice(0, 16)) {
      const c = ctl(id)
      if (!pn.binds.includes(id) || !c || c.protected || (c.type !== 'number' && c.type !== 'integer') || typeof v !== 'number' || !Number.isFinite(v)) continue
      const lo = Number(c.min ?? -Infinity), hi = Number(c.max ?? Infinity)
      ops.push({ op: 'setParam', node, param: id, value: c.type === 'integer' ? Math.round(Math.min(hi, Math.max(lo, v))) : +Math.min(hi, Math.max(lo, v)).toFixed(4) } as Op)
    }
    return ops
  }
  const queue = (ops: Op[]) => { for (const o of ops) pending[(o as { param: string }).param] = o; if (ops.length && !flush) flush = window.setTimeout(write, 150) }
  const holdGesture = (active: boolean) => {
    if (active && !held()) return
    // at most 10 s at a time, so a page that never lets go cannot freeze the inspector
    widgetGesture = active ? Date.now() + 10_000 : 0
    if (!widgetGesture && inspectorWaiting) { inspectorWaiting = false; setTimeout(() => { if (!widgetGesture) void drawInspector() }, 0) }
    if (widgetGesture) setTimeout(() => { if (widgetGesture && widgetGesture <= Date.now() && inspectorWaiting) { widgetGesture = 0; inspectorWaiting = false; void drawInspector() } }, 10_050)
  }
  // MCP Apps (io.modelcontextprotocol/ui, spec 2026-01-26): a page written for any MCP Apps host, or with its SDK,
  // runs here. The node is its "tool": tool-input = the bound values, tool-result = values + its own outputs; the
  // page changes values by calling the tool `set_params`, under the same rules (in hand, declared, in range).
  const send = (m: unknown) => f.contentWindow?.postMessage(m, '*')
  const values = () => Object.fromEntries(pn.binds.map(id => [id, ctl(id)?.value]))
  const toolSchema = { name: 'set_params', description: `Set ${pn.binds.join(', ')} of ${view?.content.nodes[node]?.label ?? node} (a person's edit; only while the person's hand is in this view)`,
    inputSchema: { type: 'object', properties: { values: { type: 'object', properties: Object.fromEntries(pn.binds.map(id => [id, { type: 'number', ...(ctl(id)?.min !== undefined ? { minimum: Number(ctl(id)!.min) } : {}), ...(ctl(id)?.max !== undefined ? { maximum: Number(ctl(id)!.max) } : {}) }])) } }, required: ['values'] } }
  const rpc = (d: { id?: number | string; method?: string; params?: any }) => {
    const reply = (result: unknown) => d.id !== undefined && send({ jsonrpc: '2.0', id: d.id, result })
    const fail = (message: string, code = -32000) => d.id !== undefined && send({ jsonrpc: '2.0', id: d.id, error: { code, message } })
    switch (d.method) {
      case 'ui/initialize': {
        const w = f.getBoundingClientRect().width
        return reply({ protocolVersion: '2026-01-26', hostInfo: { name: 'RENAT Table', version: '2' },
          hostCapabilities: { serverTools: {}, logging: {}, sandbox: { permissions: {}, csp: {} } },
          hostContext: { toolInfo: { id: node, tool: toolSchema }, theme: 'dark', styles: { variables: mcpStyleVariables() }, displayMode: 'inline', availableDisplayModes: ['inline'],
            containerDimensions: { width: Math.round(w), maxHeight: 600 }, locale: navigator.language, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            platform: 'web', deviceCapabilities: { touch: navigator.maxTouchPoints > 0, hover: matchMedia('(hover: hover)').matches } } })
      }
      case 'ui/notifications/initialized':
        use.handshake++; noted()
        send({ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: { values: values() } } })
        send({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [{ type: 'text', text: JSON.stringify(values()) }], structuredContent: { params: state().params, ...(pn.reads?.length ? { outputs: outputs().outputs, duration_s: render?.clock.duration_s } : {}) } } })
        return
      case 'tools/list': return reply({ tools: [toolSchema] })
      case 'tools/call': {
        use.calls++; noted()
        if (d.params?.name !== 'set_params') { bump(use.refused, `unknown tool ${String(d.params?.name).slice(0, 40)}`); return fail(`only set_params is offered here`, -32601) }
        if (!held()) { bump(use.refused, 'called while no hand was in the view'); return fail('not now: the person\'s hand is not in this view') }
        const ops = asOps(d.params?.arguments?.values ?? {})
        if (!ops.length) bump(use.refused, 'nothing settable in the call (values must be numbers, for declared, unprotected values)')
        use.applied += ops.length
        queue(ops)
        return reply({ content: [{ type: 'text', text: ops.length ? `set ${ops.map(o => (o as { param: string }).param).join(', ')}` : 'nothing to set' }], structuredContent: { applied: Object.fromEntries(ops.map(o => [(o as any).param, (o as any).value])) } })
      }
      case 'ui/notifications/size-changed': { const hgt = Number(d.params?.height); if (Number.isFinite(hgt)) f.style.height = `${Math.max(60, Math.min(600, Math.round(hgt)))}px`; return }
      case 'ui/request-display-mode': return reply({ mode: 'inline' })
      case 'ui/update-model-context': return reply({})   // kept nowhere yet: the view may not speak to a model through Table
      case 'ui/open-link': return fail('the workspace opens no links (it has no outside network)')
      case 'ui/message': return fail('a view does not speak in the conversation')
      case 'ping': return reply({})
      case 'renat/notifications/gesture': return holdGesture(d.params?.active === true)
      case 'notifications/message': return
      default: return d.id !== undefined ? fail(`method not offered: ${String(d.method).slice(0, 60)}`, -32601) : undefined
    }
  }
  const onMsg = (e: MessageEvent) => {
    if (e.source !== f.contentWindow) return
    const d = e.data as { type?: string; values?: Record<string, unknown>; jsonrpc?: string }
    if (d && d.jsonrpc === '2.0') return rpc(d as any)
    if ((d as { type?: string })?.type === 'renat/view-error') { const m = String((d as { message?: unknown }).message ?? '').slice(0, 200); bump(use.errors, m); showTrouble(); return }
    if (d?.type === 'gesture') return holdGesture((d as { active?: unknown }).active === true)
    if (d?.type === 'ready') { f.contentWindow?.postMessage(state(), '*'); if (pn.reads?.length) f.contentWindow?.postMessage(outputs(), '*'); return }
    if (d?.type !== 'set' || !d.values || typeof d.values !== 'object' || !held()) return
    use.calls++
    const ops = asOps(d.values); use.applied += ops.length; noted()
    queue(ops)
  }
  // the person sees why a view does not answer: what it threw, said once under it, quietly
  const trouble = document.createElement('p'); trouble.className = 'quiet view-trouble'; trouble.hidden = true
  const showTrouble = () => {
    const errs = Object.keys(use.errors)
    if (!errs.length) return
    trouble.hidden = false
    trouble.textContent = `이 조작 화면에서 오류가 났습니다: ${errs[0]}${errs.length > 1 ? ` 외 ${errs.length - 1}개` : ''}. 기록되어 화면을 만든 쪽(사람이나 AI)이 볼 수 있습니다.`
  }
  window.addEventListener('message', onMsg)
  // the frame leaves with its panel: the listener goes when the frame is no longer in the page
  const gone = new MutationObserver(() => { if (!f.isConnected) { window.removeEventListener('message', onMsg); window.removeEventListener('blur', handIn); gone.disconnect(); if (useTimer) { clearTimeout(useTimer); report() } } })
  const watch = () => gone.observe(document.body, { childList: true, subtree: true })   // from when the frame is in the page
  void ready.then(() => { box.append(f, trouble); watch() })
  return box
}

/**
 * A panel invented for a purpose (V2-IMPL-92): a floor plan, a pad, a meaning handle. A module may ship one
 * (surface.json); a person keeps it in the work, where it is theirs to edit, combine across nodes and remove. Every
 * handle writes its parameters through the same commit as a slider (undo, protection and history alike).
 */
function panelEl(pn: PanelControl, extra?: HTMLElement): HTMLElement {
  const box = document.createElement('div'); box.className = 'panel'; box.dataset.panel = pn.kind
  const h = document.createElement('div'); h.className = 'panel-title'; h.textContent = pn.label || pn.kind; box.append(h)
  const ctl = (b: Bind) => view?.surfaces[b.node]?.controls.find(c => c.id === b.param)
  const val = (b: Bind) => Number(ctl(b)?.value ?? ctl(b)?.default ?? 0)
  const locked = (bs: Bind[]) => bs.some(b => ctl(b)?.protected)
  const set = (label: string, vals: [Bind, number][]) => {
    const ops = vals.filter(([b]) => ctl(b) && !ctl(b)!.protected).map(([b, v]) => ({ op: 'setParam', node: b.node, param: b.param, value: ctl(b)?.type === 'integer' ? Math.round(v) : +v.toFixed(3) } as Op))
    if (ops.length) void commit(label, ops)
  }
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg')
  const W = 240, H = 170
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('class', 'panel-svg')
  const el = (t: string, a: Record<string, string | number>) => { const e = document.createElementNS(NS, t); for (const [k, v] of Object.entries(a)) e.setAttribute(k, String(v)); return e }
  const drag = (handle: SVGElement, move: (x: number, y: number) => void, done: () => void) => {
    handle.style.cursor = 'grab'
    handle.addEventListener('pointerdown', ev => {
      ev.preventDefault(); handle.setPointerCapture(ev.pointerId)
      const r = svg.getBoundingClientRect(), at = (e: PointerEvent) => move(((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H)
      const mv = (e: PointerEvent) => at(e)
      handle.addEventListener('pointermove', mv)
      handle.addEventListener('pointerup', () => { handle.removeEventListener('pointermove', mv); done() }, { once: true })
    })
  }
  if (pn.kind === 'plane') {
    const binds = [pn.width, pn.depth, ...pn.points.flatMap(q => [q.x, q.y])]
    const maxW = Number(ctl(pn.width)?.max ?? 40), maxD = Number(ctl(pn.depth)?.max ?? 40)
    let w = val(pn.width), d = val(pn.depth)
    // the room as it is fills about 60 % of the plan, so it can be dragged bigger (or smaller) from there
    const sc = Math.min((W - 20) / (w * 1.6), (H - 20) / (d * 1.6))
    const rect = el('rect', { x: 10, y: 10, width: w * sc, height: d * sc, class: 'panel-room' })
    const corner = el('rect', { x: 10 + w * sc - 5, y: 10 + d * sc - 5, width: 10, height: 10, class: 'panel-handle' })
    const size = el('text', { x: 14, y: 24, class: 'panel-label' }); size.textContent = `${w.toFixed(1)} × ${d.toFixed(1)} m`
    svg.append(rect, size)
    for (const q of pn.points) {
      const fx = val(q.x), fy = val(q.y)
      const c = el('circle', { cx: 10 + fx * w * sc, cy: 10 + fy * d * sc, r: 7, class: 'panel-point' })
      const t = el('text', { x: 10 + fx * w * sc + 9, y: 10 + fy * d * sc + 4, class: 'panel-label' }); t.textContent = q.label ?? ''
      svg.append(c, t)
      let nx = fx, ny = fy
      if (!locked([q.x, q.y])) drag(c, (x, y) => {
        nx = Math.min(1, Math.max(0, (x - 10) / (w * sc))); ny = Math.min(1, Math.max(0, (y - 10) / (d * sc)))
        c.setAttribute('cx', String(10 + nx * w * sc)); c.setAttribute('cy', String(10 + ny * d * sc)); t.setAttribute('x', String(10 + nx * w * sc + 9)); t.setAttribute('y', String(10 + ny * d * sc + 4))
      }, () => set(`${pn.label}: ${q.label ?? ''}`, [[q.x, nx], [q.y, ny]]))
    }
    svg.append(corner)
    if (!locked([pn.width, pn.depth])) drag(corner, (x, y) => {
      w = Math.min(maxW, Math.max(Number(ctl(pn.width)?.min ?? 1), (x - 10) / sc)); d = Math.min(maxD, Math.max(Number(ctl(pn.depth)?.min ?? 1), (y - 10) / sc))
      rect.setAttribute('width', String(w * sc)); rect.setAttribute('height', String(d * sc)); corner.setAttribute('x', String(10 + w * sc - 5)); corner.setAttribute('y', String(10 + d * sc - 5))
      size.textContent = `${w.toFixed(1)} × ${d.toFixed(1)} m`
    }, () => set(`${pn.label}: 크기`, [[pn.width, w], [pn.depth, d]]))
    box.append(svg)
    box.title = locked(binds) ? '보호된 값이 있어 일부 손잡이는 움직이지 않습니다' : '점과 모서리를 끌어 바꿉니다'
  } else if (pn.kind === 'xy') {
    const range = (b: Bind) => [Number(ctl(b)?.min ?? 0), Number(ctl(b)?.max ?? 1)] as const
    const [x0, x1] = range(pn.x), [y0, y1] = range(pn.y)
    let fx = (val(pn.x) - x0) / (x1 - x0 || 1), fy = (val(pn.y) - y0) / (y1 - y0 || 1)
    svg.append(el('rect', { x: 10, y: 10, width: W - 20, height: H - 20, class: 'panel-room' }))
    const c = el('circle', { cx: 10 + fx * (W - 20), cy: 10 + (1 - fy) * (H - 20), r: 8, class: 'panel-point' })
    svg.append(c)
    if (!locked([pn.x, pn.y])) drag(c, (x, y) => {
      fx = Math.min(1, Math.max(0, (x - 10) / (W - 20))); fy = Math.min(1, Math.max(0, 1 - (y - 10) / (H - 20)))
      c.setAttribute('cx', String(10 + fx * (W - 20))); c.setAttribute('cy', String(10 + (1 - fy) * (H - 20)))
    }, () => set(pn.label ?? 'xy', [[pn.x, x0 + fx * (x1 - x0)], [pn.y, y0 + fy * (y1 - y0)]]))
    box.append(svg)
  } else {
    // where the parameters are now along the meaning (their mean position between from and to)
    const at = pn.bind.map(b => (b.to === b.from ? 0 : (val(b) - b.from) / (b.to - b.from)))
    const r = document.createElement('input'); r.type = 'range'; r.min = '0'; r.max = '1'; r.step = '0.01'
    r.value = String(Math.min(1, Math.max(0, at.reduce((a, b) => a + b, 0) / Math.max(1, at.length))))
    r.disabled = locked(pn.bind)
    r.onchange = () => { const t = Number(r.value); set(`${pn.label} ${Math.round(t * 100)}%`, pn.bind.map(b => [b, b.from + t * (b.to - b.from)])) }
    const what = document.createElement('div'); what.className = 'quiet'; what.textContent = pn.bind.map(b => `${b.node}.${b.param}`).join(' · ')
    box.append(r, what)
  }
  if (extra) box.append(extra)
  return box
}

function controlEl(node: string, c: ControlSpec): HTMLElement {
  const row = document.createElement('div')
  row.className = 'ctl' + (c.protected ? ' locked' : '')
  row.dataset.param = c.id
  const label = document.createElement('label')
  label.textContent = c.label
  label.title = `${c.id} · ${c.update === 'live' ? '실시간 반영' : '재시작 필요'}${c.modulatable ? ' · 모듈레이션 가능' : ''}`
  const lock = document.createElement('button')
  lock.className = 'lock' + (c.protected ? ' on' : '')
  lock.textContent = c.protected ? '보호됨' : '보호'
  // the row's secondary tools in one quiet group: shown when in use, and on hover or keyboard focus otherwise
  // (progressive disclosure; nothing removed, every tool one Tab away)
  const tools = document.createElement('span'); tools.className = 'ptools'; tools.append(lock)
  lock.title = c.protected ? '보호 해제 (사람만 가능)' : 'AI와 자동화가 바꾸지 못하게 보호'
  lock.onclick = () => {
    const n = view!.content.nodes[node]!
    const next = c.protected ? n.protected.filter(p => p !== c.id) : [...n.protected, c.id]
    commit(`${n.label}: ${c.label} ${c.protected ? '보호 해제' : '보호'}`, [{ op: 'setProtected', node, params: next }])
  }
  if (c.control === 'toggle') {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = Boolean(c.value)
    box.disabled = !c.editable
    box.onchange = () => commit(`${c.label} = ${box.checked}`, [{ op: 'setParam', node, param: c.id, value: box.checked }])
    row.append(label, box, tools)
    return row
  }
  if (c.control === 'select') {
    const sel = document.createElement('select')
    for (const ch of c.choices ?? []) { const o = document.createElement('option'); o.value = String(ch); o.textContent = String(ch); sel.append(o) }
    sel.value = String(c.value)
    sel.disabled = !c.editable
    sel.onchange = () => commit(`${c.label} = ${sel.value}`, [{ op: 'setParam', node, param: c.id, value: sel.value }])
    row.append(label, sel, tools)
    return row
  }
  const fieldShape = c.id === 'field' && view?.content.modules[view?.content.nodes[node]?.module ?? '']?.id === 'renat.prim.field_mesh'
  if (fieldShape || (isMeshView(node) && (c.id === 'shape' || c.id === 'colour' || c.id === 'motion' || c.id === 'light' || c.id === 'solid' || c.id === 'surface' || c.id === 'bump' || c.id === 'solid_surface' || c.id === 'solid_bump' || c.id === 'pin' || c.id === 'floor_surface' || c.id === 'floor_bump' || c.id === 'emission' || c.id === 'world_field'))) { row.append(label, exprEditor(node, c), tools); row.classList.add('expr-row'); return row }
  if (c.id === 'code' && view?.content.modules[view.content.nodes[node]?.module ?? '']?.id === 'renat.prim.faust') { row.append(label, faustEditor(node, c), tools); row.classList.add('expr-row'); return row }
  const numIn = document.createElement('input')
  numIn.type = c.control === 'text' ? 'text' : 'number'
  if (c.control === 'text') numIn.className = 'wide' // a list of values (step sequencer) needs room
  numIn.value = String(c.value)
  numIn.disabled = !c.editable
  if (c.step) numIn.step = String(c.step || 'any')
  else numIn.step = 'any'
  numIn.onchange = () => {
    const v = c.control === 'text' ? numIn.value : Number(numIn.value)
    commit(`${c.label} = ${v}`, [{ op: 'setParam', node, param: c.id, value: v as number }])
  }
  // direct manipulation: drag on the label to scrub the value (Shift = fine)
  if (c.control !== 'text' && c.editable) {
    label.classList.add('scrub')
    label.addEventListener('pointerdown', e => {
      label.setPointerCapture(e.pointerId)
      const x0 = e.clientX, v0 = Number(c.value)
      const span = c.min !== undefined && c.max !== undefined ? c.max - c.min : Math.max(1, Math.abs(v0) * 4)
      const move = (ev: PointerEvent) => {
        let v = v0 + ((ev.clientX - x0) / 300) * span * (ev.shiftKey ? 0.1 : 1)
        if (c.min !== undefined) v = Math.max(c.min, v)
        if (c.max !== undefined) v = Math.min(c.max, v)
        v = c.type === 'integer' ? Math.round(v) : Number(v.toPrecision(5))
        numIn.value = String(v)
        sendParam(node, c, v)
      }
      const up = () => { label.removeEventListener('pointermove', move); label.removeEventListener('pointerup', up) }
      label.addEventListener('pointermove', move)
      label.addEventListener('pointerup', up)
    })
  }
  const unit = document.createElement('span')
  unit.className = 'unit'
  unit.textContent = c.unit ?? ''
  label.append(' ', unit)
  // Relative Override: the human's ratio or offset on top of the base value (others may change the base)
  const ovr = view?.content.nodes[node]?.overrides?.[c.id]
  const rel = document.createElement('button')
  rel.className = 'rel' + (ovr ? ' on' : '')
  const ovrText = (o: typeof ovr) => !o ? '' : o.mode === 'mul' ? `x${o.amount}` : o.mode === 'add' ? `${o.amount >= 0 ? '+' : ''}${o.amount}` : `map ${o.points.map(p => `${p[0]}:${p[1]}`).join(', ')}`
  rel.textContent = ovr ? (ovr.mode === 'map' ? 'f(x)' : ovrText(ovr).replace(/^x/, '×')) : '비율'
  rel.title = ovr ? `사용값 ${fmt(Number(usedValue(node, c, Number(c.value))))} = ${ovr.mode === 'map' ? `기본값 ${c.value}을(를) 고정 매핑(${ovrText(ovr)})에 넣은 값` : `기본값 ${c.value} ${ovrText(ovr)}`}. 기본값이 바뀌어도 유지됩니다(사람만 바꿈). 누르면 고치거나 해제`
    : '기본값 대비 비율(x1.5), 차이(+100), 또는 고정 매핑(map 0:0, 100:50, 1000:2000)을 겁니다. 기본값이 바뀌어도 유지됩니다'
  if (c.control === 'text' || !c.editable) rel.disabled = true
  rel.onclick = () => {
    const t = prompt('기본값 대비: x1.5 (비율) · +100 / -20 (차이) · map 0:0, 100:50, 1000:2000 (고정 매핑, 입력:출력). 비우면 해제', ovrText(ovr) || 'x1.5')
    if (t === null) return
    if (!t.trim()) { if (ovr) commit(`${c.label} 비율 해제`, [{ op: 'clearOverride', node, param: c.id }]); return }
    const mm = /^\s*map\s+(.+)$/i.exec(t)
    if (mm) {
      const points = mm[1]!.split(',').map(x => x.trim().split(':').map(Number) as [number, number])
      if (points.length < 2 || points.some(p => p.length !== 2 || !p.every(Number.isFinite))) return toast('map 입력:출력, 입력:출력 … 처럼 적어 주세요', true)
      return commit(`${c.label} 매핑 ${points.length}점`, [{ op: 'setOverride', node, param: c.id, mode: 'map', fn: 'map-linear/1', points }])
    }
    const m = /^\s*([x×*+-])\s*(-?[\d.]+(?:e-?\d+)?)\s*$/i.exec(t)
    if (!m) return toast('x1.5 · +100 · map 0:0, 100:50 처럼 적어 주세요', true)
    const mode = '+-'.includes(m[1]!) ? 'add' as const : 'mul' as const, amount = Number(m[1] === '-' ? '-' + m[2] : m[2])
    commit(`${c.label} ${mode === 'mul' ? '×' : '+'}${amount}`, [{ op: 'setOverride', node, param: c.id, mode, amount }])
  }
  // Regional Override: values only within time ranges of the timeline (batch and realtime switch at the same sample)
  const regs = view?.content.nodes[node]?.regions?.[c.id] ?? []
  const reg = document.createElement('button')
  reg.className = 'reg' + (regs.length ? ' on' : '')
  reg.textContent = regs.length ? `구간 ${regs.length}` : '구간'
  const fmtR = (r: any) => r.mode === 'ramp' ? `${r.from_s}-${r.to_s}=${r.amount}~${r.to}${r.curve && r.curve !== 'linear' ? ` ${r.curve}` : ''}` : `${r.from_s}-${r.to_s}${r.mode === 'set' ? '=' : r.mode === 'mul' ? '*' : '+'}${r.amount}`
  reg.title = regs.length ? `시간 구간 값: ${regs.map(fmtR).join('; ')} (초). 누르면 고치거나 비워서 해제` : '시간 구간에서만 값을 바꿉니다: 예) 2-4=2000; 5-6*0.5; 0-8=200~4000 (8초 동안 200에서 4000으로); 0-8=200~4000 exp (같은 비율로); 0-2=0~1 smooth (부드럽게) (초)'
  if (c.control === 'text' || !c.editable || c.update !== 'live' || view?.surfaces[node]?.module.runtime !== 'native') reg.disabled = true
  reg.onclick = () => {
    const t = prompt('시간 구간(초)별 값: 2-4=2000 (값), 5-6*0.5 (배), 1-3+100 (더함), 0-8=200~4000 (직선으로 바뀜, 뒤에 exp: 같은 비율로, smooth: 부드럽게). ;로 여럿. 비우면 해제', regs.map(fmtR).join('; '))
    if (t === null) return
    const parts = t.split(';').map(x => x.trim()).filter(Boolean)
    const out: Region[] = []
    for (const p of parts) {
      const m = /^([\d.]+)\s*-\s*([\d.]+)\s*([=*+])\s*(-?[\d.]+(?:e-?\d+)?)(?:\s*~\s*(-?[\d.]+(?:e-?\d+)?)(?:\s+(linear|exp|smooth))?)?$/i.exec(p)
      if (!m || (m[5] !== undefined && m[3] !== '=')) return toast(`"${p}" 를 읽지 못했습니다. 예) 2-4=2000, 0-8=200~4000, 0-8=200~4000 exp`, true)
      if (m[5] !== undefined) out.push({ from_s: Number(m[1]), to_s: Number(m[2]), mode: 'ramp', amount: Number(m[4]), to: Number(m[5]), ...(m[6] && m[6].toLowerCase() !== 'linear' ? { curve: m[6].toLowerCase() as 'exp' | 'smooth' } : {}) })
      else out.push({ from_s: Number(m[1]), to_s: Number(m[2]), mode: m[3] === '=' ? 'set' : m[3] === '*' ? 'mul' : 'add', amount: Number(m[4]) })
    }
    commit(out.length ? `${c.label} 구간 ${out.map(fmtR).join('; ')}` : `${c.label} 구간 해제`, [{ op: 'setRegions', node, param: c.id, regions: out }])
  }
  // a tool that cannot apply now stays, greyed, with its reason in the tooltip: the person learns it exists (as a
  // disabled menu item teaches more than a missing one)
  tools.append(rel, reg)
  row.append(label, numIn, tools)
  // the curve over time: shown when the parameter has ranges, or opened with 곡선
  if (!reg.disabled && view) {
    const key = `${node}\n${c.id}`
    if (regs.length || curvesOpen.has(key)) row.append(curveEditor(node, c, regs as any))
    else {
      const open = document.createElement('button'); open.className = 'curve-open'; open.textContent = '곡선'
      open.title = '이 값을 시간에 따라 바꾸는 곡선을 화면에서 그립니다'
      open.onclick = () => { curvesOpen.add(key); row.append(curveEditor(node, c, [])); open.remove() }
      tools.append(open)
    }
  }
  if (c.control === 'slider') {
    const r = document.createElement('input')
    r.type = 'range'
    r.min = '0'; r.max = '1000'
    r.value = String(Math.round(controlValueToSlider(c, Number(c.value)) * 1000))
    r.disabled = !c.editable
    r.setAttribute('aria-label', c.label)
    r.oninput = () => {
      const v = sliderToValue(c, Number(r.value) / 1000)
      numIn.value = String(v)
      sendParam(node, c, v)
    }
    row.append(r)
  }
  return row
}

/**
 * A person shapes a meaning handle by showing it (V2-IMPL-92): put the values where "bare" should be and press
 * 처음, where "furnished" should be and press 끝; add any number parameter of the selected node. One putSurface each.
 */
function macroEditor(s: SurfaceDoc, ctl: Extract<SurfaceControl, { kind: 'macro' }>): HTMLElement {
  const row = document.createElement('div'); row.className = 'panel-edit'
  const now = (b: { node: string; param: string }) => Number(view?.surfaces[b.node]?.controls.find(c => c.id === b.param)?.value ?? NaN)
  const put = (label: string, bind: typeof ctl.bind) => commit(label, [{ op: 'putSurface', surface: { ...s, controls: s.controls.map(c => (c.id === ctl.id ? { ...ctl, bind } : c)) } } as Op])
  const mk = (t: string, title: string, f: () => void) => { const b = document.createElement('button'); b.textContent = t; b.title = title; b.onclick = f; return b }
  row.append(mk('처음 = 지금 값', '지금 값들을 이 손잡이의 왼쪽 끝으로 삼습니다', () => put(`${ctl.label ?? s.title}: 처음`, ctl.bind.map(b => ({ ...b, from: Number.isFinite(now(b)) ? now(b) : b.from })))),
    mk('끝 = 지금 값', '지금 값들을 이 손잡이의 오른쪽 끝으로 삼습니다', () => put(`${ctl.label ?? s.title}: 끝`, ctl.bind.map(b => ({ ...b, to: Number.isFinite(now(b)) ? now(b) : b.to })))))
  const sel = selected ? view?.surfaces[selected]?.controls.filter(c => (c.type === 'number' || c.type === 'integer') && !ctl.bind.some(b => b.node === selected && b.param === c.id)) ?? [] : []
  if (selected && sel.length) {
    const pick = document.createElement('select'); pick.className = 'panel-add'
    for (const c of sel) { const o = document.createElement('option'); o.value = c.id; o.textContent = `${selected}.${c.label}`; pick.append(o) }
    row.append(pick, mk('값 더하기', '고른 노드의 이 값을 손잡이에 더합니다(처음·끝은 지금 값)', () => {
      const v = Number(sel.find(c => c.id === pick.value)?.value ?? 0)
      void put(`${ctl.label ?? s.title}: ${selected}.${pick.value} 더함`, [...ctl.bind, { node: selected!, param: pick.value, from: v, to: v }])
    }))
  }
  return row
}

function drawPanels(root: HTMLElement) {
  if (!view) return
  for (const s of Object.values(view.content.surfaces) as SurfaceDoc[]) {
    const box = document.createElement('div')
    box.className = 'panel'
    box.innerHTML = `<h3></h3>`
    box.querySelector('h3')!.textContent = `${s.title}`
    box.title = `만든 주체: ${s.origin}`
    for (const ctl of s.controls) {
      if (ctl.kind === 'macro') { box.append(panelEl({ ...ctl, label: ctl.label ?? s.title }, macroEditor(s, ctl))); continue }
      if (ctl.kind === 'plane' || ctl.kind === 'xy') { box.append(panelEl({ ...ctl, label: ctl.label ?? s.title } as PanelControl)); continue }
      if (ctl.kind === 'scope') continue
      const surf = view.surfaces[ctl.bind.node]
      const c = surf?.controls.find(x => x.id === ctl.bind.param)
      if (c) box.append(controlEl(ctl.bind.node, { ...c, label: ctl.label ?? c.label }))
    }
    const rm = document.createElement('button')
    rm.textContent = '패널 닫기'
    rm.onclick = () => commit(`패널 ${s.title} 제거`, [{ op: 'removeSurface', id: s.id }])
    box.append(rm)
    root.append(box)
  }
}

/** the MCP Apps SDK served with the page (scripts/build-ui.ts), fetched once */
let sdkText: Promise<string> | null = null
const mcpAppsSdk = () => (sdkText ??= fetch('mcp-apps-sdk.js').then(r => (r.ok ? r.text() : '')))
/** The views' type as a style block with a data: font (fonts/TableViewSans-latin.woff2, 32 KB), read once. */
let viewFont: Promise<string> | null = null
const viewFontCss = () => (viewFont ??= fetch('fonts/TableViewSans-latin.woff2').then(r => (r.ok ? r.arrayBuffer() : null)).then(b => {
  if (!b) return ''
  let bin = ''; const a = new Uint8Array(b)
  for (let i = 0; i < a.length; i += 32768) bin += String.fromCharCode(...a.subarray(i, i + 32768))
  return `<style>@font-face{font-family:"Table View Sans";src:url(data:font/woff2;base64,${btoa(bin)}) format("woff2");font-weight:45 920;font-display:block}:root{--font-sans:"Table View Sans",${getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim() || 'system-ui, sans-serif'}}</style>`
}).catch(() => ''))
/** a module's page is mid-gesture (it said so): the inspector waits, so the frame is not rebuilt under the hand */
let widgetGesture = 0, inspectorWaiting = false
/** module pages that tried to navigate their frame: stopped for this session */
const leftFrame = new Set<string>()
/** Nothing selected: the inspector shows the work itself (V2-IMPL-117), as a document's properties show when no
 *  layer is selected (Figma, Keynote, Bitwig's project panel). Its name, its length and its rates were only
 *  reachable by writing Act text; what it is made of is counted by kind, each kind one click from its nodes. */
function workInspector(v: View): HTMLElement {
  const box = document.createElement('div'); box.className = 'work-inspector'
  const h = document.createElement('h2'); h.textContent = '이 작품'
  const c = v.content.clock
  const field = (label: string, unit: string, value: string, tip: string, apply: (raw: string) => Op | null, wide = false) => {
    const row = document.createElement('div'); row.className = 'ctl wctl'
    const l = document.createElement('label'); l.textContent = label; l.title = tip
    const inp = document.createElement('input'); inp.type = wide ? 'text' : 'number'; inp.value = value; inp.setAttribute('aria-label', label)
    if (wide) inp.className = 'wide'
    const u = document.createElement('span'); u.className = 'unit'; u.textContent = unit
    const go = () => { if (inp.value === value) return; const op = apply(inp.value.trim()); if (op) void commit(`작품: ${label}`, [op]); else { inp.value = value; toast(`${label}: 쓸 수 없는 값입니다`, true) } }
    inp.addEventListener('change', go); inp.addEventListener('keydown', e => { if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') { inp.value = value; inp.blur() } })
    row.append(l, inp, u); return row
  }
  const clockOp = (k: 'duration_s' | 'rate_hz' | 'audio_hz', x: number): Op | null => {
    if (!Number.isFinite(x) || x <= 0) return null
    const next = { ...c, [k]: k === 'audio_hz' ? Math.round(x) : x }
    return { op: 'setClock', rate_hz: next.rate_hz, duration_s: next.duration_s, ...(next.audio_hz ? { audio_hz: next.audio_hz } : {}), ...(next.frame_hz ? { frame_hz: next.frame_hz } : {}) } as Op
  }
  box.append(h,
    field('이름', '', v.content.title, '작품의 이름. 시작 화면과 창 제목에 씁니다', t => t && t.length <= 200 ? { op: 'setTitle', title: t } as Op : null, true),
    field('길이', 's', String(c.duration_s), '작품 전체의 길이(초)', t => clockOp('duration_s', Number(t))),
    field('제어 표본률', 'Hz', String(c.rate_hz), '제어 신호를 계산하는 빠르기(초당 횟수)', t => clockOp('rate_hz', Number(t))),
    field('오디오 표본률', 'Hz', String(c.audio_hz ?? 48000), '소리를 계산하는 빠르기. 보통 48000', t => clockOp('audio_hz', Number(t))))
  // what the work is made of, by kind: each kind selects its first node (the graph shows where)
  const kinds = new Map<string, string[]>()
  for (const [id, s] of Object.entries(v.surfaces)) { const k = s.module.id.split('.').at(-1) ?? s.module.id; kinds.set(k, [...(kinds.get(k) ?? []), id]) }
  if (kinds.size) {
    const h3 = document.createElement('h3'); h3.textContent = `구성 · 노드 ${Object.keys(v.content.nodes).length}개`
    const ul = document.createElement('ul'); ul.className = 'kinds'
    for (const [k, ids] of [...kinds].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
      const li = document.createElement('li'); const b = document.createElement('button'); b.type = 'button'; b.className = 'ghost'
      b.textContent = k; const n = document.createElement('span'); n.className = 'unit'; n.textContent = String(ids.length)
      b.append(' ', n); b.title = ids.map(id => v.content.nodes[id]?.label || id).join(', ')
      b.onclick = () => { const i = ids.indexOf(selected ?? '') ; select(ids[(i + 1) % ids.length]!) }
      li.append(b); ul.append(li)
    }
    box.append(h3, ul)
  }
  const p = document.createElement('p'); p.className = 'quiet'
  p.textContent = '노드나 결과를 고르면 그 조작 도구가 여기에 나옵니다.'
  box.append(p)
  return box
}

async function drawInspector() {
  if (widgetGesture > Date.now()) { inspectorWaiting = true; return }
  const root = $('inspector')
  root.innerHTML = ''
  drawPanels(root)
  if (view && selectedEdge && view.content.edges[selectedEdge]) {
    // a selected connection: where it goes, and its delay (a feedback loop needs one)
    const e = view.content.edges[selectedEdge]!
    const d = defaultDelay(e.from)
    const h = document.createElement('h2'); h.textContent = '연결'
    const p = document.createElement('p'); p.className = 'quiet'
    p.textContent = `${view.content.nodes[e.from.node]?.label ?? e.from.node}.${e.from.port} → ${view.content.nodes[e.to.node]?.label ?? e.to.node}.${e.to.port}`
    const row = document.createElement('div'); row.className = 'ctl'
    const lab = document.createElement('label'); lab.textContent = '지연(표본)'
    const inp = document.createElement('input'); inp.type = 'number'; inp.min = '0'; inp.step = '1'; inp.value = String(e.delay ?? 0); inp.dataset.edgeDelay = e.id
    const ms = document.createElement('span'); ms.className = 'quiet'; ms.textContent = `${(1000 * (e.delay ?? 0) / d.rate).toFixed(1)} ms${e.delay ? ` · ${(d.rate / e.delay).toFixed(e.delay > d.rate / 100 ? 2 : 1)} Hz` : ''}`; ms.title = '지연만으로 정해지는 고리 주기입니다. 고리 안 필터 등이 더하는 지연 때문에 실제 음높이는 조금 낮습니다'
    inp.onchange = () => {
      const n = Math.max(0, Math.round(Number(inp.value)))
      if (!Number.isFinite(n) || n === (e.delay ?? 0)) return
      const { delay: _old, ...rest } = e
      commit(`연결 지연 ${n}`, [{ op: 'disconnect', id: e.id }, { op: 'connect', edge: { ...rest, ...(n ? { delay: n } : {}) } }])
    }
    row.append(lab, inp, ms)
    const del = document.createElement('button'); del.textContent = '연결 삭제'
    del.onclick = () => { commit('연결 삭제', [{ op: 'disconnect', id: e.id }]).then(() => { selectedEdge = null; drawInspector() }) }
    root.append(h, p, row, del)
    // a delayed connection usually closes a loop: measure the pitch it rings at (at the playhead) to tune it by number
    if (e.delay) {
      const box = document.createElement('div'); box.className = 'pitch'
      const go = document.createElement('button'); go.textContent = '음높이 재기'; go.title = '연결이 들어가는 노드의 출력을 재생 위치에서 재고, 가장 가까운 음에 맞추는 지연을 제안합니다(배치 렌더 기준)'
      const res = document.createElement('p'); res.className = 'quiet pitch-result'
      go.onclick = async () => {
        const r = await measurePitch(e.to.node, res)
        if (!r) return
        const target = 440 * 2 ** (Math.round(69 + 12 * Math.log2(r.hz / 440)) / 12 - 69 / 12)
        // the loop's period is the connection's delay plus what the nodes in the loop add (filters…): change the delay by the difference
        const want = e.delay! + r.rate / target - r.rate / r.hz
        res.textContent = `${pitchText(r)}. ${r.note}(${target.toFixed(2)} Hz)에 맞추려면 지연 약 ${want.toFixed(1)}표본` + (Math.abs(want - Math.round(want)) > 0.05 ? ` (연결 지연은 정수라 ${Math.round(want)}: 더 맞추려면 고리 안 delay 노드로)` : '')
        res.dataset.hz = String(r.hz)
      }
      box.append(go, res); root.append(box)
    }
    return
  }
  if (!view || !selected || !view.surfaces[selected]) {
    if (view) root.append(workInspector(view))
    return
  }
  const s = view.surfaces[selected]!
  const node = view.content.nodes[selected]!
  const h = document.createElement('h2')
  h.translate = false
  h.textContent = s.title
  const mod = document.createElement('div')
  mod.className = 'mod'
  // what the node is, in the creator's terms first; where it comes from said only when it is not Table's own
  // (an AI-written or outside module is worth knowing at a glance); the full identity is in the tooltip
  const kind = s.module.id.split('.').at(-1) ?? s.module.id
  const from = s.module.trust === 'ai-generated' ? 'AI가 만든 모듈' : s.module.trust === 'first-party' ? '' : '외부 모듈'
  mod.textContent = `${kind} ${s.module.version}`
  if (from) { const b = document.createElement('span'); b.className = `trust ${s.module.trust}`; b.textContent = from; mod.append(' ', b) }
  mod.title = `${s.module.id} ${s.module.version} · ${s.module.runtime} · ${s.module.trust}`
  root.append(h, mod)
  // Structural Pin: the node, its values and connections only change by a person
  const nd = view!.content.nodes[selected]!
  const pin = document.createElement('button')
  pin.className = 'pin'; pin.setAttribute('aria-pressed', String(Boolean(nd.pinned)))
  pin.textContent = nd.pinned ? '노드 고정됨 · 해제' : '노드 고정'
  pin.title = 'AI와 자동화가 이 노드의 값·연결·모듈을 바꾸거나 지우지 못하게 합니다(제안은 충돌 대기로 남습니다)'
  pin.onclick = () => commit(`${nd.label} ${nd.pinned ? '고정 해제' : '고정'}`, [{ op: 'setPinned', node: nd.id, pinned: !nd.pinned }])
  root.append(pin)
  // a newer version of this node's native module: the person upgrades (old pins keep running the old code)
  const curPin = view!.content.modules[nd.module] as { id: string; version: string } | undefined
  const newer = curPin && view!.palette.find(m => m.id === curPin.id && m.hash !== nd.module && cmpVer(m.version, curPin.version) > 0)
  if (curPin && newer) {
    const up = document.createElement('button'); up.className = 'upgrade'
    up.textContent = `새 버전으로 올리기: ${curPin.version} → ${newer.version}`
    up.title = '같은 값과 연결로 새 버전 모듈로 바꿉니다. 실행 상태(위상 등)는 처음부터 시작합니다. Undo로 되돌릴 수 있습니다'
    up.onclick = () => commit(`${nd.label} ${curPin.version} → ${newer.version}`, [
      ...(view!.content.modules[newer.hash] ? [] : [{ op: 'pinModule', pin: { id: newer.id, version: newer.version, hash: newer.hash, runtime: newer.runtime as any } } as Op]),
      { op: 'replaceModule', node: nd.id, to: newer.hash, params: nd.params } as Op])
    root.append(up)
  }
  // listen to this node alone (device monitoring; the work and its speakers are unchanged)
  if (s.outputs.some(p => p.domain === 'audio' || (nd as { domain?: string }).domain === 'audio')) {
    const lb = document.createElement('button')
    const on = monitorNode === selected
    lb.className = 'listen'; lb.setAttribute('aria-pressed', String(on))
    lb.textContent = on ? '이 노드 듣는 중 · 스피커로' : '이 노드만 듣기'
    lb.title = '이 노드의 소리만 스피커로 보냅니다. 작품은 바뀌지 않습니다'
    const id = selected
    lb.onclick = () => listenTo(on ? null : id)
    root.append(lb)
    const pb = document.createElement('button'); pb.className = 'pitch-node'; pb.textContent = '음높이 재기'; pb.title = '이 노드의 출력을 재생 위치에서 잽니다(배치 렌더 기준)'
    const pr = document.createElement('span'); pr.className = 'quiet pitch-result'
    pb.onclick = () => { void measurePitch(id, pr) }
    root.append(pb, pr)
  }
  const rs = render?.nodes[selected]
  if (rs?.error) { const e = document.createElement('p'); e.className = 'why'; e.style.color = 'var(--bad)'; e.textContent = rs.error; root.append(e) }
  // a mesh view's studio values (material, grains, sky, lens) in their own section: open when the work draws in the
  // studio, folded otherwise (they do nothing in the plain view), so the shape and motion values are not buried
  const studioIds = new Set(['aim', 'zoom', 'transmission', 'ior', 'thickness', 'sheen', 'iridescence', 'roughness', 'metalness', 'clearcoat', 'exposure', 'grain', 'environment', 'sun_elevation', 'sun_azimuth', 'clouds', 'haze', 'aperture', 'focus', 'tone', 'gi', 'orbit', 'tilt', 'reflect'])
  const studioCtl = selected && isMeshView(selected) ? s.controls.filter(c => studioIds.has(c.id)) : []
  for (const c of s.controls) if (!studioCtl.includes(c)) root.append(controlEl(selected, c))
  ;(s.panels ?? []).forEach((pn, i) => {
    if (pn.kind === 'widget') { root.append(widgetEl(selected!, pn)); return }
    const wp = asWorkPanel(selected!, pn, i)
    // keep it in the work: then it is the person's (editable, combinable with other nodes' handles, removable)
    const keep = document.createElement('button'); keep.className = 'panel-keep'; keep.textContent = '작품 패널로 두기'
    keep.title = '이 패널을 작품에 넣어 언제나 보이게 합니다. 이후 이름을 바꾸거나 다른 노드의 값을 더하거나 닫을 수 있습니다'
    keep.onclick = () => commit(`패널 ${pn.title}`, [{ op: 'putSurface', surface: { id: `p-${selected!}-${i}-${Date.now().toString(36)}`, title: pn.title || pn.kind, origin: 'human', controls: [{ ...wp, id: 'c0' }] } } as Op])
    root.append(panelEl(wp, keep))
  })
  if (studioCtl.length) {
    const det = document.createElement('details'); det.className = 'studio-values'
    det.open = s.controls.find(c => c.id === 'render')?.value === 'studio'
    const sum = document.createElement('summary'); sum.textContent = '스튜디오 (재질·알갱이·하늘·렌즈)'
    det.append(sum, ...studioCtl.map(c => controlEl(selected!, c)))
    root.append(det)
  }
  root.append(constraintBlock(selected))
  root.append(sweepBlock(selected, s.controls))
  // this node's connections, as buttons: a wire can be chosen by keyboard, or when wires overlap
  const touching = Object.values(view!.content.edges).filter(x => x.from.node === selected || x.to.node === selected)
  if (touching.length) {
    const box = document.createElement('div'); box.className = 'edges'
    const h3 = document.createElement('h3'); h3.textContent = '연결'; box.append(h3)
    const lab = (id: string) => view!.content.nodes[id]?.label ?? id
    // an input by the name it goes by (a Faust program's control on k1..k4), as Act writes it
    const inName = (node: string, port: string) => view!.surfaces[node]?.inputs.find(q => q.id === port)?.label ?? port
    for (const x of touching) {
      const b = document.createElement('button'); b.className = 'edge-pick'; b.dataset.edge = x.id
      b.textContent = (x.to.node === selected ? `${inName(x.to.node, x.to.port)} ← ${lab(x.from.node)}.${x.from.port}` : `${x.from.port} → ${lab(x.to.node)}.${inName(x.to.node, x.to.port)}`) + (x.delay ? ` · 지연 ${x.delay}` : '')
      b.onclick = () => { selectedEdge = x.id; selected = null; drawGraph(); drawInspector() }
      box.append(b)
    }
    root.append(box)
  }

  if (s.state.stateful) {
    const b = document.createElement('div')
    b.className = 'block'
    b.innerHTML = '<h3>상태</h3>'
    const row = document.createElement('div')
    row.className = 'state-row'
    const info = document.createElement('span')
    info.className = 'quiet'
    info.textContent = s.state.captured ? `${s.state.captured.at_s.toFixed(2)} s 시점 상태에서 시작` : '처음 상태에서 시작'
    const cap = document.createElement('button')
    cap.textContent = '재생 위치의 상태 고정'
    cap.title = '이 시점의 내부 상태를 작품에 저장해, 다음 실행과 재열기에서 여기서부터 이어갑니다'
    cap.onclick = async () => {
      const at = t01 * view!.content.clock.duration_s
      const r = await api('/api/capture', { node: selected, at_s: at, origin: 'human', expected: { revision: view!.head.revision, hash: view!.head.hash } })
      if (!r.ok) toast(refusal(r, '상태를 고정하지 못했습니다'), true)
      else toast(`${at.toFixed(2)} s 상태를 고정했습니다`)
      refresh()
    }
    row.append(info, cap)
    if (s.state.captured) {
      const clr = document.createElement('button')
      clr.textContent = '처음 상태로'
      clr.onclick = () => commit(`${node.label}: 상태 초기화`, [{ op: 'clearState', node: selected! }])
      // protect the captured state: nothing (a seed, a version, the clock, an agent) drops it by the way
      const n = view!.content.nodes[selected!]!, on = n.protected.includes('@state')
      const lock = document.createElement('button')
      lock.className = 'lock' + (on ? ' on' : '')
      lock.textContent = on ? '상태 보호됨' : '상태 보호'
      lock.title = on ? '보호 해제 (사람만 가능): 씨앗·버전·시계를 바꾸면 이 상태가 지워집니다' : '씨앗·모듈 버전·시계 변경이나 AI가 이 상태를 지우지 못하게 합니다'
      lock.setAttribute('aria-pressed', String(on))
      lock.onclick = () => commit(`${node.label}: 상태 ${on ? '보호 해제' : '보호'}`, [{ op: 'setProtected', node: selected!, params: on ? n.protected.filter(p => p !== '@state') : [...n.protected, '@state'] }])
      row.append(clr, lock)
    }
    b.append(row)
    root.append(b)
  }

  // ports as a table to scan down (name · kind · unit · rate), inputs then outputs, with where each is wired;
  // folded when there are many (a mesh view has dozens). The words are the engine's own: precise terms stay.
  const ports = document.createElement('details')
  ports.className = 'block ports-block'
  const all = [...s.inputs.map(x => ({ ...x, d: 'in' as const })), ...s.outputs.map(x => ({ ...x, d: 'out' as const }))]
  ports.open = all.length <= 12 || portsOpen
  ports.addEventListener('toggle', () => { portsOpen = ports.open })
  const sum = document.createElement('summary'); sum.innerHTML = `<h3>포트 <span class="unit"></span></h3>`
  sum.querySelector('.unit')!.textContent = `입력 ${s.inputs.length} · 출력 ${s.outputs.length}`
  const tbl = document.createElement('table'); tbl.className = 'ports'
  tbl.innerHTML = '<thead><tr><th scope="col">이름</th><th scope="col">종류</th><th scope="col">단위</th><th scope="col">빠르기</th><th scope="col">연결</th></tr></thead>'
  const tb = document.createElement('tbody')
  const edges = Object.values(view!.content.edges), lbl = (id: string) => view!.content.nodes[id]?.label || id
  for (const p of all) {
    const tr = document.createElement('tr'); tr.className = p.d
    const wired = p.d === 'in' ? edges.filter(e => e.to.node === nd.id && e.to.port === p.id).map(e => `← ${lbl(e.from.node)}.${e.from.port}`)
      : edges.filter(e => e.from.node === nd.id && e.from.port === p.id).map(e => `→ ${lbl(e.to.node)}.${e.to.port}`)
    const cells = [`${p.id}${p.label && p.label !== p.id ? ` · ${p.label}` : ''}`, p.type, p.unit === '1' ? '' : p.unit, p.domain, wired.join(', ') || (p.d === 'in' && p.optional ? '선택' : '')]
    for (const [i, t] of cells.entries()) { const td = document.createElement(i ? 'td' : 'th'); if (!i) td.setAttribute('scope', 'row'); td.textContent = t; tr.append(td) }
    tb.append(tr)
  }
  tbl.append(tb); ports.append(sum, tbl)
  root.append(ports)
  // the sense itself (the same pictures and samples an agent gets): look at / listen to an output, or the motion
  // the outputs that carry the work (connected, or sound); all of them when none is
  const wired = s.outputs.filter(p => p.type === 'signal' && (p.domain === 'audio' || Object.values(view!.content.edges).some(e => e.from.node === nd.id && e.from.port === p.id)))
  const sigOuts = wired.length ? wired : s.outputs.filter(p => p.type === 'signal')
  const isMotion = ['renat.prim.points_motion', 'renat.prim.mesh_view'].includes(view?.content.modules[nd.module]?.id ?? '') && String(nd.params['motion'] ?? '').trim() !== ''
  if (sigOuts.length || isMotion) {
    const sense = document.createElement('div')
    sense.className = 'block sense'
    sense.innerHTML = '<h3>보기 · 듣기</h3>'
    const row = document.createElement('div'); row.className = 'sense-row'
    // what is shown survives the inspector's redraws (a render, a status update): the same element, re-attached
    if (senseOf !== nd.id) { senseBox = document.createElement('div'); senseBox.className = 'sense-shown'; senseOf = nd.id }
    const shown = senseBox!
    const range = () => { const d = view?.content.clock.duration_s ?? 1, at = t01 * d; return around.checked ? `&from=${Math.max(0, at - 1).toFixed(3)}&to=${Math.min(d, at + 1).toFixed(3)}` : '' }
    const around = document.createElement('input'); around.type = 'checkbox'; around.id = 'sense-around'
    const al = document.createElement('label'); al.htmlFor = 'sense-around'; al.textContent = '재생 위치 ±1초'
    const show = (url: string, audio: string | null, label: string) => {
      shown.replaceChildren()
      const img = document.createElement('img'); img.src = url; img.alt = label; img.className = 'sense-img'
      img.onerror = () => { shown.textContent = `${label}: 그림을 만들지 못했습니다(노드가 실패했거나 신호가 없습니다)` }
      // full size in its own tab (the inspector is narrow)
      const big = document.createElement('a'); big.href = url; big.target = '_blank'; big.rel = 'noopener'; big.title = '원래 크기로 보기'; big.append(img)
      shown.append(big)
      if (audio) { const au = document.createElement('audio'); au.controls = true; au.src = audio; shown.append(au) }
    }
    for (const p of sigOuts) {
      const b = document.createElement('button'); b.textContent = `${p.id} 보기`
      b.title = '이 출력의 파형과 스펙트로그램(소리면 듣기도). 작품은 바뀌지 않습니다'
      const q = () => `node=${encodeURIComponent(nd.id)}&port=${encodeURIComponent(p.id)}${range()}`
      b.onclick = () => show(`/api/look?${q()}`, p.domain === 'audio' ? `/api/listen?${q()}` : null, `${nd.label}.${p.id}`)
      row.append(b)
    }
    if (isMotion) {
      const b = document.createElement('button'); b.textContent = '움직임 보기'
      b.title = '점들을 몇 시점에서 앞·위에서 본 그림(속도로 색칠)'
      b.onclick = () => show(`/api/look?node=${encodeURIComponent(nd.id)}&view=motion&frames=6${range()}`, null, `${nd.label} 움직임`)
      row.append(b)
    }
    row.append(around, al)
    sense.append(row, shown)
    root.append(sense)
  }

  // where the module comes from and how it ran: folded (it matters for trust and debugging, not for making)
  const prov = document.createElement('details')
  prov.className = 'block prov'
  prov.innerHTML = '<summary><h3>출처와 실행</h3></summary>'
  const pv = document.createElement('p')
  pv.className = 'quiet'
  pv.textContent = `${s.provenance.author} · ${s.provenance.license}. ${s.provenance.provenance}. 실행: ${rs ? `${rs.status}, ${rs.ms} ms, 격리 ${rs.isolation}` : '—'}`
  const src = document.createElement('button')
  src.textContent = '소스 보기'
  const pre = document.createElement('pre')
  pre.className = 'src'
  pre.hidden = true
  src.onclick = async () => {
    if (!pre.hidden) { pre.hidden = true; return }
    const m = await api(`/api/module/${s.module.hash}`)
    pre.textContent = Object.entries(m.files ?? {}).map(([k, v]) => `# ${k}\n${v}`).join('\n\n')
    pre.hidden = false
  }
  const del = document.createElement('button')
  del.textContent = '노드 삭제'
  del.onclick = () => commit(`${node.label} 삭제`, [{ op: 'removeNode', id: selected! }]).then(ok => ok && select(null))
  prov.append(pv, src, pre)
  root.append(prov)
  // deleting the node stays visible, at the end of the inspector (Delete does the same)
  const delRow = document.createElement('div'); delRow.className = 'block del-row'; delRow.append(del)
  root.append(delRow)
}

// ---------------------------------------------------------------- structure graph
const NW = 168, NH = 46
function portY(i: number) { return 14 + i * 13 }
/** A node with many ports on a side shows, until it is selected or opened, only the ports in use and a "+N" row:
 *  a mesh view with twenty-five inputs was the tallest thing in the graph and hid the structure around it. Nothing is
 *  lost: selecting the node, pressing "+N" or bringing a wire over it shows every port (Blender hides unused sockets
 *  the same way, by choice; here it is by default only past MANY_PORTS). */
const MANY_PORTS = 8
const openNodes = new Set<string>(), wireOpened = new Set<string>()
function shownPorts(id: string, dir: 'in' | 'out') {
  const s = view!.surfaces[id]
  const all = (dir === 'in' ? s?.inputs : s?.outputs) ?? []
  if (all.length <= MANY_PORTS || selected === id || openNodes.has(id) || wireOpened.has(id)) return { ports: all, hidden: 0 }
  const used = new Set(Object.values(view!.content.edges).filter(e => dir === 'in' ? e.to.node === id : e.from.node === id).map(e => dir === 'in' ? e.to.port : e.from.port))
  const ports = all.filter(p => used.has(p.id))
  return { ports, hidden: all.length - ports.length }
}
function nodeH(id: string) {
  const i = shownPorts(id, 'in'), o = shownPorts(id, 'out')
  return Math.max(NH, 10 + Math.max(i.ports.length + (i.hidden ? 1 : 0), o.ports.length + (o.hidden ? 1 : 0)) * 13 + 8)
}

function drawGraph() {
  loopNodes = loopOf(selectedEdge)
  const svg = $('graph') as unknown as SVGSVGElement
  if (!view) return
  const ns = 'http://www.w3.org/2000/svg'
  svg.innerHTML = ''
  // size the drawing to its content so the panel scrolls to every node
  {
    const ns0 = Object.values(view.content.nodes)
    const w = ns0.length ? Math.max(...ns0.map(n => n.at.x)) + NW + 40 : 0
    const h = ns0.length ? Math.max(...ns0.map(n => n.at.y + nodeH(n.id))) + 40 : 0
    svg.setAttribute('width', String(Math.max(w, 1))); svg.setAttribute('height', String(Math.max(h, 1)))
  }
  const surf = view.surfaces
  const pos = (id: string) => view!.content.nodes[id]!.at
  const pt = (node: string, port: string, dir: 'in' | 'out') => {
    const list = shownPorts(node, dir).ports
    const i = Math.max(0, list.findIndex(p => p.id === port))
    const p = pos(node)
    return { x: p.x + (dir === 'in' ? 0 : NW), y: p.y + portY(i) }
  }
  // what the selected node depends on and what depends on it (V2-IMPL-119): the chain is drawn at full strength and
  // the rest steps back, so cause and effect read at a glance (brushing and linking, Becker & Cleveland 1987;
  // Houdini and TouchDesigner light a node's dependencies the same way)
  const chain = selected && view.content.nodes[selected] ? chainOf(selected) : null
  svg.classList.toggle('chained', !!chain)
  for (const e of Object.values(view.content.edges)) {
    if (!surf[e.from.node] || !surf[e.to.node]) continue
    const a = pt(e.from.node, e.from.port, 'out'), b = pt(e.to.node, e.to.port, 'in')
    const inChain = chain && ((chain.up.has(e.from.node) || e.from.node === selected) && (chain.up.has(e.to.node) || e.to.node === selected)
      || (chain.down.has(e.to.node) || e.to.node === selected) && (chain.down.has(e.from.node) || e.from.node === selected))
    // a wire that runs backwards (a feedback loop, usually) would hide behind its own nodes: route it underneath
    const back = b.x < a.x + 20
    const nh = nodeH
    const bot = back ? Math.max(pos(e.from.node).y + nh(e.from.node), pos(e.to.node).y + nh(e.to.node)) + 22 : 0
    const d = back
      ? `M${a.x},${a.y} C${a.x + 50},${a.y} ${a.x + 50},${bot} ${a.x},${bot} L${b.x},${bot} C${b.x - 50},${bot} ${b.x - 50},${b.y} ${b.x},${b.y}`
      : `M${a.x},${a.y} C${a.x + 60},${a.y} ${b.x - 60},${b.y} ${b.x},${b.y}`
    for (const cls of ['gedge hit', 'gedge' + (selectedEdge === e.id ? ' sel' : '') + (inChain ? ' chain' : '')]) {
      const p = document.createElementNS(ns, 'path')
      p.setAttribute('d', d)
      p.setAttribute('class', cls)
      p.addEventListener('pointerdown', ev => { ev.stopPropagation(); selectedEdge = e.id; selected = null; drawGraph(); drawInspector() })
      const t = document.createElementNS(ns, 'title'); t.textContent = `${e.from.node}.${e.from.port} → ${e.to.node}.${e.to.port}${e.delay ? ` · 지연 ${e.delay}` : ''}`; p.append(t)
      svg.append(p)
    }
    if (e.delay) {
      // a delayed (feedback) connection says so on the wire
      const lbl = document.createElementNS(ns, 'text')
      lbl.setAttribute('x', String((a.x + b.x) / 2)); lbl.setAttribute('y', String(back ? bot - 4 : (a.y + b.y) / 2 - 4)); lbl.setAttribute('class', 'edelay')
      lbl.textContent = `지연 ${e.delay}`
      svg.append(lbl)
    }
  }
  const wire = document.createElementNS(ns, 'path')
  wire.setAttribute('class', 'wire')
  svg.append(wire)
  for (const n of Object.values(view.content.nodes)) {
    const s = surf[n.id]
    const g = document.createElementNS(ns, 'g')
    const st = render?.nodes[n.id]?.status
    g.dataset['node'] = n.id
    g.setAttribute('class', `gnode${chain && (chain.up.has(n.id) || chain.down.has(n.id)) ? ' chain' : ''}${loopNodes.has(n.id) ? ' inloop' : ''}${selected === n.id ? ' sel' : ''}${agentAt?.nodes?.includes(n.id) ? ' agentfocus' : ''}${picked.has(n.id) ? ' picked' : ''}${n.pinned ? ' pinned' : ''}${s?.module.trust === 'ai-generated' ? ' ai' : ''}${st === 'failed' || st === 'blocked' ? ' failed' : ''}`)
    g.setAttribute('transform', `translate(${n.at.x},${n.at.y})`)
    const fl = flashUntil.get(n.id)
    if (fl !== undefined) {
      const left = fl - performance.now()
      // a redraw mid-glow continues it where it was (a negative delay), instead of starting it again
      if (left > 0) { g.classList.add('others'); g.style.animationDelay = `${-(FLASH_MS - left)}ms` } else flashUntil.delete(n.id)
    }
    const h = nodeH(n.id)
    const shIn = shownPorts(n.id, 'in'), shOut = shownPorts(n.id, 'out')
    const r = document.createElementNS(ns, 'rect')
    r.setAttribute('width', String(NW)); r.setAttribute('height', String(h)); r.setAttribute('rx', '8')
    // with many inputs (a mixer) or several outputs (value + gate) the dots alone don't say which is which: name them
    const nameIns = (s?.inputs.length ?? 0) >= 3, nameOuts = (s?.outputs.length ?? 0) >= 2
    const lx = nameIns ? 40 : 12, chars = 22 - (nameIns ? 4 : 0) - (nameOuts ? 6 : 0)
    const t = document.createElementNS(ns, 'text')
    t.setAttribute('x', String(lx)); t.setAttribute('y', String(h / 2 - 2)); t.setAttribute('translate','no'); t.textContent = n.label.slice(0, chars)
    const t2 = document.createElementNS(ns, 'text')
    t2.setAttribute('x', String(lx)); t2.setAttribute('y', String(h / 2 + 13)); t2.setAttribute('class', 'sub')
    t2.textContent = `${n.pinned ? '고정 · ' : ''}${s?.module.id.split('.').slice(-1)[0] ?? '?'}${st && st !== 'ok' && st !== 'cached' ? ' · ' + st : ''}`
    g.append(r, t, t2)
    const portName = (x: number, i: number, id: string, end: boolean) => {
      const l = document.createElementNS(ns, 'text')
      l.setAttribute('x', String(x)); l.setAttribute('y', String(portY(i) + 3)); l.setAttribute('class', 'pname')
      if (end) l.setAttribute('text-anchor', 'end')
      // cut in the middle, not at the end: "centre_a" and "centre_b" stay told apart; the whole name is in the tooltip
      l.textContent = id.length <= 8 ? id : `${id.slice(0, 4)}…${id.slice(-3)}`
      if (id.length > 8) { const tt = document.createElementNS(ns, 'title'); tt.textContent = id; l.append(tt) }
      g.append(l)
    }
    shIn.ports.forEach((p, i) => { if (nameIns) portName(9, i, p.label ?? p.id, false); g.append(portDot(ns, 0, portY(i), 'in', n.id, p)) })
    shOut.ports.forEach((p, i) => { if (nameOuts) portName(NW - 9, i, p.id, true); g.append(portDot(ns, NW, portY(i), 'out', n.id, p)) })
    for (const [sh, x, end] of [[shIn, 9, false], [shOut, NW - 9, true]] as const) {
      if (!sh.hidden) continue
      const more = document.createElementNS(ns, 'text')
      more.setAttribute('x', String(x)); more.setAttribute('y', String(portY(sh.ports.length) + 3)); more.setAttribute('class', 'pmore')
      if (end) more.setAttribute('text-anchor', 'end')
      more.textContent = `+${sh.hidden}`
      const tt = document.createElementNS(ns, 'title'); tt.textContent = `쓰지 않는 포트 ${sh.hidden}개. 누르면 모두 보입니다`; more.append(tt)
      more.addEventListener('pointerdown', ev => { ev.stopPropagation(); openNodes.add(n.id); drawGraph() })
      g.append(more)
    }
    // drag to move (layout is part of the work: an undoable, coalesced command)
    g.addEventListener('pointerdown', ev => {
      if ((ev.target as Element).classList.contains('port')) return
      ev.stopPropagation(); ev.preventDefault()   // (no native drag: it would cancel the pointer mid-move, as with wires)
      if (ev.shiftKey) { if (picked.has(n.id)) picked.delete(n.id); else { picked.add(n.id); if (selected && selected !== n.id) picked.add(selected) } drawGraph(); return }
      picked.clear()
      select(n.id)
      const x0 = ev.clientX, y0 = ev.clientY, a0 = { ...n.at }
      let last = a0
      const move = (e: PointerEvent) => {
        last = { x: a0.x + e.clientX - x0, y: a0.y + e.clientY - y0 }
        g.setAttribute('transform', `translate(${last.x},${last.y})`)
      }
      const up = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up)
        if (last.x !== a0.x || last.y !== a0.y) commit(`${n.label} 이동`, [{ op: 'setNodeMeta', node: n.id, at: last }], `move:${n.id}`)
      }
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up)
    })
    svg.append(g)
  }
  svg.onpointerdown = () => { selectedEdge = null; select(null) }
}

let wireFrom: { node: string; port: string } | null = null

/** Samples of delay that make a feedback connection possible: one audio block, or one control sample. */
/**
 * Explore one value (ACS S1): render a few candidates on the host's engine, see each one's picture and
 * measured features side by side, adopt one as a normal command (Undo works). Nothing changes until then.
 */
let sweepOpen = false, portsOpen = false
function sweepBlock(node: string, controls: ControlSpec[]): HTMLElement {
  // folded by default (the inspector stays short); once opened it stays open while editing
  const box = document.createElement('details'); box.className = 'sweep'; box.open = sweepOpen
  box.addEventListener('toggle', () => { sweepOpen = box.open })
  const nums = controls.filter(c => (c.type === 'number' || c.type === 'integer') && c.control !== 'text')
  // (nothing numeric to explore: no block at all; an empty <details> showed the browser's own word "Details")
  if (!nums.length || !view) { box.hidden = true; return box }
  const h = document.createElement('summary'); h.textContent = '값 탐색 · 영향 보기'; box.append(h)
  const row = document.createElement('div'); row.className = 'ctl'
  const sel = document.createElement('select'); sel.className = 'sweep-param'
  for (const c of nums) { const o = document.createElement('option'); o.value = c.id; o.textContent = c.label; sel.append(o) }
  const lo = document.createElement('input'), hi = document.createElement('input'), cnt = document.createElement('input')
  for (const i of [lo, hi, cnt]) { i.type = 'number'; i.className = 'sweep-n' }
  lo.className += ' sweep-lo'; hi.className += ' sweep-hi'; cnt.className += ' sweep-count'; cnt.min = '2'; cnt.max = '12'; cnt.value = '5'; cnt.step = '1'
  lo.setAttribute('aria-label', '탐색 시작값'); hi.setAttribute('aria-label', '탐색 끝값'); cnt.setAttribute('aria-label', '후보 수')
  const outSel = document.createElement('select'); outSel.className = 'sweep-out'; outSel.title = '어느 출력을 재서 비교할지'
  for (const [id, sf] of Object.entries(view.surfaces)) for (const p of sf.outputs) if (p.type === 'signal' || p.type === 'geometry.mesh') {
    const o = document.createElement('option'); o.value = `${id}\u0000${p.id}`; o.textContent = `${view.content.nodes[id]?.label ?? id}.${p.id}`; if (id === node && !outSel.value.startsWith(node)) o.selected = true; outSel.append(o)
  }
  // optional second value: a grid of every pair (how the two interact)
  const row2 = document.createElement('div'); row2.className = 'ctl'
  const sel2 = document.createElement('select'); sel2.className = 'sweep-param2'
  { const o = document.createElement('option'); o.value = ''; o.textContent = '함께 바꿀 값: 없음'; sel2.append(o) }
  // the same node's values first, then other nodes' (node.value)
  const others: { node: string; c: ControlSpec }[] = []
  for (const [id, sf] of Object.entries(view.surfaces)) for (const c of sf.controls ?? []) if ((c.type === 'number' || c.type === 'integer') && c.control !== 'text') others.push({ node: id, c })
  others.sort((a, b) => Number(b.node === node) - Number(a.node === node))
  for (const { node: id, c } of others) { const o = document.createElement('option'); o.value = `${id}\u0000${c.id}`; o.textContent = id === node ? `함께: ${c.label}` : `함께: ${view.content.nodes[id]?.label ?? id}.${c.label}`; sel2.append(o) }
  const pick2 = () => { const [id, pid] = sel2.value.split('\u0000'); const x = others.find(o => o.node === id && o.c.id === pid); return x ?? null }
  const lo2 = document.createElement('input'), hi2 = document.createElement('input'), cnt2 = document.createElement('input')
  for (const i of [lo2, hi2, cnt2]) { i.type = 'number'; i.className = 'sweep-n'; i.disabled = true }
  lo2.className += ' sweep-lo2'; hi2.className += ' sweep-hi2'; cnt2.className += ' sweep-count2'; cnt2.value = '3'; cnt2.min = '2'; cnt2.max = '6'
  row2.append(sel2, lo2, document.createTextNode('–'), hi2, document.createTextNode('×'), cnt2)
  const span = (c: ControlSpec): [number, number] => { const v = Number(c.value), a = v > 0 ? v / 2 : v - 1, b = v > 0 ? v * 2 : v + 1; return [+Math.max(c.min ?? -Infinity, a).toPrecision(4), +Math.min(c.max ?? Infinity, b).toPrecision(4)] }
  sel2.onchange = () => { const c = pick2()?.c; for (const i of [lo2, hi2, cnt2]) i.disabled = !c; if (c) { const [a, b] = span(c); lo2.value = String(a); hi2.value = String(b) } }
  const fill = () => {
    const c = nums.find(x => x.id === sel.value)!
    const v = Number(c.value), lo0 = c.min ?? -Infinity, hi0 = c.max ?? Infinity
    const a = v > 0 ? v / 2 : v - 1, b = v > 0 ? v * 2 : v + 1
    lo.value = String(+Math.max(lo0, a).toPrecision(4)); hi.value = String(+Math.min(hi0, b).toPrecision(4))
  }
  sel.onchange = fill; fill()
  const go = document.createElement('button'); go.textContent = '후보 렌더'; go.title = '이 값을 바꾼 후보를 호스트에서 렌더해 비교합니다(작품은 바뀌지 않음)'
  const grid = document.createElement('div'); grid.className = 'sweep-grid'
  const note = document.createElement('p'); note.className = 'quiet sweep-note'
  row.append(sel, lo, document.createTextNode('–'), hi, document.createTextNode('×'), cnt)
  // which values move the measured output at all (ACS §4): each nudged ±5 %, strongest first
  const sens = document.createElement('button'); sens.textContent = '영향 보기'; sens.className = 'sens'; sens.title = '이 노드의 숫자 값마다 ±5 % 바꿔 렌더해, 잰 출력의 크기·음높이가 얼마나 움직이는지 봅니다(작품은 바뀌지 않음)'
  const sl = document.createElement('ul'); sl.className = 'sens-list'
  sens.onclick = async () => {
    const [onode, oport] = outSel.value.split('\u0000')
    sl.innerHTML = '<li class="quiet">값마다 두 번씩 렌더하는 중…</li>'
    const r = await api('/api/sensitivity', { node, output: { node: onode, port: oport }, ...(loopOn && loopRange() ? { from_s: loopRange()![0], to_s: loopRange()![1] } : {}) })
    sl.innerHTML = ''
    if (!r.ok) { const li = document.createElement('li'); li.textContent = refusal(r, '재지 못했습니다'); sl.append(li); return }
    for (const v of r.values) {
      const c = nums.find(x => x.id === v.param)
      const li = document.createElement('li'); li.dataset.param = v.param
      const what = v.protected ? '보호됨(바꾸지 않음)' : v.error ? `실패: ${v.error}` : v.none ? '반응 없음' : v.d_area_pct != null ? `넓이 ±${v.d_area_pct.toFixed(1)} % · 크기 ±${(v.d_size_pct ?? 0).toFixed(1)} %` :
        [v.d_pitch_cents != null && v.d_pitch_cents >= 0.5 ? `음높이 ±${v.d_pitch_cents.toFixed(0)} cent` : '', v.d_rms_db != null && v.d_rms_db >= 0.01 ? `크기 ±${v.d_rms_db.toFixed(2)} dB` : '', v.d_crossings_pct != null && v.d_crossings_pct >= 0.1 && !(v.d_pitch_cents >= 0.5) ? `교차 ±${v.d_crossings_pct.toFixed(1)} %` : ''].filter(Boolean).join(' · ')
      li.textContent = `${c?.label ?? v.param}: ${what}`
      if (v.none) li.className = 'quiet'
      if (!v.protected && !v.error && c) { li.tabIndex = 0; li.title = '이 값을 탐색 대상으로'; li.onclick = () => { sel.value = v.param; fill() }; li.onkeydown = ev => { if (ev.key === 'Enter') li.click() } }
      sl.append(li)
    }
  }
  // past runs on this node: pick one to put its settings back and run it again (the same revision gives the same numbers)
  const past = document.createElement('select'); past.className = 'sweep-past'; past.hidden = true
  let replayOf: any = null
  api('/api/sweeps').then((all: any[]) => {
    // api() spreads a JSON array into an object with a status: take the records back out
    const list = (Array.isArray(all) ? all : Object.values(all ?? {}).filter((x: any) => x && typeof x === 'object' && x.id)) as any[]
    const mine = list.filter(x => x.node === node).reverse().slice(0, 20)
    if (!mine.length) return
    past.hidden = false
    const o0 = document.createElement('option'); o0.value = ''; o0.textContent = `지난 탐색 ${mine.length}개…`; past.append(o0)
    mine.forEach((x, k) => { const o = document.createElement('option'); o.value = String(k); o.textContent = `r${x.base_revision} · ${x.param} ${fmt(Math.min(...x.values))}–${fmt(Math.max(...x.values))}×${x.values.length}${x.param2 ? ` × ${x.node2 && x.node2 !== node ? x.node2 + '.' : ''}${x.param2} ×${x.values2.length}` : ''}`; past.append(o) })
    past.onchange = () => {
      const x = mine[Number(past.value)]; if (!x) return
      sel.value = x.param; lo.value = String(Math.min(...x.values)); hi.value = String(Math.max(...x.values)); cnt.value = String(x.values.length)
      if (x.param2) { sel2.value = `${x.node2 ?? node}\u0000${x.param2}`; sel2.onchange?.(new Event('change')); lo2.value = String(Math.min(...x.values2)); hi2.value = String(Math.max(...x.values2)); cnt2.value = String(x.values2.length) }
      else { sel2.value = ''; sel2.onchange?.(new Event('change')) }
      outSel.value = `${x.output.node}\u0000${x.output.port || (view!.surfaces[x.output.node]?.outputs[0]?.id ?? '')}`
      replayOf = x; go.click()
    }
  })
  box.append(row, row2, outSel, go, past, sens, sl, note, grid)
  go.onclick = async () => {
    const n = Math.max(2, Math.min(12, Math.round(Number(cnt.value)))), a = Number(lo.value), b = Number(hi.value)
    if (!Number.isFinite(a) || !Number.isFinite(b) || a === b) { note.textContent = '시작값과 끝값을 다르게 적으세요'; return }
    const c = nums.find(x => x.id === sel.value)!
    // log spacing for positive ranges wider than ×4 (frequencies, times), even spacing otherwise
    const logs = a > 0 && b > 0 && Math.max(a, b) / Math.min(a, b) > 4
    const spaced = (a: number, b: number, n: number, integer: boolean) => { const lg = a > 0 && b > 0 && Math.max(a, b) / Math.min(a, b) > 4; return [...new Set(Array.from({ length: n }, (_, i) => { const t = i / (n - 1); const v = lg ? a * (b / a) ** t : a + (b - a) * t; return integer ? Math.round(v) : +v.toPrecision(5) }))] }
    void logs
    const values = spaced(a, b, n, c.type === 'integer')
    const p2 = pick2(), c2 = p2?.c
    const values2 = c2 ? spaced(Number(lo2.value), Number(hi2.value), Math.max(2, Math.min(6, Math.round(Number(cnt2.value)))), c2.type === 'integer') : null
    if (c2 && c2.id === c.id && p2!.node === node) { note.textContent = '같은 값을 두 번 고를 수 없습니다'; return }
    const [onode, oport] = outSel.value.split('\u0000')
    const d = view!.content.clock.duration_s
    note.textContent = `후보 ${values.length * (values2?.length ?? 1)}개를 렌더하는 중…`; grid.innerHTML = ''
    const r = await api('/api/sweep', { node, param: c.id, values, ...(c2 && values2 ? { node2: p2!.node, param2: c2.id, values2 } : {}), output: { node: onode, port: oport }, ...(loopOn && loopRange() ? { from_s: loopRange()![0], to_s: loopRange()![1] } : {}), origin: 'human' })
    if (!r.ok) { note.textContent = refusal(r, '탐색하지 못했습니다'); replayOf = null; return }
    const sw = r.sweep
    // a replay: on the same revision the numbers must be the record's
    const rec = replayOf; replayOf = null
    const same = rec && rec.base_hash === sw.base_hash ? JSON.stringify(rec.candidates.map((x: any) => x.features)) === JSON.stringify(sw.candidates.map((x: any) => x.features)) : null
    note.textContent = `${same === true ? '기록과 같은 결과(같은 revision) · ' : same === false ? '기록과 다른 결과! · ' : rec ? `기록은 r${rec.base_revision}, 지금은 r${sw.base_revision} 기준 · ` : ''}${sw.param2 ? '' : `${c.label} 후보 ${sw.candidates.length}개 · `}잰 출력 ${view!.content.nodes[sw.output.node]?.label ?? sw.output.node}.${sw.candidates.find((x: any) => x.port)?.port ?? ''} · ${sw.from_s.toFixed(2)}–${sw.to_s.toFixed(2)} s${sw.to_s - sw.from_s < d - 1e-9 ? '(반복 구간)' : ''} · 작품은 그대로입니다`
    if (sw.param2) { drawSweepGrid(grid, note, sw, c, { ...c2!, label: p2!.node === node ? c2!.label : `${view!.content.nodes[p2!.node]?.label ?? p2!.node}.${c2!.label}` }); return }
    for (const cand of sw.candidates) {
      const card = document.createElement('div'); card.className = 'sweep-card' + (cand.value === sw.current ? ' current' : '')
      const t = document.createElement('div'); t.className = 'sweep-v'; t.textContent = `${fmt(cand.value)}${c.unit ? ' ' + c.unit : ''}${cand.value === sw.current ? ' (지금)' : ''}`
      const cv = document.createElement('canvas'); cv.width = 160; cv.height = 36
      const f = document.createElement('div'); f.className = 'quiet sweep-f'
      card.append(t, cv, f)
      if (cand.error) { f.textContent = `실패: ${cand.error}`; grid.append(card); continue }
      if (cand.mesh) {
        // a mesh: its vertices seen from a fixed angle, and what was measured
        cv.height = 90
        const g = cv.getContext('2d')!, pts = cand.meshPreview.points as [number, number][]
        const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), k = Math.min(150 / (x1 - x0 || 1), 80 / (y1 - y0 || 1))
        g.fillStyle = css('--signal'); for (const [x, y] of pts) g.fillRect(5 + (x - x0) * k, 85 - (y - y0) * k, 1.5, 1.5)
        const m = cand.mesh
        f.textContent = `정점 ${m.vertices} · 면 ${m.faces} · 크기 ${m.size.map((v: number) => v.toFixed(2)).join('×')} · 넓이 ${m.area.toFixed(2)}`
      } else {
      const g = cv.getContext('2d')!, P = cand.preview, mn = Math.min(...P.lo), mx = Math.max(...P.hi), sp = mx - mn || 1
      // the same picture as a lane: the min..max band, outlined
      const X = (i: number) => (i / Math.max(1, P.lo.length - 1)) * 159, Y = (v: number) => 34 - ((v - mn) / sp) * 32
      g.fillStyle = withAlpha(css('--signal'), 0.33); g.strokeStyle = css('--signal'); g.lineWidth = 1
      g.beginPath(); for (let i = 0; i < P.hi.length; i++) g.lineTo(X(i), Y(P.hi[i])); for (let i = P.lo.length - 1; i >= 0; i--) g.lineTo(X(i), Y(P.lo[i])); g.closePath(); g.fill(); g.stroke()
      const ft = cand.features
      f.textContent = `${ft.rms_db === null ? '무음' : ft.rms_db.toFixed(1) + ' dB'} · 최대 ${fmt(ft.peak)}${ft.pitch_hz ? ` · ${ft.pitch_hz.toFixed(1)} Hz` : ` · 교차 ${ft.crossings_hz.toFixed(1)} Hz`}`
      }
      const k = sw.candidates.indexOf(cand)
      const hear = document.createElement('button'); hear.textContent = '듣기'; hear.className = 'sweep-listen'; hear.title = '소리를 켠 채 이 후보를 지금 위치부터 듣습니다(작품은 바뀌지 않음)'
      hear.onclick = () => listenAlternative(`${sw.id}/${k}`, `후보 ${c.label} ${fmt(cand.value)}`, `/api/sweeps/${encodeURIComponent(sw.id)}/${k}/realtime-plan`)
      card.append(hear)
      const adopt = document.createElement('button'); adopt.textContent = '이 값으로'; adopt.className = 'sweep-adopt'
      adopt.onclick = () => commit(`탐색: ${c.label} ${fmt(cand.value)} (후보 ${sw.candidates.length}개 중)`, cand.ops)
      if (cand.value !== sw.current) card.append(adopt)
      grid.append(card)
    }
  }
  return box
}

/** A two-value sweep as a table: rows the first value, columns the second; each cell its measured level (and pitch), its interaction shown. */
function drawSweepGrid(grid: HTMLElement, note: HTMLElement, sw: any, c: ControlSpec, c2: ControlSpec) {
  const f = (x: any) => x?.features?.rms_db ?? x?.mesh?.area ?? null
  const unit = sw.candidates.some((x: any) => x.mesh) ? '넓이' : 'dB'
  const at = (i: number, j: number) => sw.candidates[i * sw.values2.length + j]
  // interaction (dB): how far the pair is from "the two effects add up", against the first row and column
  let inter = 0
  for (let i = 1; i < sw.values.length; i++) for (let j = 1; j < sw.values2.length; j++) {
    const v = [f(at(i, j)), f(at(i, 0)), f(at(0, j)), f(at(0, 0))]
    if (v.every(x => x !== null)) inter = Math.max(inter, Math.abs(v[0] - v[1] - v[2] + v[3]))
  }
  note.textContent += ` · ${c.label} × ${c2.label} ${sw.candidates.length}쌍 · 상호작용 최대 ${inter.toFixed(2)} ${unit}(두 효과의 합에서 벗어난 정도)`
  const all = sw.candidates.map(f).filter((x: any) => x !== null) as number[], lo = Math.min(...all), hi = Math.max(...all)
  const t = document.createElement('table'); t.className = 'sweep-table'
  const hr = document.createElement('tr'); hr.append(Object.assign(document.createElement('th'), { textContent: `${c.label} \\ ${c2.label}` }))
  for (const w of sw.values2) hr.append(Object.assign(document.createElement('th'), { textContent: fmt(w) + (w === sw.current2 ? ' (지금)' : '') }))
  t.append(hr)
  sw.values.forEach((v: number, i: number) => {
    const tr = document.createElement('tr'); tr.append(Object.assign(document.createElement('th'), { textContent: fmt(v) + (v === sw.current ? ' (지금)' : '') }))
    sw.values2.forEach((_w: number, j: number) => {
      const cand = at(i, j), td = document.createElement('td'), x = f(cand)
      td.className = 'sweep-cell'
      if (x === null) td.textContent = cand?.error ? '실패' : '무음'
      else {
        const k = hi > lo ? (x - lo) / (hi - lo) : 0.5
        td.style.background = `color-mix(in srgb, var(--signal) ${Math.round(15 + 55 * k)}%, transparent)`
        td.textContent = cand.mesh ? `넓이 ${x.toFixed(2)} · 정점 ${cand.mesh.vertices}` : `${x.toFixed(1)} dB${cand.features.pitch_hz ? ` · ${cand.features.pitch_hz.toFixed(0)} Hz` : ''}`
        const ad = document.createElement('button'); ad.textContent = '이 쌍으로'; ad.className = 'sweep-adopt'
        ad.onclick = () => commit(`탐색: ${c.label} ${fmt(cand.value)}, ${c2.label} ${fmt(cand.value2)} (${sw.candidates.length}쌍 중)`, cand.ops)
        td.append(document.createElement('br'), ad)
      }
      tr.append(td)
    })
    t.append(tr)
  })
  grid.append(t)
}

/** Measure the pitch of a node's first output at the playhead (/api/pitch); writes into `res`, returns the result or null. */
async function measurePitch(node: string, res: HTMLElement): Promise<any | null> {
  const port = view!.surfaces[node]?.outputs[0]?.id
  if (!port) { res.textContent = '이 노드에는 잴 출력이 없습니다'; return null }
  const at = Math.max(0, t01 * view!.content.clock.duration_s)
  res.textContent = '재는 중…'; delete res.dataset.hz
  const r = await api(`/api/pitch?node=${encodeURIComponent(node)}&port=${encodeURIComponent(port)}&at=${at.toFixed(3)}`)
  if (!r || r.hz == null) { res.textContent = r?.reason === 'silent or too short' ? '그 위치에 소리가 없습니다. 재생 막대를 소리가 나는 곳에 두세요' : (r?.error ?? '재지 못했습니다'); return null }
  res.textContent = pitchText(r); res.dataset.hz = String(r.hz)
  return r
}
const pitchText = (r: any) => `${r.hz.toFixed(2)} Hz · ${r.note} ${r.cents >= 0 ? '+' : '−'}${Math.abs(r.cents).toFixed(0)} cent (${Number(r.at).toFixed(2)} s, 선명도 ${r.clarity.toFixed(2)})`

/** The nodes of the feedback loop a connection closes (reachable from its end and reaching its start), for highlighting. */
let loopNodes = new Set<string>()
function loopOf(edgeId: string | null): Set<string> {
  const e = edgeId ? view?.content.edges[edgeId] : undefined
  if (!e || !view) return new Set()
  const fwd = new Map<string, string[]>(), back = new Map<string, string[]>()
  for (const x of Object.values(view.content.edges)) { (fwd.get(x.from.node) ?? fwd.set(x.from.node, []).get(x.from.node)!).push(x.to.node); (back.get(x.to.node) ?? back.set(x.to.node, []).get(x.to.node)!).push(x.from.node) }
  const reach = (start: string, g: Map<string, string[]>) => { const seen = new Set([start]), st = [start]; while (st.length) for (const y of g.get(st.pop()!) ?? []) if (!seen.has(y)) { seen.add(y); st.push(y) } return seen }
  const a = reach(e.to.node, fwd), b = reach(e.from.node, back)
  const inLoop = new Set([...a].filter(x => b.has(x)))
  return inLoop.has(e.from.node) && inLoop.has(e.to.node) ? inLoop : new Set()
}

/** Compare dotted versions numerically (0.1.10 > 0.1.2). */
function cmpVer(a: string, b: string): number {
  const x = a.split('.').map(Number), y = b.split('.').map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return d }
  return 0
}
/** The domain a port runs in: a node placed in another domain (node.domain, polymorphic modules) moves its control-rate signal ports there (contract.effectiveManifest). */
function portDomain(node: string, p: { type: string; domain: string }): string {
  const nd = (view?.content.nodes[node] as { domain?: string } | undefined)?.domain
  return nd && p.type === 'signal' && p.domain === 'control' ? nd : p.domain
}
function defaultDelay(from: { node: string; port: string }): { n: number; rate: number } {
  const port = view?.surfaces[from.node]?.outputs.find(p => p.id === from.port)
  const d = port ? portDomain(from.node, port) : undefined
  const rate = d === 'audio' ? (view?.content.clock.audio_hz ?? 48000) : (view?.content.clock.rate_hz ?? 100)
  return { n: d === 'audio' ? 128 : 1, rate }
}
/** Drop a wire; a zero-delay loop is refused by the work, so offer the same connection with a delay (feedback). */
async function connectWire(from: { node: string; port: string }, to: { node: string; port: string }, delay?: number) {
  if (!view) return
  const replace = Object.values(view.content.edges).filter(x => x.to.node === to.node && x.to.port === to.port)
  // the domain follows the signal: wiring sound into a node that runs at either rate (a filter, a delay…) makes it run
  // at audio rate, as writing the same wire in Act does — not a refusal in the language of rates
  const fromAudio = view.content.nodes[from.node]?.domain === 'audio' || view.surfaces[from.node]?.outputs.find(o => o.id === from.port)?.domain === 'audio'
  const tNode = view.content.nodes[to.node]
  const poly = (h?: string) => !!h && (view!.palette.find(x => x.hash === h) as { capabilities?: string[] } | undefined)?.capabilities?.includes('signal.domain-polymorphic')
  const lift: Op[] = fromAudio && tNode && tNode.domain !== 'audio' && poly(tNode.module) ? [{ op: 'setDomain', node: to.node, domain: 'audio' } as Op] : []
  const ops: Op[] = [...lift, ...replace.map(x => ({ op: 'disconnect' as const, id: x.id })),
    { op: 'connect', edge: { id: `e${Date.now().toString(36)}`, from, to, ...(delay ? { delay } : {}) } }]
  const label = `연결 ${from.node}.${from.port} → ${to.node}.${to.port}${delay ? ` (지연 ${delay})` : ''}`
  const r = await api('/api/commit', { commandId: cid(), expectedRevision: view.head.revision, expectedHash: view.head.hash, origin: 'human', label, ops })
  if (r.ok) { if (view.head.revision < r.head.revision) view.head = r.head; scheduleRefresh(); return }
  if (r.code === 'cycle' && !delay) {
    const d = defaultDelay(from)
    if (confirm(`이 연결은 되먹임 고리를 만듭니다. 지연 없이는 계산할 수 없습니다.\n지연 ${d.n} 표본(${(1000 * d.n / d.rate).toFixed(1)} ms)을 두고 연결할까요? 지연은 연결을 눌러 바꿀 수 있습니다.`)) return connectWire(from, to, d.n)
    return
  }
  toast(refusal(r, '연결하지 못했습니다'), true)
  refresh()
}
function portDot(ns: string, x: number, y: number, dir: 'in' | 'out', node: string, p: { id: string; type: string; unit: string; domain: string }) {
  const c = document.createElementNS(ns, 'circle')
  c.setAttribute('cx', String(x)); c.setAttribute('cy', String(y)); c.setAttribute('r', '5')
  c.setAttribute('class', `port ${dir}${p.domain === 'static' ? ' static' : ''}`)
  const t = document.createElementNS(ns, 'title'); t.textContent = `${p.id}: ${p.type} [${p.unit}] ${portDomain(node, p)}`; c.append(t)
  if (dir === 'out') {
    c.setAttribute('data-out-port', p.id)   // (for finding it; a wire is dropped only on inputs: data-port)
    c.addEventListener('pointerdown', ev => {
      ev.stopPropagation()
      // no native drag or text selection from here: a selection left by an earlier gesture made the browser start its own
      // drag-and-drop on the second wire and cancel the pointer (pointercancel), so the drop never came
      ev.preventDefault()
      wireFrom = { node, port: p.id }
      const svg = $('graph') as unknown as SVGSVGElement
      const box = svg.getBoundingClientRect()
      const a = { x: view!.content.nodes[node]!.at.x + x, y: view!.content.nodes[node]!.at.y + y }
      const move = (e: PointerEvent) => {
        // a node with hidden ports opens under a wire being brought to it (the graph is redrawn, so find the line again)
        const over = (document.elementFromPoint(e.clientX, e.clientY) as Element | null)?.closest('g.gnode') as SVGGElement | null
        const id = over?.dataset['node']
        if (id && id !== node && shownPorts(id, 'in').hidden) { wireOpened.add(id); drawGraph() }
        svg.querySelector('.wire')?.setAttribute('d', `M${a.x},${a.y} L${e.clientX - box.left},${e.clientY - box.top}`)
      }
      const up = (e: PointerEvent) => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up)
        svg.querySelector('.wire')?.setAttribute('d', '')
        const reclose = wireOpened.size > 0
        if (e.type === 'pointercancel') { wireFrom = null; wireOpened.clear(); if (reclose) drawGraph(); return }
        // the input under the pointer, even under an existing wire's wide hit area (an occupied input is often covered
        // by the very wire it takes: a drop there used to do nothing, silently)
        const target = document.elementsFromPoint(e.clientX, e.clientY).find(x => x.hasAttribute('data-port')) ?? null
        const tnode = target?.getAttribute('data-node'), tport = target?.getAttribute('data-port')
        if (wireFrom && tnode && tport) {
          void connectWire(wireFrom, { node: tnode, port: tport })
        }
        wireFrom = null
        wireOpened.clear(); if (reclose) drawGraph()
      }
      // on the window, not the svg: a release over anything laid over the graph (or after a redraw mid-drag) used to be lost
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up)
    })
  } else {
    c.setAttribute('data-node', node)
    c.setAttribute('data-port', p.id)
  }
  return c
}

// ---------------------------------------------------------------- proposals
let proposals: any[] = []
async function loadProposals() {
  const r = await api('/api/proposals')
  proposals = Array.isArray(r) ? r : Object.values(r).filter((x: any) => x && x.id)
  drawProposals()
}

function drawProposals() {
  const root = $('proposals')
  root.innerHTML = ''
  if (!proposals.length) {
    const empty = document.createElement('p')
    empty.className = 'quiet'
    empty.textContent = (view as any)?.ai ? '아직 제안이 없습니다. 입력줄에 아이디어를 적으면 RENAT AI가 연구해 새 모듈로 제안합니다.' : 'RENAT AI 연결 안 됨'
    root.append(empty)
    return
  }
  for (const p of [...proposals].reverse()) {
    const d = document.createElement('div')
    d.className = `prop ${p.status}`
    const conf = p.evidence?.conformance
    const cases = conf ? `${conf.cases.filter((c: any) => c.ok).length}/${conf.cases.length} 시험 통과` : ''
    d.innerHTML = `<p><b></b></p><p class="intent"></p><p class="ev"></p><div class="acts"></div>`
    d.querySelector('b')!.textContent = p.module?.title ?? p.module?.id ?? '검증 중'
    d.querySelector('.intent')!.textContent = `“${p.intent}” — ${p.origin}`
    d.querySelector('.ev')!.textContent = p.status === 'rejected' ? `거절: ${p.error}` : p.status === 'applied' ? `적용됨 (r${p.appliedAt?.revision})` : `${cases}${p.evidence?.isolation ? ` · 격리 ${p.evidence.isolation}` : ''}${p.evidence?.validate_ms ? ` · ${p.evidence.validate_ms} ms` : ''}`
    if (p.status === 'validated') {
      const acts = d.querySelector('.acts')!
      const a = document.createElement('button'); a.className = 'primary'; a.textContent = '작품에 적용'; a.dataset.apply = p.id
      const tr = document.createElement('button'); tr.textContent = '적용 전에 재기'; tr.dataset.trial = p.id
      const ls = document.createElement('button'); ls.textContent = '적용 전에 듣기'; ls.dataset.listen = p.id
      const r = document.createElement('button'); r.textContent = '거절'; r.dataset.reject = p.id
      acts.append(a, ls, tr, r)
      const t = trials.get(p.id)
      if (t) { const q = document.createElement('p'); q.className = 'ev trial'; q.textContent = t; d.append(q) }
    }
    root.append(d)
  }
  wireProposalButtons(root)
  if (!window.matchMedia('(min-width: 1400px)').matches) drawInspector()
}

// what trying a proposal in a copy of the work measured (nothing in the work changes): proposal id → one line
const trials = new Map<string, string>()
function trialLine(r: any): string {
  if (!r.ok) return `재지 못했습니다: ${r.message ?? r.code}`
  const a = r.speaker?.now, b = r.speaker?.with_proposal
  if (!b) return r.error ? `새 노드 오류: ${r.error}` : '스피커에 닿지 않습니다 (연결 제안 없음)'
  const f = (x: number | null | undefined, d = 1) => (x == null || !Number.isFinite(x) ? '—' : x.toFixed(d))
  const lufs = `음량 ${f(a?.integrated_lufs)} → ${f(b.integrated_lufs)} LUFS`
  const peak = `최고 ${f(b.true_peak_dbtp)} dBTP`
  const bright = a?.crossings_hz ? `밝기(영교차) ×${f(b.crossings_hz / a.crossings_hz, 2)}` : `영교차 ${f(b.crossings_hz, 0)} Hz`
  return `미리 잰 값: ${lufs} · ${peak} · ${bright}${r.error ? ` · 새 노드 오류: ${r.error}` : ''}`
}

function wireProposalButtons(root: HTMLElement) {
  root.querySelectorAll<HTMLButtonElement>('[data-listen]').forEach(b => (b.onclick = () => {
    const p = proposals.find(x => x.id === b.dataset.listen)
    void listenAlternative(`proposal:${b.dataset.listen}`, `제안 "${p?.module?.title ?? p?.module?.id ?? b.dataset.listen}"`, `/api/proposals/${encodeURIComponent(b.dataset.listen!)}/realtime-plan`)
  }))
  root.querySelectorAll<HTMLButtonElement>('[data-trial]').forEach(b => (b.onclick = async () => {
    b.disabled = true; b.textContent = '재는 중…'
    trials.set(b.dataset.trial!, trialLine(await api(`/api/proposals/${b.dataset.trial}/trial`, {})))
    drawProposals()
  }))
  root.querySelectorAll<HTMLButtonElement>('[data-apply]').forEach(b => (b.onclick = async () => {
    const r = await api(`/api/proposals/${b.dataset.apply}/apply`, { by: 'human', expected: { revision: view!.head.revision, hash: view!.head.hash } })
    if (r.ok) { toast('새 기능을 작품에 적용했습니다. 되돌리기로 취소할 수 있습니다.'); selected = r.node } else toast(refusal(r, '적용하지 못했습니다'), true)
    await loadProposals(); refresh()
  }))
  root.querySelectorAll<HTMLButtonElement>('[data-reject]').forEach(b => (b.onclick = async () => { await api(`/api/proposals/${b.dataset.reject}/reject`, {}); loadProposals() }))
}

// ---------------------------------------------------------------- Constraint Pin (relations between values)
function constraintBlock(nodeId: string): HTMLElement {
  const b = document.createElement('div')
  b.className = 'block constraints'
  b.innerHTML = '<h3>관계 고정</h3>'
  if (!view) return b
  const name = (id: string) => view!.content.nodes[id]?.label || id
  const REL: Record<string, string> = { ratio: '×', offset: '+', order: '≤' }
  const broken = new Set(view.issues.warnings.filter(w => w.code === 'constraint-broken').map(w => w.at))
  for (const k of Object.values(view.content.constraints ?? {})) {
    if (k.a.node !== nodeId && k.b.node !== nodeId) continue
    const row = document.createElement('div')
    row.className = 'state-row'
    const txt = k.rel === 'order' ? `${name(k.a.node)}.${k.a.param} ≤ ${name(k.b.node)}.${k.b.param}` : `${name(k.b.node)}.${k.b.param} = ${name(k.a.node)}.${k.a.param} ${REL[k.rel]} ${k.value}`
    row.innerHTML = '<span></span><button>해제</button>'
    row.querySelector('span')!.textContent = txt + (broken.has(k.id) ? ' (지금 깨져 있음)' : '')
    ;(row.querySelector('button') as HTMLButtonElement).onclick = () => commit(`관계 ${k.id} 해제`, [{ op: 'removeConstraint', id: k.id }])
    b.append(row)
  }
  // pin a new relation: this node's value and another node's value, as they are now
  const nums = (id: string) => (view!.surfaces[id]?.controls ?? []).filter(c => c.type === 'number' || c.type === 'integer')
  const mine = nums(nodeId)
  const others = Object.values(view.content.nodes).filter(n => n.id !== nodeId && nums(n.id).length)
  if (!mine.length || !others.length) { if (!b.querySelector('.state-row')) b.hidden = true; return b }   // (a heading over nothing says nothing)
  const f = document.createElement('div')
  f.className = 'new-constraint'
  const sel = (opts: [string, string][]) => { const s = document.createElement('select'); for (const [v, t] of opts) { const o = document.createElement('option'); o.value = v; o.textContent = t; s.append(o) } return s }
  const pa = sel(mine.map(c => [c.id, c.label]))
  const rel = sel([['ratio', '× 비율 유지'], ['offset', '+ 차이 유지'], ['order', '≤ 순서 유지']])
  const nb = sel(others.map(n => [n.id, n.label || n.id]))
  const pb = document.createElement('select')
  const fillPb = () => { pb.innerHTML = ''; for (const c of nums(nb.value)) { const o = document.createElement('option'); o.value = c.id; o.textContent = c.label; pb.append(o) } }
  nb.onchange = fillPb; fillPb()
  const go = document.createElement('button'); go.textContent = '고정'
  go.title = 'AI와 자동화가 이 관계를 깨는 변경을 하면 적용하지 않고 충돌 대기로 둡니다. 지금 값으로 비율·차이를 정합니다'
  go.onclick = () => {
    const va = Number(view!.surfaces[nodeId]?.controls.find(c => c.id === pa.value)?.value), vb = Number(view!.surfaces[nb.value]?.controls.find(c => c.id === pb.value)?.value)
    const value = rel.value === 'ratio' ? (va ? vb / va : NaN) : rel.value === 'offset' ? vb - va : undefined
    if (value !== undefined && !Number.isFinite(value)) return toast('지금 값으로는 비율을 정할 수 없습니다(0으로 나눔)', true)
    const id = `k${Date.now().toString(36)}`
    commit(`관계 고정 ${nodeId}.${pa.value} ${REL[rel.value]} ${nb.value}.${pb.value}`, [{ op: 'putConstraint', constraint: { id, a: { node: nodeId, param: pa.value }, b: { node: nb.value, param: pb.value }, rel: rel.value as any, ...(value !== undefined ? { value: Number(value.toPrecision(12)) } : {}) } }])
  }
  f.append(pa, rel, nb, pb, go)
  b.append(f)
  return b
}

// ---------------------------------------------------------------- versions (save, compare, bring back)
let versions: { id: string; label: string; revision: number; origin: string }[] = []
async function loadVersions() {
  const r = await api('/api/versions')
  versions = Array.isArray(r) ? r : Object.values(r).filter((x: any) => x && x.id) as typeof versions
  drawVersions()
}
function drawVersions() {
  const ul = document.querySelector('#versions ul')!
  ul.innerHTML = ''
  for (const v of [...versions].reverse()) {
    const li = document.createElement('li')
    li.innerHTML = '<span class="name"></span> <button data-listen title="소리를 켠 채 이 버전을 지금 위치부터 듣습니다(작품은 바뀌지 않음)">듣기</button> <button data-cmp>비교</button> <button data-offer>되가져오기</button><div class="cmp quiet"></div>'
    li.querySelector('.name')!.textContent = `${v.label} · r${v.revision}`
    ;(li.querySelector('[data-listen]') as HTMLButtonElement).onclick = () => listenVersion(v)
    ;(li.querySelector('[data-cmp]') as HTMLButtonElement).onclick = async () => {
      const box = li.querySelector('.cmp')!
      box.textContent = '두 상태를 다시 렌더링해 비교하는 중…'
      const r = await api(`/api/versions/${v.id}/compare`)
      if (!r.ok) { box.textContent = r.message ?? '비교하지 못했습니다'; return }
      const diff = Object.entries(r.nodes as Record<string, any>).filter(([, n]) => n.status !== 'same')
      const name = (id: string) => view?.content.nodes[id]?.label ?? id
      box.textContent = diff.length === 0 ? '지금과 같습니다 (모든 출력이 같음)' : diff.map(([id, n]) => {
        if (n.status !== 'different') return `${name(id)}: ${n.status === 'only-now' ? '지금만 있음' : '버전에만 있음'}`
        const d = Object.entries(n.outputs as Record<string, any>).filter(([, o]) => (o.max_abs_diff ?? 0) > 0 || o.note === 'different').map(([p, o]) => o.max_abs_diff !== undefined ? `${p} 최대 차 ${fmt(o.max_abs_diff)}` : `${p} 다름`)
        return `${name(id)}: ${d.join(', ')}`
      }).join(' · ') + ' (다시 렌더링한 결과 비교, 점수 없음)'
    }
    ;(li.querySelector('[data-offer]') as HTMLButtonElement).onclick = async () => {
      const r = await api(`/api/versions/${v.id}/offer`, {})
      if (r.code === 'conflict-pending') toast(r.duplicate ? '이미 후보로 올라와 있습니다' : '버전으로 되돌리는 변경을 후보로 올렸습니다. 오른쪽 "충돌 대기"에서 고른 항목만 채택하세요.')
      else toast(refusal(r, '되가져오지 못했습니다'), true)
      refresh()
    }
    ul.append(li)
  }
}
/** Listen to a saved version from the current position (A/B against the work); back with the toolbar button. */
async function listenVersion(v: { id: string; label: string }) { return listenAlternative(v.id, `버전 "${v.label}"`, `/api/versions/${encodeURIComponent(v.id)}/realtime-plan`) }
/** Listen to something that is not the work (a saved version, a sweep candidate) at the current position. */
async function listenAlternative(id: string, label: string, url: string) {
  if (!audio || !view) { toast('먼저 "소리 켜기"를 누르세요'); return }
  const plan = await api(url)
  if (plan.status >= 400 || !plan.nodes) { toast(plan.error ?? '이 버전의 실시간 계획을 만들지 못했습니다', true); return }
  if (plan.audio_hz !== audio.ctx.sampleRate) { toast('이 버전은 오디오 표본률이 달라 바로 바꿔 들을 수 없습니다', true); return }
  setHearing({ id, label, plan })
  seekAudio(t01, plan)
}
function setHearing(h: typeof hearingVersion) {
  if (h?.id !== 'intent') previewEnd()
  hearingVersion = h
  const b = $('version-off') as HTMLButtonElement
  b.hidden = !h
  b.textContent = h ? `${h.label} 듣는 중 · 지금 작품으로` : ''
}
$('version-off').onclick = () => { if (!hearingVersion) return; setHearing(null); seekAudio(t01, playingPlan ?? lastPlan); previewEnd() }
$('save-version').onclick = async () => {
  const label = prompt('버전 이름', `r${view?.head.revision ?? ''}`)
  if (label === null) return
  await api('/api/versions', { label })
  loadVersions()
}

// ---------------------------------------------------------------- conflict-pending (Override & Pin)
/** One readable line per op; the current value is shown next to the proposed one. */
function describeOp(op: any): string {
  const n = op.node ? view?.content.nodes[op.node] : null
  const name = n ? (n.label || n.id) : op.node ?? op.id ?? ''
  switch (op.op) {
    case 'setParam': return `${name} · ${op.param}: ${JSON.stringify(n?.params[op.param] ?? '기본값')} → ${JSON.stringify(op.value)}${n?.protected.includes(op.param) ? ' (보호됨)' : ''}`
    case 'setProtected': return `${name} 보호 대상 → [${(op.params ?? []).map((p: string) => p === '@state' ? '붙잡은 상태' : p).join(', ')}]`
    case 'setPinned': return `${name} 노드 ${op.pinned ? '고정' : '고정 해제'}`
    case 'putConstraint': return `관계 고정 ${op.constraint.id}`
    case 'removeConstraint': return `관계 해제 ${op.id}`
    case 'setRegions': return `${name} · ${op.param}: 시간 구간 ${op.regions.length}개`
    case 'setOverride': return `${name} · ${op.param}: ${op.mode === 'map' ? `고정 매핑 ${op.points.length}점` : `기본값 ${op.mode === 'mul' ? '×' : '+'} ${op.amount}`}`
    case 'clearOverride': return `${name} · ${op.param}: 비율 해제`
    case 'removeNode': return `${name} 노드 삭제`
    case 'addNode': return `노드 추가: ${op.node?.label || op.node?.id}`
    case 'connect': return `연결 ${op.edge?.from?.node}.${op.edge?.from?.port} → ${op.edge?.to?.node}.${op.edge?.to?.port}`
    case 'disconnect': return `연결 해제 ${op.id}`
    default: return `${op.op} ${name}`
  }
}

const REASON: Record<string, string> = { constraint: '고정된 관계를 깸', pinned: '고정된 노드', protected: '보호된 값과 충돌', stale: '그 사이 작품이 바뀜', forbidden: '사람만 할 수 있는 변경', version: '저장한 버전으로 되돌리는 변경', offered: 'AI의 제안(들어 보고 채택하거나 거절)' }

function drawPending(root: HTMLElement = $('pending')) {
  const list: any[] = view?.pending ?? []
  $('pending-wrap').hidden = !list.length
  root.innerHTML = ''
  for (const c of list) {
    const d = document.createElement('div')
    d.className = 'prop pending'
    d.innerHTML = `<p><b></b></p><p class="ev"></p><ul class="ops"></ul><div class="acts"></div>`
    d.querySelector('b')!.textContent = c.label || '이름 없는 변경'
    d.querySelector('.ev')!.textContent = `${c.origin} · r${c.base.revision} 기준 · ${REASON[c.reason.code] ?? c.reason.code}: ${c.reason.message}`
    const ul = d.querySelector('.ops')!
    c.ops.forEach((op: any, i: number) => {
      const li = document.createElement('li')
      const lab = document.createElement('label')
      const gone = c.orphaned?.includes(i) ?? false
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !gone; cb.dataset.op = String(i)
      const need = c.needs?.[i]
      lab.append(cb, document.createTextNode(' ' + describeOp(op) + (gone ? ' (대상 없음: 그 사이 삭제됨)' : '') + (need ? ` (필요: ${need.map((j: number) => j + 1).join(', ')}번 항목)` : '')))
      li.append(lab); ul.append(li)
    })
    const acts = d.querySelector('.acts')!
    const a = document.createElement('button'); a.className = 'primary'; a.textContent = '고른 항목 채택'; a.dataset.adopt = c.id
    const r = document.createElement('button'); r.textContent = '거절'; r.dataset.rejectPending = c.id
    // hear it before deciding (the ticked items, applied to a copy; the work is unchanged)
    const h = document.createElement('button'); h.textContent = '고른 항목 듣기'; h.className = 'pending-listen'; h.title = '소리를 켠 채, 고른 항목을 적용했을 때의 소리를 지금 위치부터 듣습니다(작품은 바뀌지 않음)'
    h.onclick = () => {
      const ops = [...d.querySelectorAll<HTMLInputElement>('input[data-op]')].filter(x => x.checked).map(x => Number(x.dataset.op))
      if (!ops.length) return toast('들을 항목을 하나 이상 고르세요', true)
      void listenAlternative(`pending:${c.id}`, `후보 "${c.label || c.id}"`, `/api/pending/${encodeURIComponent(c.id)}/realtime-plan?ops=${ops.join(',')}`)
    }
    // measure it against the work (speaker level and pitch): numbers beside the ears
    const mz = document.createElement('button'); mz.textContent = '고른 항목 재기'; mz.className = 'pending-measure'
    const mres = document.createElement('p'); mres.className = 'quiet pending-result'
    mz.onclick = async () => {
      const ops = [...d.querySelectorAll<HTMLInputElement>('input[data-op]')].filter(x => x.checked).map(x => Number(x.dataset.op))
      if (!ops.length) return toast('잴 항목을 하나 이상 고르세요', true)
      mres.textContent = '지금 작품과 후보를 렌더하는 중…'
      const m = await api(`/api/pending/${encodeURIComponent(c.id)}/measure`, { ops })
      if (!m.ok) { mres.textContent = refusal(m, '재지 못했습니다'); return }
      const dl = (m.candidate.rms_db ?? -120) - (m.now.rms_db ?? -120)
      const dp = m.now.pitch_hz && m.candidate.pitch_hz ? 1200 * Math.log2(m.candidate.pitch_hz / m.now.pitch_hz) : null
      mres.textContent = `${m.output.node}.${m.output.port}: 크기 ${dl >= 0 ? '+' : '−'}${Math.abs(dl).toFixed(2)} dB${dp !== null ? ` · 음높이 ${dp >= 0 ? '+' : '−'}${Math.abs(dp).toFixed(0)} cent (${m.now.pitch_hz.toFixed(1)} → ${m.candidate.pitch_hz.toFixed(1)} Hz)` : ''} · 최대 ${fmt(m.now.peak)} → ${fmt(m.candidate.peak)}`
    }
    acts.append(a, h, mz, r)
    d.append(mres)
    root.append(d)
  }
  wirePending(root)
}

function wirePending(root: HTMLElement) {
  root.querySelectorAll<HTMLButtonElement>('[data-adopt]').forEach(b => (b.onclick = async () => {
    const box = b.closest('.prop')!
    const ops = [...box.querySelectorAll<HTMLInputElement>('input[data-op]')].filter(x => x.checked).map(x => Number(x.dataset.op))
    if (!ops.length) return toast('채택할 항목을 하나 이상 고르세요', true)
    const r = await api(`/api/pending/${b.dataset.adopt}/adopt`, { expected: { revision: view!.head.revision, hash: view!.head.hash }, ops })
    if (r.ok) toast('채택했습니다. 되돌리기로 취소할 수 있습니다.')
    else toast(r.code === 'protected' ? `${r.message} — 보호를 먼저 풀어야 채택할 수 있습니다`
      : r.code === 'needs-ops' ? `고른 항목이 ${r.needs.map((j: number) => j + 1).join(', ')}번 항목에 기댑니다. 그 항목도 고르세요.` : r.message ?? '채택하지 못했습니다', true)
    refresh()
  }))
  root.querySelectorAll<HTMLButtonElement>('[data-reject-pending]').forEach(b => (b.onclick = async () => {
    const r = await api(`/api/pending/${b.dataset.rejectPending}/reject`, {})
    if (!r.ok) toast(refusal(r, '거절하지 못했습니다'), true)
    refresh()
  }))
}

// ---------------------------------------------------------------- wiring
function drawAll() {
  drawHeader()
  if (tools.length) drawTools()
  drawPending()
  drawGraph()
  drawInspector()
  drawStage()
  drawArc()
  const pal = $('palette') as HTMLSelectElement
  if (view && pal.options.length !== view.palette.length) {
    pal.innerHTML = ''
    for (const m of view.palette) { const o = document.createElement('option'); o.value = m.hash; o.textContent = `${m.title} (${m.runtime}${m.trust === 'ai-generated' ? ', AI 생성' : ''})`; pal.append(o) }
  }
}

$('add').onclick = async () => {
  if (!view) return
  const hash = ($('palette') as HTMLSelectElement).value
  const m = view.palette.find(x => x.hash === hash)!
  const base = m.id.split('.').slice(-1)[0]!.replace(/[^A-Za-z0-9_]/g, '_')
  let id = base, k = 2
  while (view.content.nodes[id]) id = `${base}_${k++}`
  const n = Object.keys(view.content.nodes).length
  const ops: Op[] = []
  if (!view.content.modules[hash]) ops.push({ op: 'pinModule', pin: { id: m.id, version: m.version, hash, runtime: m.runtime as any } })
  // with a node selected, the new one goes in after it, in its signal path (one undo takes both back): the selected
  // node's first output of a type the new node takes feeds it, and whatever that output fed is fed by the new node
  // instead, as inserting an operator on a wire does in node tools. Without a fit, it is only added.
  const after = selected ? view.content.nodes[selected] : undefined
  const outP = after ? view.surfaces[after.id]?.outputs.find(o => m.ins?.some(i => i.type === o.type)) : undefined
  const inP = outP ? (m.ins?.find(i => i.type === outP.type && !i.optional) ?? m.ins?.find(i => i.type === outP.type)) : undefined
  const myOut = outP ? m.outs?.find(o => o.type === outP.type) : undefined
  const at = after && outP ? { x: after.at.x + 220, y: after.at.y + 40 } : { x: 40 + (n % 5) * 200, y: 30 + Math.floor(n / 5) * 90 }
  const audio = !!(after && outP && (after.domain === 'audio' || outP.domain === 'audio') && (m as { capabilities?: string[] }).capabilities?.includes('signal.domain-polymorphic'))
  ops.push({ op: 'addNode', node: { id, module: hash, label: m.title, params: {}, seed: 0, protected: [], state: null, at, ...(audio ? { domain: 'audio' as const } : {}) } })
  let how = ''
  if (after && outP && inP) {
    const fed = Object.values(view.content.edges).filter(e => e.from.node === after.id && e.from.port === outP.id)
    if (myOut) for (const e of fed) ops.push({ op: 'disconnect', id: e.id }, { op: 'connect', edge: { id: `${e.id}_via_${id}`, from: { node: id, port: myOut.id }, to: e.to, ...(e.delay ? { delay: e.delay } : {}) } })
    ops.push({ op: 'connect', edge: { id: `${after.id}_${outP.id}_${id}`, from: { node: after.id, port: outP.id }, to: { node: id, port: inP.id } } })
    how = ` (${after.label || after.id} 뒤에 이어 넣음)`
  }
  if (await commit(`${m.title} 추가${how}`, ops)) select(id)
}
async function historyMove(direction: 'undo' | 'redo') {
  if (!await flushControls() || !view) return
  let r = await api('/api/' + direction, { origin: 'human', expected: view.head })
  if (r.code === 'stale') {
    // the page's picture was behind (an edit of the person's own still landing): read the work again and step once
    // more only if the newest step is the person's own (never undo what someone else just did, unseen)
    const w = await api('/api/work')
    const top = direction === 'undo' ? w.history?.undo?.at(-1) : w.history?.redo?.at(-1)
    if (w.head && top?.origin === 'human') { view = w; r = await api('/api/' + direction, { origin: 'human', expected: w.head }) }
  }
  if (!r.ok) toast(refusal(r, direction === 'undo' ? '되돌리지 못했습니다' : '다시 실행하지 못했습니다'), true)
  await refresh()
}
$('undo').onclick = () => void historyMove('undo')
$('redo').onclick = () => void historyMove('redo')
// back to the speakers from listening to one node (dropped in f347ca3 with the undo/redo rewrite; restored 12-16)
$('monitor-off').onclick = () => listenTo(null)
// live input: while playing, the microphone in place of the takes marked live (take 0.1.2 `live`); the batch
// render and export keep the recordings — record the performance to keep it
let liveIn: { stream: MediaStream; src: MediaStreamAudioSourceNode } | null = null
let liveOpening = false
async function setLiveInput(on: boolean) {
  if (on) {
    if (!audio) { toast('먼저 재생을 시작하세요', true); return }
    if (liveOpening || liveIn) return // a second click while the microphone is opening: one stream only
    liveOpening = true
    let stream: MediaStream
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }) } finally { liveOpening = false }
    // sound stopped while the microphone was opening: close it again (the indicator goes off)
    if (!audio) { for (const t of stream.getTracks()) t.stop(); return }
    const src = audio.ctx.createMediaStreamSource(stream)
    src.connect(audio.node)
    liveIn = { stream, src }
    audio.node.port.postMessage({ type: 'live-input', on: true })
    const marked = view ? Object.values(view.content.nodes).filter(n => view!.content.modules[n.module]?.id === 'renat.prim.take' && Number(n.params['live'] ?? 0) >= 0.5).length : 0
    toast(marked ? `실시간 입력: '실시간'으로 표시한 녹음 ${marked}개 대신 마이크가 들립니다` : "실시간 입력이 켜졌습니다. 녹음 노드의 '실시간' 값을 1로 하면 그 자리에서 마이크가 들립니다")
  } else if (liveIn) {
    audio?.node.port.postMessage({ type: 'live-input', on: false })
    liveIn.src.disconnect(); for (const t of liveIn.stream.getTracks()) t.stop()
    liveIn = null
    lm.at.clear(); lm.carry.clear(); lm.lastS.clear()
  }
  $('live-in').setAttribute('aria-pressed', String(!!liveIn))
}
$('live-in').onclick = () => { setLiveInput(!liveIn).catch(e => toast(`마이크를 열지 못했습니다: ${(e as Error).message}`, true)) }
// sensor → work: a microphone take, kept beside the work (assets/<sha256>.f32) and placed as a `take` node
let rec: { ctx: AudioContext; stream: MediaStream; node: ScriptProcessorNode; parts: Float32Array[] } | null = null
async function startRecording() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
  const ctx = new AudioContext(), src = ctx.createMediaStreamSource(stream), node = ctx.createScriptProcessor(4096, 1, 1), parts: Float32Array[] = []
  node.onaudioprocess = e => parts.push(new Float32Array(e.inputBuffer.getChannelData(0)))
  src.connect(node); node.connect(ctx.destination)
  rec = { ctx, stream, node, parts }
  $('record').setAttribute('aria-pressed', 'true'); $('record').textContent = '녹음 멈춤'
}
async function stopRecording() {
  if (!rec) return
  const { ctx, stream, node, parts } = rec
  rec = null
  node.disconnect(); stream.getTracks().forEach(t => t.stop()); await ctx.close()
  $('record').setAttribute('aria-pressed', 'false'); $('record').textContent = '녹음'
  const n = parts.reduce((a, x) => a + x.length, 0)
  if (!n || !view) return toast('녹음된 소리가 없습니다', true)
  const all = new Float32Array(n); let o = 0
  for (const x of parts) { all.set(x, o); o += x.length }
  await placeTakes([{ data: all, rate: ctx.sampleRate, label: `녹음 ${(n / ctx.sampleRate).toFixed(1)}s`, domain: 'audio' }], '녹음 넣기')
}
/** Keep takes beside the work and place one `take` node per take, all in one command (one undo step). */
async function placeTakes(takes: { data: Float32Array; rate: number; label: string; domain: 'audio' | 'control'; source?: string }[], label: string) {
  if (!view) return
  const m = view.palette.find(x => x.id === 'renat.prim.take')
  if (!m) return toast('녹음 노드(take)를 쓸 수 없습니다', true)
  const ops: Op[] = [], ids: string[] = []
  if (!view.content.modules[m.hash]) ops.push({ op: 'pinModule', pin: { id: m.id, version: m.version, hash: m.hash, runtime: m.runtime as any } })
  let c = Object.keys(view.content.nodes).length
  for (const t of takes) {
    const r = await fetch('/api/assets', { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-renat-human': '1' }, body: t.data.buffer as ArrayBuffer }).then(x => x.json())
    if (!r.hash) return toast(`녹음을 저장하지 못했습니다: ${r.error ?? ''}`, true)
    let id = 'take', k = 2
    while (view.content.nodes[id] || ids.includes(id)) id = `take_${k++}`
    ids.push(id)
    ops.push({ op: 'addNode', node: { id, module: m.hash, label: t.label, params: { asset: r.hash, rate_hz: t.rate, ...(t.source ? { source: t.source } : {}) }, seed: 0, protected: [], state: null, domain: t.domain, at: { x: 40 + (c % 5) * 200, y: 30 + Math.floor(c / 5) * 90 } } as any })
    c++
  }
  if (await commit(label, ops)) select(ids[0]!)
}

// sensor → work: the camera as the body's control takes (src/core/body.ts: where movement is, how much, how spread,
// which way, brightness), 60 per second; while the piece plays, the takes marked live play the camera itself
const CAM_HZ = 60
let cam: { stream: MediaStream; video: HTMLVideoElement; t: number[]; ch: Record<BodyChannel, number[]>; hand: Record<string, number[]>; stop: boolean; pushedAt: number } | null = null
async function startCamera() {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 320, height: 240 } })
  const video = document.createElement('video')
  video.muted = true; video.playsInline = true; video.srcObject = stream
  await video.play()
  const W = 64, H = 48, cv = document.createElement('canvas'); cv.width = W; cv.height = H
  const g = cv.getContext('2d', { willReadFrequently: true })!
  const body = new BodyTracker(W, H), y = new Float32Array(W * H)
  const c = { stream, video, t: [] as number[], ch: Object.fromEntries(BODY_CHANNELS.map(b => [b[0], [] as number[]])) as Record<BodyChannel, number[]>, hand: Object.fromEntries(HAND_CHANNELS.map(n => [n, [] as number[]])) as Record<string, number[]>, stop: false, pushedAt: 0 }
  cam = c
  // hands (MediaPipe, served with the page): fingers, two hands, roll, pinch — when the model loads; the body's
  // whole-image channels go on either way
  // hands read off this thread (V2-IMPL-79): each frame goes to the worker, the newest hands come back; the page
  // never waits for the model. Inline only where no worker can run it.
  const hands = new HandTracker(), wk = new HandWorker()
  let hsLatest: HandSample | null = null, hsAt = 0, lastSeenAt = -1
  wk.onHands = (seen, t) => { hsLatest = hands.frame(seen, t / 1000); hsAt = t }
  const viaWorker = (await wk.ready) !== null
  if (!viaWorker) wk.close()
  const hl = viaWorker ? null : await handLandmarker()
  if (!viaWorker && !hl) toast('손 모델을 쓸 수 없어 몸 전체 움직임만 기록합니다', true)
  const frame = (now: number) => {
    if (c.stop) { if (viaWorker) wk.close(); return }
    g.drawImage(video, 0, 0, W, H)
    const px = g.getImageData(0, 0, W, H).data
    for (let i = 0; i < y.length; i++) y[i] = (0.2126 * px[i * 4]! + 0.7152 * px[i * 4 + 1]! + 0.0722 * px[i * 4 + 2]!) / 255
    const b = body.frame(y, now / 1000)
    let hs: HandSample | null = null
    let seenAt = now
    if (viaWorker) { wk.send(video, now); hs = hsLatest; seenAt = hsAt || now }
    else if (hl) { try { hs = handFrame(hl, hands, video, now) } catch { hs = null } }
    c.t.push(now / 1000)
    for (const [k] of BODY_CHANNELS) c.ch[k].push(b[k])
    for (const n of HAND_CHANNELS) c.hand[n]!.push(hs?.[n] ?? 0)
    pushBody(c, b, hs, now)
    // the point carried forward over how old these hands are now, plus one display frame (V2-IMPL-86)
    // (only on new hands: the same reading fed twice would read as a hand standing still)
    if (seenAt !== lastSeenAt) { lastSeenAt = seenAt; handPoints(hs, seenAt, (performance.now() - seenAt) / 1000 + 1 / 60) }
    next()
  }
  const next = () => ('requestVideoFrameCallback' in video ? (video as any).requestVideoFrameCallback((n: number) => frame(n)) : requestAnimationFrame(frame))
  next()
  $('camera').setAttribute('aria-pressed', 'true'); $('camera').textContent = '카메라 멈춤'
}
/**
 * The camera live (E1): while the piece plays, each body take marked live (take 0.1.3 `source` body.<name>, `live`
 * 1) plays this frame's value — the audio thread's sensor ring, one value per control sample since the last frame
 * (at most a quarter second: a stall does not pile up delay). The rest keep their recordings.
 */
function pushBody(c: NonNullable<typeof cam>, b: BodySample, h: HandSample | null, now: number) {
  const plan = playingPlan
  if (!audio || !view || !plan?.live_inputs?.length) { c.pushedAt = now; return }
  const n = Math.max(1, Math.min(Math.ceil(plan.control_hz / 4), Math.round(((now - (c.pushedAt || now - 1000 / CAM_HZ)) / 1000) * plan.control_hz)))
  c.pushedAt = now
  for (const l of plan.live_inputs as { node: string; gain: number }[]) {
    const nd = view.content.nodes[l.node], src = String(nd?.params['source'] ?? '')
    const v = src.startsWith('body.') ? b[src.slice(5) as BodyChannel] : src.startsWith('hand.') && h ? h[src.slice(5)] : undefined
    if (v === undefined) continue
    audio.node.port.postMessage({ type: 'live-ext', node: l.node, port: 'out', values: new Float64Array(n).fill(l.gain * v) })
  }
}
/** frames arrive unevenly: read both series at even times (linear between frames) */
function evenly(t: number[], v: number[], hz: number): Float32Array {
  const n = Math.max(0, Math.floor((t.at(-1)! - t[0]!) * hz)), o = new Float32Array(n)
  let j = 0
  for (let i = 0; i < n; i++) {
    const at = t[0]! + i / hz
    while (j + 1 < t.length - 1 && t[j + 1]! <= at) j++
    const a = t[j]!, b = t[j + 1] ?? a, u = b > a ? Math.min(1, Math.max(0, (at - a) / (b - a))) : 0
    o[i] = v[j]! + ((v[j + 1] ?? v[j]!) - v[j]!) * u
  }
  return o
}
async function stopCamera() {
  if (!cam) return
  const c = cam
  cam = null; c.stop = true
  c.stream.getTracks().forEach(t => t.stop())
  $('camera').setAttribute('aria-pressed', 'false'); $('camera').textContent = '카메라'
  if (c.t.length < 3) return toast('카메라 영상을 받지 못했습니다', true)
  // the body's channels as takes, each saying which it is (source body.<name>): one command, one undo step
  const names: Record<BodyChannel, string> = { presence: '움직임 확실도', energy: '움직임 양', cx: '좌우 위치', cy: '높이', spread: '퍼짐', dx: '좌우 속도', dy: '상하 속도', light: '밝기' }
  const sec = ((c.t.at(-1)! - c.t[0]!)).toFixed(1)
  // hands: the channels that moved while a hand was seen (a hand never shown adds no takes)
  const handTakes = HAND_CHANNELS.filter(n => {
    const v = c.hand[n]!, side = n.startsWith('l.') ? 'l' : n.startsWith('r.') ? 'r' : null
    const seen = side ? c.hand[`${side}.present`]!.some(x => x > 0.5) : c.hand['l.present']!.some((x, i) => x > 0.5 && c.hand['r.present']![i]! > 0.5)
    return seen && Math.max(...v) - Math.min(...v) > 1e-3
  })
  await placeTakes([...BODY_CHANNELS.map(([k]) => ({ data: evenly(c.t, c.ch[k], CAM_HZ), rate: CAM_HZ, label: `몸 ${names[k]} ${sec}s`, domain: 'control' as const, source: `body.${k}` })),
    ...handTakes.map(n => ({ data: evenly(c.t, c.hand[n]!, CAM_HZ), rate: CAM_HZ, label: `손 ${n} ${sec}s`, domain: 'control' as const, source: `hand.${n}` }))], '몸 넣기')
}
$('camera').onclick = () => (cam ? stopCamera() : startCamera()).catch(e => { toast(`카메라를 쓰지 못했습니다: ${e.message}`, true); cam?.stream.getTracks().forEach(t => t.stop()); cam = null; $('camera').setAttribute('aria-pressed', 'false'); $('camera').textContent = '카메라' })
$('record').onclick = () => (rec ? stopRecording() : startRecording()).catch(e => { toast(`녹음하지 못했습니다: ${e.message}`, true); rec = null; $('record').setAttribute('aria-pressed', 'false'); $('record').textContent = '녹음' })
$('sound').onclick = () => (audio ? stopAudio() : startAudio().catch(e => toast(`오디오를 시작하지 못했습니다: ${e.message}`, true)))
$('time').oninput = e => setTime(Number((e.target as HTMLInputElement).value) / 1000)
$('time').onchange = e => seekAudio(Number((e.target as HTMLInputElement).value) / 1000)
// Viewing state only. Switching desks never rebuilds the work, starts audio or clears selection.
for (const [id, cls] of [['tool-toggle','tools-open'], ['signal-toggle','signals-open']] as const) {
  $(id).onclick = () => {
    const open = document.body.classList.toggle(cls)
    $(id).setAttribute('aria-expanded', String(open))
    requestAnimationFrame(drawStage)
  }
}
for (const b of $('desk-nav').querySelectorAll<HTMLButtonElement>('button')) {
  b.onclick = () => {
    if (document.body.classList.contains('focus-mode')) setFocusMode(false)
    const section = document.querySelector<HTMLElement>(b.dataset.go!)!
    section.tabIndex = -1
    section.focus({ preventScroll: true })
    section.scrollIntoView({ block: 'start' })
  }
}
function screening(on: boolean) {
  document.body.classList.toggle('screening', on)
  $('screen').setAttribute('aria-pressed', String(on))
  $('edit-work').setAttribute('aria-pressed', String(!on))
  if (!on && document.body.classList.contains('focus-mode')) setFocusMode(false)
  document.querySelector('.stage')!.scrollTop = 0
  $('lanes').scrollTop = 0
  window.scrollTo(0, 0)
  requestAnimationFrame(() => { drawStage(); if (!on && view) drawGraph() })
}
$('screen').onclick = () => screening(true)
$('edit-work').onclick = () => screening(false)

const jump = $('jump-sec') as HTMLInputElement
function goSeconds(sec: number) {
  if (!view || !Number.isFinite(sec)) return
  if (playing) $('play').click()
  setTime(sec / view.content.clock.duration_s)
  seekAudio(t01)
}
function stepFrame(dir: number) {
  if (!view) return
  const { duration_s, frame_hz } = view.content.clock
  const fps = frame_hz ?? 30
  const frame = t01 * duration_s * fps
  goSeconds((dir > 0 ? Math.floor(frame + 1e-7) + 1 : Math.ceil(frame - 1e-7) - 1) / fps)
}
$('prev-step').onclick = () => stepFrame(-1)
$('next-step').onclick = () => stepFrame(1)
$('jump').onclick = () => {
  if (!view) return
  jump.max = String(view.content.clock.duration_s)
  jump.value = (t01 * view.content.clock.duration_s).toFixed(4)
  $('jump').hidden = true
  jump.hidden = false
  jump.focus()
  jump.select()
}
jump.onblur = () => { jump.hidden = true; $('jump').hidden = false }
jump.onkeydown = e => {
  if (e.key !== 'Escape' && e.key !== 'Enter') return
  e.preventDefault()
  if (e.key === 'Enter') {
    if (!jump.value || !jump.reportValidity()) return
    goSeconds(jump.valueAsNumber)
  }
  jump.blur()
  $('jump').focus()
}
// Absolute seconds, local to this open work. Never rebind a mark beyond a shortened work.
let strikeHash = '', strikeNode = '', strikeRead = 0
function clearStrikes() {
  strikeRead++
  strikeHash = strikeNode = ''
  $('strikes').replaceChildren()
  $('strikes').hidden = true
  $('time-wrap').querySelectorAll('.hit-tick').forEach(el => el.remove())
  document.querySelectorAll('.strike-list').forEach(el => el.setAttribute('aria-pressed', 'false'))
}
async function strikes(node: string, lane: HTMLElement) {
  const close = strikeNode === node
  clearStrikes()
  if (close || !view || render?.hash !== view.head.hash || render.nodes[node]?.stale) return
  const serial = strikeRead
  strikeNode = node
  strikeHash = view.head.hash
  const duration = view.content.clock.duration_s
  const row = $('strikes')
  row.hidden = false
  lane.querySelector('.strike-list')?.setAttribute('aria-pressed','true')
  row.textContent = '충돌 시점 확인 중…'
  const result = await api('/api/world-events?kind=strike&limit=96&node=' + encodeURIComponent(node))
  if (serial !== strikeRead) return
  if (result.status !== 200 || view.head.hash !== strikeHash || result.hash !== strikeHash ||
      result.revision !== view.head.revision || !Array.isArray(result.events)) {
    clearStrikes()
    toast(LANG === 'ko' ? '현재 버전의 충돌 기록을 읽을 수 없습니다.' : 'Impact data unavailable for this revision.', true)
    return
  }
  const count = result.events.length
  row.textContent = '충돌 ' + count + ' / ' + result.total
  for (const hit of result.events) {
    const tick = document.createElement('span')
    tick.className = 'hit-tick'
    tick.style.left = Math.min(100, 100 * hit.t / duration) + '%'
    $('time-wrap').append(tick)
    const go = document.createElement('button')
    go.textContent = hit.t.toFixed(3) + ' s · ' + hit.speed.toFixed(2) + ' m/s'
    go.title = hit.a + ' ↔ ' + hit.b + ' · (' + hit.at.join(', ') + ') m'
    go.onclick = () => {
      if (!view || view.head.hash !== result.hash || view.head.revision !== result.revision) return clearStrikes()
      goSeconds(hit.t)
      lane.scrollIntoView({ block: 'nearest' })
      for (const b of row.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b === go))
    }
    row.append(go)
  }
}
const marks = new Set<number>()
let markedDuration = -1
function drawMarks(duration: number) {
  const row = $('cues')
  markedDuration = duration
  row.replaceChildren()
  row.hidden = marks.size === 0
  $('time-wrap').querySelectorAll('.mark-tick').forEach(el => el.remove())
  for (const sec of [...marks].sort((a,b) => a-b)) {
    if (sec <= duration && duration > 0) {
      const tick = document.createElement('span')
      tick.className = 'mark-tick'
      tick.style.left = (100 * sec / duration) + '%'
      $('time-wrap').append(tick)
    }
    const pair = document.createElement('span')
    const go = document.createElement('button'), remove = document.createElement('button')
    go.textContent = sec.toFixed(3) + ' s'
    go.disabled = sec > duration
    go.onclick = () => goSeconds(sec)
    remove.textContent = '×'
    remove.setAttribute('aria-label', (LANG === 'ko' ? '표시 삭제 ' : 'Remove mark ') + go.textContent)
    remove.onclick = () => { marks.delete(sec); drawMarks(markedDuration); $('cue').focus() }
    pair.append(go, remove)
    row.append(pair)
  }
}
$('cue').onclick = () => {
  if (!view) return
  const duration = view.content.clock.duration_s
  marks.add(Math.min(duration, Math.round(t01 * duration * 1e6) / 1e6))
  drawMarks(duration)
}
let playing = 0
$('play').onclick = () => {
  $('play').toggleAttribute('data-playing', !playing)
  if (playing) { cancelAnimationFrame(playing); playing = 0; $('play').textContent = '재생'; return }
  $('play').textContent = '정지'
  let last = performance.now()
  const tick = (now: number) => {
    const d = view?.content.clock.duration_s ?? 1
    setTime((t01 + (now - last) / 1000 / d) % 1)
    last = now
    playing = requestAnimationFrame(tick)
  }
  playing = requestAnimationFrame(tick)
}
$('intent').addEventListener('submit', async e => {
  e.preventDefault()
  const input = $('intent-text') as HTMLInputElement
  const text = input.value.trim()
  if (!text) return
  const r = await api('/api/intent', { text })
  if (r.ok === false || r.status >= 400) toast(refusal(r, 'RENAT AI에 전달하지 못했습니다'), true)
  else { toast('RENAT AI가 연구를 시작했습니다. 제안이 오면 오른쪽에 표시됩니다.'); input.value = '' }
})
/** everything the workspace can do, for the command palette (Ctrl/⌘+K): the page's buttons, adding any module,
 * choosing any node, and going to any panel */
function paletteItems(): PaletteItem[] {
  const groupOf = (b: HTMLElement) => (b.closest('.tgroup') as HTMLElement | null)?.getAttribute('aria-label')
    ?? (b.closest('#inspector') ? (view?.content.nodes[selected ?? '']?.label ?? '노드') : b.closest('.side') ? '작품' : b.closest('.structure') ? '구조' : b.closest('.deck') ? '재생' : '작업')
  const items = buttonsAsItems(document, groupOf)
  const pal = $('palette') as HTMLSelectElement
  const modules = new Map(view?.palette.map(m => [m.hash, m]))
  for (const o of [...pal.options]) {
    const m = modules.get(o.value)
    if (!m) continue
    const name = m.id.split('.').at(-1)!
    const after = selected && view?.surfaces[selected]?.outputs.find(p => m.ins?.some(i => i.type === p.type))
    const where = after ? `${selected} · ${after.id} → ${m.title}` : (LANG === 'ko' ? '새 노드' : 'New node')
    items.push({ id: `add:${name}:${o.value}`, group: '노드 추가', label: o.textContent ?? o.value, hint: where + ' · ' + name,
      run: () => { if (o.parentElement === pal) { pal.value = o.value; ($('add') as HTMLButtonElement).click() } } })
  }
  // wires from the selected node to every input of the others, and into it from every output: making connections
  // by keyboard, and by name, without aiming at dots (a refused one says why, as a drag would)
  if (view && selected && view.surfaces[selected]) {
    const me = selected, label = (id: string) => view!.content.nodes[id]?.label || id
    for (const [id, s] of Object.entries(view.surfaces)) {
      if (id === me) continue
      for (const o of view.surfaces[me]!.outputs) for (const i of s.inputs)
        items.push({ id: `wire:${me}.${o.id}>${id}.${i.id}`, group: '잇기', label: `${label(me)}.${o.id} → ${label(id)}.${i.id}`, hint: `잇기 연결 · ${o.type} → ${i.type}`, run: () => void connectWire({ node: me, port: o.id }, { node: id, port: i.id }) })
      for (const o of s.outputs) for (const i of view.surfaces[me]!.inputs)
        items.push({ id: `wire:${id}.${o.id}>${me}.${i.id}`, group: '잇기', label: `${label(id)}.${o.id} → ${label(me)}.${i.id}`, hint: `잇기 연결 · ${o.type} → ${i.type}`, run: () => void connectWire({ node: id, port: o.id }, { node: me, port: i.id }) })
    }
  }
  for (const [id, n] of Object.entries(view?.content.nodes ?? {})) items.push({ id: `node:${id}`, group: '노드 고르기', label: n.label || id, hint: id, run: () => { select(id); drawGraph() } })
  items.push({ id: 'focus-mode', group: '보기', label: document.body.classList.contains('focus-mode') ? '옆 패널 펴기' : '집중 보기 (옆 패널 접기)', hint: '\\ 키', run: () => setFocusMode(!document.body.classList.contains('focus-mode')) })
  items.push(LANG === 'en'
    ? { id: 'lang:ko', group: 'Language', label: '한국어', hint: 'Korean', run: () => chooseLanguage('ko') }
    : { id: 'lang:en', group: '언어', label: 'English', hint: '영어로 보기', run: () => chooseLanguage('en') })
  for (const h of document.querySelectorAll<HTMLElement>('.side h2')) items.push({ id: `go:${h.textContent}`, group: '보기', label: h.textContent ?? '', run: () => h.scrollIntoView({ block: 'start', behavior: 'smooth' }) })
  return items
}
// the graph by keyboard (V2-IMPL-110): arrows move the selection to the nearest node that way, Enter goes to the
// inspector; a screen reader hears the node's name and kind. Wires are made from the palette ("잇기").
$('graph').addEventListener('keydown', e => {
  if (!view) return
  const nodes = Object.values(view.content.nodes)
  if (!nodes.length) return
  const dir = ({ ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] } as Record<string, number[]>)[e.key]
  if (dir) {
    e.preventDefault()
    const from = selected ? view.content.nodes[selected] : undefined
    let best: string | undefined, bestD = Infinity
    // Alt + ←/→ follows the wires instead of the layout: to what this node feeds, or to what feeds it
    // (↑/↓ with Alt step among the others at the same end)
    if (from && e.altKey) {
      const edges = Object.values(view.content.edges)
      const next = e.key === 'ArrowRight' ? edges.filter(x => x.from.node === from.id).map(x => x.to.node)
        : e.key === 'ArrowLeft' ? edges.filter(x => x.to.node === from.id).map(x => x.from.node) : []
      best = [...new Set(next)].sort((a, b) => view!.content.nodes[a]!.at.y - view!.content.nodes[b]!.at.y)[0]
      if (!best) { $('graph-said').textContent = e.key === 'ArrowRight' ? '이어지는 노드가 없습니다' : '들어오는 연결이 없습니다'; return }
    } else if (!from) best = [...nodes].sort((a, b) => a.at.x - b.at.x || a.at.y - b.at.y)[0]!.id
    else for (const n of nodes) {
      if (n.id === from.id) continue
      const dx = n.at.x - from.at.x, dy = n.at.y - from.at.y
      const along = dx * dir[0]! + dy * dir[1]!, across = Math.abs(dx * dir[1]! - dy * dir[0]!)
      if (along <= 0) continue
      const d = along + 2 * across   // prefer what is straight ahead
      if (d < bestD) { bestD = d; best = n.id }
    }
    if (best) {
      select(best)
      const n = view.content.nodes[best]!
      $('graph-said').textContent = `${n.label || best}, ${view.surfaces[best]?.module.id.split('.').at(-1) ?? ''}`
      document.querySelector(`#graph g.gnode[data-node="${CSS.escape(best)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  } else if (e.key === 'Enter' && selected) {
    e.preventDefault()
    ;(document.querySelector('#inspector input, #inspector select, #inspector button') as HTMLElement | null)?.focus()
  }
})
// the boundary between result and structure (V2-IMPL-112): the person decides how much of the screen each gets
{
  const table = document.querySelector('.table') as HTMLElement, split = $('split')
  const MIN = 120, KEY = 'renat.structure-h'
  const setH = (h: number | null) => {
    if (h === null) { table.style.removeProperty('--structure-h'); try { localStorage.removeItem(KEY) } catch { /* fine */ }; return }
    const max = table.clientHeight - 160
    const v = Math.round(Math.max(MIN, Math.min(max, h)))
    table.style.setProperty('--structure-h', `${v}px`)
    split.setAttribute('aria-valuenow', String(v))
    try { localStorage.setItem(KEY, String(v)) } catch { /* this visit only */ }
  }
  try { const v = Number(localStorage.getItem(KEY)); if (v > 0) setH(v) } catch { /* fine */ }
  const now = () => (document.querySelector('.structure') as HTMLElement).getBoundingClientRect().height
  split.addEventListener('pointerdown', e => {
    e.preventDefault()
    const y0 = e.clientY, h0 = now()
    const move = (ev: PointerEvent) => setH(h0 - (ev.clientY - y0))
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); drawStage() }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up)
  })
  split.addEventListener('dblclick', () => { setH(null); drawStage() })
  split.addEventListener('keydown', e => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); setH(now() + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 96 : 24)); drawStage() }
    else if (e.key === 'Home' || e.key === 'Escape') { e.preventDefault(); setH(null); drawStage() }
  })
}
// the way back to the start page, when this work was opened from it
void fetch('/api/home').then(r => r.json()).then((h: { url: string | null }) => {
  if (!h.url) return
  const a = $('home') as HTMLAnchorElement; a.href = h.url; updateLibraryLink(); a.hidden = false
}).catch(() => { /* opened on its own: no start page */ })
const language = $<HTMLSelectElement>('lang')
language.value = LANG
function updateLibraryLink() {
  const home = $<HTMLAnchorElement>('home')
  if (!home.hasAttribute('href')) return
  const url = new URL(home.href)
  url.searchParams.set('lang', LANG)
  home.href = url.href
}
function chooseLanguage(lang: 'ko' | 'en') {
  LANG = lang
  setLang(lang)
  language.value = lang
  updateLibraryLink()
  if (view) drawMarks(view.content.clock.duration_s)
}
language.onchange = () => chooseLanguage(language.value === 'en' ? 'en' : 'ko')
function openDeskPalette() {
  const wasScreening = document.body.classList.contains('screening')
  openPalette(() => paletteItems().map(item => ({
    ...item, run: () => {
      if (wasScreening && !item.id.startsWith("lang:") && !['play', 'sound', 'cue', 'jump', 'next-step', 'prev-step', 'screen'].includes(item.id)) screening(false)
      if (item.id.startsWith('act-')) ($('source-panel') as HTMLDetailsElement).open = true
      item.run()
    },
  })))
}
$('find').onclick = () => openDeskPalette()
if (/Mac|iPhone|iPad/.test(navigator.platform)) $('find').querySelector('kbd')!.textContent = '⌘K'
window.addEventListener('keydown', e => {
  if (e.isComposing || e.defaultPrevented || document.getElementById('cmdk')) return
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openDeskPalette(); return }
  const typing = (e.target as HTMLElement).matches('input, select, textarea')
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); $(e.shiftKey ? 'redo' : 'undo').click() }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !typing) { e.preventDefault(); $('redo').click() }
  // + / − zoom the signal lanes around the playhead, 0 shows the whole piece (keyboard for Ctrl + wheel)
  if (!typing && !e.ctrlKey && !e.metaKey && (e.key === '+' || e.key === '=' || e.key === '-' || e.key === '0')) {
    if (e.key === '0') setWindow(0, 1)
    else { const f = e.key === '-' ? 1 / 0.7 : 0.7, span = (win.b - win.a) * f; setWindow(t01 - (t01 - win.a) * f, t01 - (t01 - win.a) * f + span) }
  }
  // \ : focus on the work (V2-IMPL-117): the side columns fold away, the result and the structure take the width; a
  // selection brings the inspector back while it lasts (Figma's Minimize UI, Shift+\, works the same way)
  if (e.key === '\\' && !typing && !e.ctrlKey && !e.metaKey) { e.preventDefault(); setFocusMode(!document.body.classList.contains('focus-mode')) }
  // Space: sound on / off (not while typing, and not on a focused button, which Space presses itself)
  if (e.key === ' ' && !typing && !(e.target as HTMLElement).closest('button, a, summary, [contenteditable], [role=button]') && !e.repeat) { e.preventDefault(); $('sound').click() }
  if ((e.key === 'Delete' || e.key === 'Backspace') && !typing && !document.body.classList.contains('screening')) {
    if (selectedEdge) commit('연결 삭제', [{ op: 'disconnect', id: selectedEdge }]).then(() => (selectedEdge = null))
    else if (selected) commit(`${view?.content.nodes[selected]?.label} 삭제`, [{ op: 'removeNode', id: selected }]).then(ok => ok && select(null))
  }
})
window.addEventListener('resize', () => drawStage())

const es = new EventSource('/api/events')
es.addEventListener('change', () => scheduleRefresh())
es.addEventListener('proposal', () => loadProposals())
es.addEventListener('pad', () => void intentLoad())
void intentLoad()
es.addEventListener('pending', () => scheduleRefresh())
es.addEventListener('presence', ev => { const p = JSON.parse((ev as MessageEvent).data); if (p.who === 'agent') { agentAt = p; showAgent() } })
es.addEventListener('interrupt', () => { agentAt = null; showAgent(); voice?.hush('interrupt') })
// the agent's words: shown, and spoken when it asks (V2-IMPL-80)
es.addEventListener('utterance', ev => {
  const u = JSON.parse((ev as MessageEvent).data)
  if (u.who !== 'agent') return
  caption(u.text, 'agent')
  if (u.speak && voice) void voice.say(u.text, u.lang ?? 'ko')
})

refresh()
loadProposals()
loadVersions()
loadTools()
loadFragments()
loadCaptures()

// how loud the work is (measured on the host; nothing changes): the integrated loudness, the true peak, and the
// output gain that would bring it to -16 LUFS without going over -1 dBTP
$('loudness').onclick = async () => {
  const r = await api('/api/loudness')
  if (!r || r.status >= 400 || r.integrated_lufs === undefined) { toast(r?.error ?? '음량을 재지 못했습니다', true); return }
  if (r.integrated_lufs === null) { toast('소리가 거의 없습니다(−70 LUFS 아래)'); return }
  const g = r.suggested_gain_db
  toast(`음량 ${r.integrated_lufs} LUFS · 표본 사이 최댓값 ${r.true_peak_dbtp} dBTP${r.samples_at_or_over_full_scale ? ` · 꽉 찬 표본 ${r.samples_at_or_over_full_scale}` : ''}${r.lr_correlation === 1 ? ' · 모노' : ''}. −16 LUFS로 맞추려면 출력 이득 ${g > 0 ? '+' : ''}${g} dB${g < r.target_lufs - r.integrated_lufs - 0.01 ? '(최댓값 때문에 덜)' : ''}`)
}

// ---------------------------------------------------------------- the work as text (Act)
// the same structure as the graph, in a few lines: read it (the selected node and its neighbours, or the
// whole work), change it, apply it (one undo step). Nodes left out of the text go; what the text does not
// show (protection, place, overrides, time ranges) stays.
const actText = $<HTMLTextAreaElement>('act-text')
const actLoadButton = $<HTMLButtonElement>('act-load'), actApplyButton = $<HTMLButtonElement>('act-apply')
const actResult = $('act-result')
let actDraft: { around: string[]; expected: Pick<WorkHead, 'revision' | 'hash'>; original: string } | null = null

function actBusy(busy: boolean) {
  $('source-panel').classList.toggle('draft', !!actDraft && actText.value !== actDraft.original)
  actText.readOnly = busy || !actDraft
  actLoadButton.disabled = busy
  actApplyButton.disabled = busy || !actDraft
}

actText.addEventListener('input', () => {
  $('source-panel').classList.toggle('draft', !!actDraft && actText.value !== actDraft.original)
})
async function actLoad(keepResult = false) {
  if (!keepResult && actDraft && actText.value !== actDraft.original && !confirm('편집한 글을 버리고 작품을 다시 읽을까요?')) return
  const around = selected ? [selected] : []
  const q = around.length ? `?around=${encodeURIComponent(around.join(','))}&depth=1` : ''
  actBusy(true)
  try {
    const r = await fetch('/api/act' + q)
    const rev = r.headers.get('X-Renat-Revision'), hash = r.headers.get('X-Renat-Hash')
    if (!r.ok || !rev || !/^\d+$/.test(rev) || !Number.isSafeInteger(Number(rev)) || !hash || !/^[a-f0-9]{64}$/.test(hash)) throw new Error()
    actText.value = await r.text()
    actDraft = { around, expected: { revision: Number(rev), hash }, original: actText.value }
    $('act-scope').textContent = (around.length ? around[0] + '와 이웃' : '작품 전체') + ' · r' + rev
    if (!keepResult) actResult.textContent = ''
  } catch {
    actResult.textContent = (keepResult ? '적용했습니다. ' : '') + '작품을 읽지 못했습니다. 기존 글을 유지합니다.'
  } finally { actBusy(false) }
}

async function actApply() {
  if (!actDraft || actApplyButton.disabled) return
  const { around, expected } = actDraft
  const edit = { text: actText.value, replace: true, ...(around.length ? { around, depth: 1 } : {}), expected }
  actBusy(true)
  try {
    let r = await api('/api/act', edit)
    if (r.code === 'confirm-change') {
      const risk = r.empty ? '범위 안의 노드를 모두 지웁니다.' : '보호하거나 따로 설정한 내용이 바뀔 수 있습니다.'
      if (!confirm(risk + '\n' + r.affected.join(', ') + '\n이 글을 적용할까요?')) {
        actResult.textContent = '적용하지 않았습니다. 편집한 글을 유지합니다.'
        return
      }
      r = await api('/api/act', { ...edit, confirmChange: true })
    }
    if (r.ok) {
      // the page knows its own edit's head at once (an undo pressed on seeing "바뀜" undoes this edit, not a stale head)
      if (r.head && view) view = { ...view, head: r.head }
      actResult.textContent = r.digest ? '바뀜: ' + r.digest : '바뀐 것 없음'
      await refresh()
      await actLoad(true)
    } else if (r.code === 'stale') {
      actResult.textContent = '그 사이 작품이 바뀌어 적용하지 않았습니다. 편집한 글은 남아 있습니다. 필요한 부분을 복사한 뒤 다시 읽어 주세요.'
      await refresh()
    } else actResult.textContent = r.errors ? r.errors.map((e: any) => `${e.line}행: ${e.message}`).join(' · ') : refusal(r, '바꾸지 못했습니다')
  } finally { actBusy(false) }
}
/** An empty work offers a first step that makes something real at once (V2-IMPL-116): each starter is Act text,
 *  applied as if typed in the Act panel, so it is one undo step, it stays editable as text and as nodes, and nothing
 *  in it is hidden. The person can also start by recording, or by writing. */
const STARTERS: { id: string; label: string; hint: string; act?: string; run?: () => void }[] = [
  { id: 'sound', label: '소리 하나', hint: '오실레이터를 스피커에 잇습니다',
    act: 'osc = oscillator(freq=220)\nspk = audio_out(gain=0.3)\nosc.out -> spk.left; osc.out -> spk.right\n' },
  { id: 'form', label: '형태 하나', hint: '수식으로 정한 형태를 빛 아래 놓습니다',
    act: 'formm = field_mesh(field="length(p) - 0.33 + 0.05 * sin(9.0 * p.x) * sin(9.0 * p.y)", size=0.5, res=48)\nform = mesh_view(render="studio", environment=room, tilt=25)\nformm -> form.mesh\n' },
  { id: 'both', label: '소리가 형태를 움직이게', hint: '느린 떨림 하나가 소리의 크기와 형태의 부풂을 함께 움직입니다',
    act: 'breath = oscillator(freq=0.2, amp=0.5, offset=0.5) @control\nvoice = faust(code="import(\\"stdfaust.lib\\");\\nv = hslider(\\"level\\",0.5,0,1,0.0001) : si.smooth(0.999);\\nprocess = (os.osc(110) + os.osc(165) * 0.4) * v * 0.3;")\nspk = audio_out(gain=0.5)\nformm = field_mesh(field="length(p) - 0.3", size=0.5, res=48)\nform = mesh_view(render="studio", environment=room, tilt=25)\nformm -> form.mesh\nbreath.out -> form.swell; breath.out -> voice.k1\nvoice.out1 -> spk.left; voice.out1 -> spk.right\n' },
  { id: 'record', label: '녹음으로', hint: '마이크로 소리를 받아 첫 노드로 둡니다', run: () => $('record').click() },
  { id: 'write', label: '글로 쓰기', hint: '오른쪽 글 보기에 직접 적습니다', run: () => { actText.focus() } },
]
function startersEl(): HTMLElement {
  const box = document.createElement('div'); box.className = 'empty starters'
  const h = document.createElement('p'); h.className = 'starters-h'; h.textContent = '빈 작품입니다. 무엇부터 시작할까요?'
  const row = document.createElement('div'); row.className = 'starters-row'
  for (const st of STARTERS) {
    const b = document.createElement('button'); b.type = 'button'; b.dataset['starter'] = st.id
    const t = document.createElement('span'); t.className = 'st-t'; t.textContent = st.label
    const d = document.createElement('span'); d.className = 'st-d'; d.textContent = st.hint
    b.append(t, d)
    b.onclick = async () => {
      if (st.run) { screening(false); return st.run() }
      await actLoad(true)
      actText.value = st.act!
      await actApply()
    }
    row.append(b)
  }
  const tail = document.createElement('p'); tail.className = 'starters-tail'; tail.textContent = '무엇으로 시작해도 글과 노드로 그대로 고칠 수 있고, 되돌리기 한 번으로 취소됩니다.'
  box.append(h, row, tail)
  return box
}
actLoadButton.onclick = () => void actLoad()
actApplyButton.onclick = () => void actApply()
void actLoad()

// a film asked for in the address (#film=<node>,<fps>,<width>x<height>[,blur=<instants per frame>]): for filming a work unattended on a
// machine with a GPU (scripts/windows/film.ps1); the launch link keeps the fragment through its redirect
{
  const m = /film=([\w-]+),(\d+),(\d+)x(\d+)(?:,blur=(\d+))?/.exec(decodeURIComponent(location.hash))
  if (m) {
    const [, node, fps, w, h, bl] = m
    const go = () => {
      const el = [...document.querySelectorAll<HTMLElement>('.lane.mesh')].find(l => (l as any).__data?.node === node)
      if (!el) { setTimeout(go, 500); return }
      // let the motion's kernel and the studio come up first
      setTimeout(() => void filmLane(el, Number(fps), Number(w), Number(h), Math.max(1, Math.min(32, Number(bl ?? 1)))).then(() => { const er = (el as any).__filmError; document.title = er ? `film failed: ${er}` : 'film done' }), 4000)
    }
    go()
  }
}

/**
 * Performance of the page as it plays a work (USABLE_RELEASE §5): frame intervals over `secs` (p50, p95, max,
 * frames over 33 ms), the browser's audio playback statistics before and after (underruns), JS heap. The page is
 * measured as a person uses it: sound on, playing, the views drawing.
 */
;(window as any).__renatPerf = async (secs = 10) => {
  const ctx = (window as any).__renatAudioCtx as AudioContext | undefined
  const st = () => { const s: any = (ctx as any)?.playbackStats ?? (ctx as any)?.playoutStats; if (!s) return null; const o: Record<string, number> = {}; for (const k in s) if (typeof s[k] === 'number') o[k] = s[k]; return o }
  const a0 = st(), t: number[] = []
  await new Promise<void>(res => { const t0 = performance.now(); const f = (now: number) => { t.push(now); if (now - t0 < secs * 1000) requestAnimationFrame(f); else res() }; requestAnimationFrame(f) })
  const d = t.slice(1).map((v, i) => v - t[i]!).sort((x, y) => x - y), q = (p: number) => +(d[Math.min(d.length - 1, Math.floor(p * d.length))] ?? 0).toFixed(2)
  const mem = (performance as any).memory
  return { frames: d.length, fps: +(d.length / secs).toFixed(1), p50_ms: q(0.5), p95_ms: q(0.95), max_ms: q(1), over_33ms: d.filter(x => x > 33.4).length,
    long_frames: t.slice(1).map((v, i) => ({ at: Math.round(t[i]!), ms: Math.round(v - t[i]!) })).filter(x => x.ms > 50).slice(0, 40),
    audio_state: ctx?.state ?? null, audio_before: a0, audio_after: st(), heap_mb: mem ? +(mem.usedJSHeapSize / 1e6).toFixed(1) : null }
}
// a measurement asked for in the address (#perf=<seconds>): sound on, play, measure as a person would see it, and
// leave the result with the host (scripts/windows/work-perf.ps1; the launch link keeps the fragment)
{
  const m = /perf=(\d+)/.exec(decodeURIComponent(location.hash))
  if (m) {
    const secs = Math.max(3, Math.min(120, Number(m[1])))
    // where the time goes (to find a stall's cause): the browser's long tasks, GPU pipeline compiles (which block
    // the page when made synchronously) and the page's own steps, all on one clock (ms since the page started)
    const timeline: { at: number; what: string; ms?: number }[] = []
    const markT = (what: string, ms?: number) => timeline.length < 400 && timeline.push({ at: Math.round(performance.now()), what, ...(ms !== undefined ? { ms: Math.round(ms) } : {}) })
    ;(window as any).__renatMark = markT
    try { new PerformanceObserver(l => { for (const e of l.getEntries()) markT('long task', e.duration) }).observe({ type: 'longtask', buffered: true }) } catch { /* not offered */ }
    const G = (globalThis as any).GPUDevice?.prototype
    if (G) for (const k of ['createRenderPipeline', 'createComputePipeline', 'createShaderModule']) {
      const f = G[k]
      G[k] = function (this: unknown, ...a: unknown[]) { const t = performance.now(); const r = f.apply(this, a); const d = performance.now() - t; if (d > 8) markT(`gpu ${k}`, d); return r }
    }
    const go = async () => {
      if (!view) { setTimeout(() => void go(), 500); return }
      markT('sound on')
      ;($('sound') as HTMLButtonElement).click()
      await new Promise(r => setTimeout(r, 2500))
      markT('play')
      ;($('play') as HTMLButtonElement).click()
      await new Promise(r => setTimeout(r, 2000))
      markT('measure')
      const r = await (window as any).__renatPerf(secs)
      await api('/api/perf', { ...r, timeline, nodes: Object.keys(view.content.nodes).length, lanes: document.querySelectorAll('.lane').length, at: new Date().toISOString() })
      document.title = 'perf done'
    }
    void go()
  }
}
