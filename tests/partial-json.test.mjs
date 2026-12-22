import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createArgsReader } from '../shared/partial-json.mjs'
import writeHtml from './fixtures/stream/write-html.mjs'
import editHtml from './fixtures/stream/edit-html.mjs'

test('reads the S4 Write fixture exactly, chunk by chunk', () => {
  const f = writeHtml
  const r = createArgsReader()
  let before = ''
  for (const [, json] of f.chunks) {
    r.push(json)
    const now = r.fields.content ?? ''
    assert.ok(now.startsWith(before), 'content never goes back')
    before = now
  }
  assert.deepEqual(r.fields, f.input)
  assert.ok(r.done.has('file_path') && r.done.has('content'))
})

test('reads the S4 Edit fixture: file_path, then old_string, then new_string', () => {
  const r = createArgsReader()
  for (const [, json] of editHtml.chunks) r.push(json)
  assert.deepEqual(r.fields, editHtml.input)
  assert.deepEqual([...r.done], ['file_path', 'old_string', 'new_string'])
})

test('escapes cut at every position', () => {
  const input = { file_path: 'a.html', content: 'é "q" \\ \n 😀   </x>' }
  const raw = JSON.stringify(input)
  // the same JSON with every non-ASCII character escaped: é → é, 😀 → 😀
  const escaped = raw.replace(/[\u0080-￿]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
  assert.ok(escaped.includes('\\ud83d\\ude00'))
  for (const s of [raw, escaped]) for (let i = 0; i <= s.length; i++) {
    const r = createArgsReader()
    r.push(s.slice(0, i))
    const early = r.fields.content ?? ''
    assert.ok(input.content.startsWith(early), `prefix at ${i}`)
    r.push(s.slice(i))
    assert.deepEqual(r.fields, input, `cut at ${i}`)
  }
})

test('file_path is done before content starts', () => {
  const r = createArgsReader()
  r.push('{"file_path":"index.html","content":"<h1')
  assert.ok(r.done.has('file_path') && !r.done.has('content'))
  assert.equal(r.fields.content, '<h1')
})

test('replace_all and unknown fields', () => {
  const r = createArgsReader()
  r.push('{"file_path":"a","old_string":"x","new_string":"y","replace_all":true,"extra":{"a":[1,"}"]}}')
  assert.deepEqual(r.fields, { file_path: 'a', old_string: 'x', new_string: 'y', replace_all: true })
})

test('garbage never throws', () => {
  const r = createArgsReader()
  for (const bad of ['}{"x', '"\\', '[', 'nul', '{"a":tru']) assert.doesNotThrow(() => r.push(bad))
})
