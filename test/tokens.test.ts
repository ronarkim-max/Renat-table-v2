// The design tokens (src/ui/tokens.json): every text colour is readable on every panel it is used on (WCAG 2.2
// contrast at least 4.5:1, AA for text), and module views receive them under the MCP Apps style-variable names.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mcpStyleVariables, tokenCss, tokenEntries } from '../src/ui/tokens.ts'

// OKLCH → linear sRGB (Björn Ottosson's matrices), clamped; then WCAG relative luminance
function luminance(oklch: string): number {
  const m = /oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)\)/.exec(oklch)
  if (!m) throw new Error(`not oklch: ${oklch}`)
  const [L, C, h] = [Number(m[1]), Number(m[2]), Number(m[3]) * Math.PI / 180]
  const a = C * Math.cos(h), b = C * Math.sin(h)
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b, m_ = L - 0.1055613458 * a - 0.0638541728 * b, s_ = L - 0.0894841775 * a - 1.291485548 * b
  const [l, mm, s] = [l_ ** 3, m_ ** 3, s_ ** 3]
  const rgb = [4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * s]
    .map(v => Math.min(1, Math.max(0, v)))
  return 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!
}
const contrast = (x: string, y: string) => { const [a, b] = [luminance(x), luminance(y)].sort((p, q) => q - p); return (a! + 0.05) / (b! + 0.05) }

test('text colours are readable on the ground, panels, controls and popovers (≥ 4.5:1)', () => {
  const t = Object.fromEntries(tokenEntries())
  const report: string[] = []
  for (const fg of ['text', 'text-secondary', 'text-tertiary', 'signal', 'human', 'ai', 'danger', 'success'])
    for (const bg of ['ground', 'surface', 'raised', 'overlay']) {
      const c = contrast(t[`--color-${fg}`]!, t[`--color-${bg}`]!)
      report.push(`${fg}/${bg} ${c.toFixed(2)}`)
      assert.ok(c >= 4.5, `${fg} on ${bg}: ${c.toFixed(2)}:1`)
    }
  // and text on a filled accent (the primary button)
  for (const acc of ['ai', 'human', 'signal']) assert.ok(contrast(t['--color-on-accent']!, t[`--color-${acc}`]!) >= 4.5, `on-accent on ${acc}`)
})

test('the tokens become CSS custom properties and MCP Apps style variables', () => {
  assert.match(tokenCss(), /--color-ground: oklch\(/)
  assert.match(tokenCss(), /--font-sans: "Pretendard Variable"/)
  const v = mcpStyleVariables()
  assert.ok(!('--color-ground' in v), 'only the standard MCP Apps names go to hostContext')
  assert.equal(v['--color-background-primary'], 'transparent')
  assert.equal(v['--color-text-primary'], Object.fromEntries(tokenEntries())['--color-text'])
  assert.ok(v['--font-sans']!.startsWith('"Pretendard Variable"'))
})
