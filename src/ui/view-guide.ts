/**
 * What Table tells whoever writes a module's view (a person, a development session or RENAT AI): the contract, the
 * design grammar and the observations it will be judged by, served as data at GET /api/views/guide (V2-IMPL-118).
 *
 * This is knowledge, not intelligence: Table states its own rules and tokens, from the same sources the page uses
 * (tokens.ts, the frame host in main.ts), so a view's author does not have to guess them. Judging, inventing and
 * learning stay with the author; RENAT AI's training stays with its team.
 */
import { frameVariables, mcpStyleVariables, viewBaseCss } from './tokens.ts'

export const VIEW_CONTRACT = {
  transport: 'MCP Apps (io.modelcontextprotocol/ui, 2026-01-26): JSON-RPC 2.0 over postMessage with the host page',
  sdk: 'With "sdk": "mcp-apps" in the panel, Table inlines the official SDK as window.McpApps (case matters). new McpApps.App({name, version}); set app.ontoolresult (and app.ontoolinput) first; then await app.connect(). Call nothing before connect() resolves.',
  values_in: 'ontoolresult(result): result.structuredContent.params is a record per bound value: { value: number, min, max, label, protected }. Read .value; it is not a number itself. result.structuredContent.outputs (when the panel reads outputs) holds min/max buckets per output.',
  values_out: 'await app.callServerTool({ name: "set_params", arguments: { values: { <id>: number, ... } } }). Numbers only, for the bound ids. Table clamps to the declared range, skips protected values, and gathers calls into one edit at most every 150 ms.',
  hand_rule: 'A call is accepted only while the person\'s hand is in the view (the frame has the focus, given by their click or touch). Calls at load, on a timer, or after the hand left are refused. So call from the gesture itself (pointermove while pressed, or pointerup), not from a loop.',
  sandbox: 'No network, no links, no navigation (a second load stops the view), no WebRTC, no storage the page can rely on. Images only as data: URLs. Keep it one document.',
  size: 'To change the frame\'s height, send ui/notifications/size-changed with { height } (Table allows 60–600 px).',
}

export const VIEW_RULES = [
  'Make the gesture the edit: pressing and dragging in the drawing changes the value it shows, at once (direct manipulation). A slider beside a picture is not the view; it is a fallback.',
  'Show the current values as numbers too, with units, in tabular figures (font-variant-numeric: tabular-nums), so the person can read what the gesture did.',
  'Draw from the values Table sends (ontoolresult) and again after each call; never keep a second truth of the values.',
  'One call per pointermove while pressed is fine (Table coalesces); also call on pointerup so the last value lands.',
  'Use pointer events with setPointerCapture on the element (this.setPointerCapture / el.setPointerCapture(e.pointerId)), and touch-action: none on the drawing.',
  'Keyboard: make the drawing focusable (tabindex="0") and let arrow keys move the value a step (Shift for ten), calling set_params the same way.',
  'Table\'s tokens are already defined in the frame: use them, never redefine them (a line like --color-text: var(--color-text) empties the variable). Text in var(--color-text), quiet text in var(--color-text-secondary), lines in var(--color-line), the value being edited in var(--color-human), signals in var(--color-signal). Your own colours are allowed where the meaning needs them.',
  'Keep text at 12–14 px (var(--size-text-sm) / var(--size-text-md)); labels in sentence case; no ALL CAPS.',
  'Respect prefers-reduced-motion: no animation that runs on its own when it is set.',
  'Wrap your code so one error does not stop the rest (try/catch around drawing); Table reports what your page throws.',
]

export const VIEW_OBSERVATIONS = 'After the view is used, GET /api/capabilities/report → views[] tells, per module view: shown, handshake, held (times a hand came in), calls, applied, refused (with reasons), errors (what the page threw), and a one-line verdict. scripts/verify-generated-views.py measures the same from the outside, including a drag and the keyboard.'

export const VIEW_SKELETON = `<!doctype html><meta charset="utf-8">
<style>body{margin:0}canvas{display:block;width:100%;height:140px;touch-action:none;outline:none}
.v{font-variant-numeric:tabular-nums;color:var(--color-text-secondary);font-size:var(--size-text-sm);padding:4px 0}</style>
<canvas id="c" tabindex="0" aria-label="drag to set the value"></canvas><div class="v" id="v"></div>
<script>
let p = {}, app
const c = document.getElementById('c'), g = c.getContext('2d')
const num = id => p[id] && typeof p[id].value === 'number' ? p[id].value : 0
function draw() { /* draw from num('<id>') */ document.getElementById('v').textContent = Object.keys(p).map(k => k + ' ' + num(k).toFixed(2)).join(' · ') }
async function set(values) { try { await app.callServerTool({ name: 'set_params', arguments: { values } }) } catch (e) {} }
c.addEventListener('pointerdown', e => { c.setPointerCapture(e.pointerId); c.focus() })
c.addEventListener('pointermove', e => { if (!c.hasPointerCapture(e.pointerId)) return; /* map e.offsetX/Y to values */ })
app = new McpApps.App({ name: 'view', version: '1' })
app.ontoolresult = r => { p = (r.structuredContent && r.structuredContent.params) || p; draw() }
app.connect().then(draw)
</script>`

export function viewGuide() {
  return { contract: VIEW_CONTRACT, rules: VIEW_RULES, observations: VIEW_OBSERVATIONS,
    tokens: { standard: mcpStyleVariables(), table: frameVariables() }, base_css: viewBaseCss(), skeleton: VIEW_SKELETON }
}
