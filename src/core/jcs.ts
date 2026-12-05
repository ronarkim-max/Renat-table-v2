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
