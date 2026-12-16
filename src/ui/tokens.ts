/**
 * The design tokens (tokens.json, DTCG 2025.10) as CSS custom properties, and as the style variables an MCP Apps
 * view receives (hostContext.styles.variables), so a view written for Table — by a person, the development session
 * or RENAT AI — draws with Table's colours, type and shapes. One source; nothing here is hand-copied.
 */
import tokens from './tokens.json' with { type: 'json' }

type Tok = { $value: unknown; $type?: string }
const groups = tokens as unknown as Record<string, Record<string, Tok | string> & { $type?: string }>

function css(v: unknown, type: string): string {
  if (type === 'dimension' || type === 'duration') { const d = v as { value: number; unit: string }; return `${d.value}${d.unit}` }
  if (type === 'fontFamily') return (v as string[]).map(f => (/\s/.test(f) && !f.startsWith('-') ? `"${f}"` : f)).join(', ')
  if (type === 'cubicBezier') return `cubic-bezier(${(v as number[]).join(', ')})`
  return String(v)
}

/** every token as [CSS custom property name, value]: color.text → --color-text */
export function tokenEntries(): [string, string][] {
  const out: [string, string][] = []
  for (const [g, items] of Object.entries(groups)) {
    if (g.startsWith('$')) continue
    const type = String(items.$type ?? '')
    for (const [k, t] of Object.entries(items)) if (!k.startsWith('$')) out.push([`--${g}-${k}`, css((t as Tok).$value, String((t as Tok).$type ?? type))])
  }
  return out
}

export const tokenCss = (): string => `:root {\n${tokenEntries().map(([k, v]) => `  ${k}: ${v};`).join('\n')}\n}\n`

/** Table's tokens under the MCP Apps style-variable names (McpUiStyleVariableKey), for module views */
export function mcpStyleVariables(): Record<string, string> {
  const t = Object.fromEntries(tokenEntries())
  return {
    '--color-background-primary': 'transparent', '--color-background-secondary': t['--color-surface']!, '--color-background-tertiary': t['--color-raised']!,
    '--color-background-inverse': t['--color-text']!, '--color-background-ghost': 'transparent', '--color-background-danger': t['--color-danger']!,
    '--color-background-success': t['--color-success']!, '--color-background-info': t['--color-signal']!, '--color-background-warning': t['--color-human']!,
    '--color-background-disabled': t['--color-raised']!,
    '--color-text-primary': t['--color-text']!, '--color-text-secondary': t['--color-text-secondary']!, '--color-text-tertiary': t['--color-text-tertiary']!,
    '--color-text-inverse': t['--color-ground']!, '--color-text-info': t['--color-signal']!, '--color-text-danger': t['--color-danger']!,
    '--color-text-success': t['--color-success']!, '--color-text-warning': t['--color-human']!, '--color-text-disabled': t['--color-text-tertiary']!,
    '--color-border-primary': t['--color-line-strong']!, '--color-border-secondary': t['--color-line']!, '--color-border-tertiary': t['--color-line']!,
    '--color-border-info': t['--color-signal']!, '--color-border-danger': t['--color-danger']!,
    '--color-ring-primary': t['--color-signal']!,
    '--font-sans': t['--font-sans']!, '--font-mono': t['--font-mono']!,
    '--font-text-sm-size': t['--size-text-sm']!, '--font-text-md-size': t['--size-text-md']!, '--font-text-lg-size': t['--size-text-lg']!,
    '--border-radius-sm': t['--size-radius-sm']!, '--border-radius-md': t['--size-radius-md']!, '--border-radius-lg': t['--size-radius-lg']!,
    '--border-width-regular': '1px',
  }
}
/** what a frame's :root gets: the standard names and Table's own (for a view that wants the meaning: who made a
 * change, live signal). Only the standard names go into hostContext (the SDK checks them against its list). */
export function frameVariables(): Record<string, string> {
  const t = Object.fromEntries(tokenEntries())
  return { ...mcpStyleVariables(), ...Object.fromEntries(Object.entries(t).filter(([k]) => k.startsWith('--color-') || k.startsWith('--size-') || k.startsWith('--font-') || k.startsWith('--weight-'))) }
}

/** the frame's first style: the view sits on the panel, in Table's type, its controls in Table's shapes */
export function viewBaseCss(): string {
  return `:root{color-scheme:dark}html,body{background:transparent;margin:0;color:var(--color-text);font:var(--size-text-md)/1.45 var(--font-sans);font-variant-numeric:tabular-nums}` +
    `button,input,select{font:inherit;color:inherit}button{background:var(--color-raised);border:1px solid var(--color-line);border-radius:var(--size-radius-sm);padding:4px 10px;min-height:28px}` +
    `button:hover{border-color:var(--color-line-strong)}:focus-visible{outline:2px solid var(--color-signal);outline-offset:2px}canvas{display:block;max-width:100%}`
}
