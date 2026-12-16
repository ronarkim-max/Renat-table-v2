/**
 * RFC 8785 JSON Canonicalization Scheme — the LCE-01 (01-draft.2) hash encoding.
 * Same bytes as contracts/lce-01/tools/lce_conformance.py `canonical()` (cross-checked in tests).
 * Pure: usable by the host and the browser UI.
 */
export function canonical(value: unknown): string {
  if (value === null) return 'null'
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false'
    case 'number':
      if (!Number.isFinite(value)) throw new Error('non-finite number cannot be canonicalized')
      return JSON.stringify(value) // ECMAScript Number::toString == JCS number form
    case 'string':
      // RFC 8785: strings must be valid Unicode; lone surrogates are rejected (as Python's tool does)
      if (!value.isWellFormed()) throw new Error('string with a lone surrogate cannot be canonicalized')
      return JSON.stringify(value)
    case 'object': {
      if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
      if (ArrayBuffer.isView(value)) return canonical(Array.from(value as unknown as ArrayLike<number>))
      const obj = value as Record<string, unknown>
      // JS string comparison is by UTF-16 code units, exactly what JCS requires.
      const keys = Object.keys(obj).filter(k => obj[k] !== undefined).sort()
      for (const k of keys) if (!k.isWellFormed()) throw new Error('key with a lone surrogate cannot be canonicalized')
      return '{' + keys.map(k => JSON.stringify(k) + ':' + canonical(obj[k])).join(',') + '}'
    }
    default:
      throw new Error(`cannot canonicalize ${typeof value}`)
  }
}

/**
 * Strict JSON parse for contract data (I-JSON, RFC 7493, as RFC 8785 requires): duplicate object
 * names, lone surrogates (raw or escaped) and non-finite numbers are errors. JSON.parse would keep the
 * last duplicate silently, so two runtimes could hash different documents from the same bytes.
 */
export function parseStrict(text: string): unknown {
  let i = 0
  const fail = (m: string): never => { throw new SyntaxError(`strict JSON: ${m} at ${i}`) }
  const ws = () => { while (i < text.length && ' \t\n\r'.includes(text[i]!)) i++ }
  const str = (): string => {
    if (text[i] !== '"') fail('string expected')
    let j = ++i
    let out = ''
    for (;;) {
      if (i >= text.length) fail('unterminated string')
      const c = text.charCodeAt(i)
      if (c === 0x22) { out += text.slice(j, i); i++; break }
      if (c < 0x20) fail('control character in string')
      if (c === 0x5c) {
        out += text.slice(j, i)
        const e = text[i + 1]
        const map: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }
        if (e === 'u') {
          const h = text.slice(i + 2, i + 6)
          if (!/^[0-9a-fA-F]{4}$/.test(h)) fail('bad \\u escape')
          out += String.fromCharCode(parseInt(h, 16))
          i += 6
        } else if (e !== undefined && map[e] !== undefined) { out += map[e]; i += 2 } else fail('bad escape')
        j = i
        continue
      }
      i++
    }
    if (!out.isWellFormed()) fail('lone surrogate')
    return out
  }
  const val = (): unknown => {
    ws()
    const c = text[i]
    if (c === '{') {
      i++
      const o: Record<string, unknown> = Object.create(null)
      ws()
      if (text[i] === '}') { i++; return { ...o } }
      for (;;) {
        ws()
        const k = str()
        if (Object.prototype.hasOwnProperty.call(o, k)) fail(`duplicate key ${JSON.stringify(k)}`)
        ws()
        if (text[i++] !== ':') fail('":" expected')
        o[k] = val()
        ws()
        if (text[i] === ',') { i++; continue }
        if (text[i] === '}') { i++; break }
        fail('"," or "}" expected')
      }
      return { ...o }
    }
    if (c === '[') {
      i++
      const a: unknown[] = []
      ws()
      if (text[i] === ']') { i++; return a }
      for (;;) {
        a.push(val())
        ws()
        if (text[i] === ',') { i++; continue }
        if (text[i] === ']') { i++; break }
        fail('"," or "]" expected')
      }
      return a
    }
    if (c === '"') return str()
    for (const [lit, v] of [['true', true], ['false', false], ['null', null]] as const) {
      if (text.startsWith(lit, i)) { i += lit.length; return v }
    }
    const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i, i + 400))
    if (!m) fail('value expected')
    i += m![0].length
    const n = Number(m![0])
    if (!Number.isFinite(n)) fail('number out of range')
    return n
  }
  const v = val()
  ws()
  if (i !== text.length) fail('trailing data')
  return v
}
