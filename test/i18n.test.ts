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
  assert.equal(enOf('연결은 출력(오른쪽 점)에서 입력(왼쪽 점)으로 끕니다. (connections run from an output to an input)'), 'Wires run from an output (right dot) to an input (left dot). (connections run from an output to an input)')
  assert.equal(enOf('"필터"을(를) 되돌렸습니다. 되돌리기로 취소할 수 있습니다.'), 'Reverted "필터". Undo takes it back.')
  assert.equal(enOf('1.20–3.40 s를 반복합니다'), 'Looping 1.20–3.40 s')
  assert.equal(enOf('음량 -14.2 LUFS · 표본 사이 최댓값 -1.0 dBTP'), 'Loudness -14.2 LUFS · true peak -1.0 dBTP')
  assert.equal(enOf('아무 문장'), undefined)
})

test('every refusal the page can show has its English', () => {
  const src = readFileSync(new URL('../src/ui/main.ts', import.meta.url), 'utf8')
  const blk = src.slice(src.indexOf('const REFUSAL'), src.indexOf('\n}\n', src.indexOf('const REFUSAL')))
  const missing = [...blk.matchAll(/:\s*'([^']+)'/g)].map(m => m[1]!).filter(k => !(k in EN_TABLE))
  assert.deepEqual(missing, [])
})
