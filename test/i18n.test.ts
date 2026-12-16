import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EN_TABLE } from '../src/ui/i18n.ts'

// every Korean word and hint of the page shell has its English (a new button without one shows up here)
test('the page shell has English for every Korean string', () => {
  const html = readFileSync(new URL('../src/ui/index.html', import.meta.url), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '')
  const found = new Set<string>()
  for (const m of html.matchAll(/(?:title|placeholder|aria-label)="([^"]*[가-힣][^"]*)"/g)) found.add(m[1]!.trim())
  for (const m of html.matchAll(/>([^<>]*[가-힣][^<>]*)</g)) found.add(m[1]!.trim())
  const unq = (x: string) => x.replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  const missing = [...found].map(unq).filter(k => k && !(k in EN_TABLE))
  assert.deepEqual(missing, [])
})

test('no English entry is left in Korean, and none is empty', () => {
  for (const [k, v] of Object.entries(EN_TABLE)) {
    assert.ok(v.trim(), k)
    assert.ok(!/[가-힣]/.test(v) || k === v, `${k} → ${v}`)
  }
})

test('sentences built with values follow their pattern', async () => {
  const { enOf } = await import('../src/ui/i18n.ts')
  assert.equal(enOf('7개 노드 · 604.5 ms'), '7 nodes · 604.5 ms')
  assert.equal(enOf('입력 freq_mod: signal [Hz] control (선택)'), 'in freq_mod: signal [Hz] control (optional)')
  assert.equal(enOf('out 보기'), 'View out')
  assert.equal(enOf('4236 정점 · 8424 면 · 끌어서 회전'), '4236 vertices · 8424 faces · drag to rotate')
  assert.equal(enOf('아무 문장'), undefined)
})
