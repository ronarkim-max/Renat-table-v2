import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tr } from '../src/ui/i18n.ts'

test('transport distinguishes playback, recording and retrospective capture', () => {
  assert.deepEqual(['재생', '정지', '녹음', '붙잡기'].map(k => tr(k, 'en')), ['Play', 'Pause', 'Record', 'Capture'])
  assert.equal(tr('촬영용 · 작업본', 'en'), '촬영용 · 작업본')
  assert.equal(tr('저장', 'ko'), '저장')
})

test('English labels keep quantities, port identifiers and units', () => {
  assert.equal(tr('구성 · 노드 1개', 'en'), 'Graph · 1 node')
  assert.equal(tr('구성 · 노드 4개', 'en'), 'Graph · 4 nodes')
  assert.equal(tr('충돌 4 / 21', 'en'), 'Impacts 4 of 21')
  assert.equal(tr('s3 · 실시간 반영 · 모듈레이션 가능', 'en'), 's3 · Live · Supports modulation')
  assert.equal(tr('1개 노드 · 42 ms', 'en'), '1 node · 42 ms')
})
