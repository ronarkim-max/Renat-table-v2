// The command palette's matching: Korean by its words or its first consonants, English, the other language's words.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { alsoFor, initials, score } from '../src/ui/palette.ts'

test('Korean first consonants, words, and English all find the same action; unrelated text does not', () => {
  assert.equal(initials('녹음 멈춤'), 'ㄴㅇ ㅁㅊ')
  assert.ok(score('ㄴㅇ', '녹음') > 0)
  assert.ok(score('녹', '녹음') > score('음', '녹음'), 'a start beats a middle')
  assert.ok(score('wav', 'WAV') > 0)
  assert.equal(score('xyz', '녹음'), 0)
  // the other language's words: 필터 finds the filter module; record finds 녹음
  assert.ok(score('필터', 'Filter (biquad) (native)', alsoFor('Filter (biquad) (native) add:filter')) > 0)
  assert.ok(score('record', '녹음', alsoFor('record')) > 0)
})
