import { test, beforeEach, afterEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { Overlay } from '../server/overlay.mjs'
import { LIVE_LIMIT } from '../shared/live-doc.mjs'

let ROOT

function fakeHub() {
  const events = []
  return { events, hub: { broadcast: (event, { viewsOnly } = {}) => events.push({ ...event, viewsOnly }) } }
}

async function setup(files = {}) {
  const base = await mkdtemp(join(tmpdir(), 'lvd-overlay-'))
  ROOT = join(base, 'project')
  const dir = join(base, 'data')
  await mkdir(ROOT, { recursive: true })
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(ROOT, name)), { recursive: true })
    await writeFile(join(ROOT, name), text)
  }
  const { hub, events } = fakeHub()
  const overlay = new Overlay({ root: ROOT, dir, hub, lang: () => 'es' })
  await overlay.load()
  return { overlay, events, dir }
}

const delta = (id, path, kind, from, append) => ({ id, path, kind, from, append, at: Date.now() })

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }))
afterEach(() => mock.timers.reset())

test('a write streams frames to views, at most 10 per second', async () => {
  const { overlay, events } = await setup()
  for (let i = 0; i < 30; i++) { overlay.update([delta('w1', 'index.html', 'write', i, 'x')]); mock.timers.tick(33) }
  mock.timers.tick(200)
  const frames = events.filter(e => e.type === 'live')
  assert.ok(frames.length <= 11, String(frames.length))
  assert.equal(frames.at(-1).html, 'x'.repeat(30))
  assert.ok(events.every(e => e.viewsOnly === true))
})

test('an edit paints the file on disk with the new text in place', async () => {
  const { overlay, events } = await setup({ 'index.html': '<body><h1>A</h1><p>B</p></body>' })
  overlay.update([{ ...delta('e1', 'index.html', 'edit', 0, '<h1>B'), old: '<h1>A</h1>' }])
  mock.timers.tick(150)
  assert.ok(events.find(e => e.type === 'live').html.includes('<h1>B</h1><p>B</p>'))
})

test('a delta out of order asks for a resync; from 0 replaces', async () => {
  const { overlay } = await setup()
  assert.deepEqual(overlay.update([delta('w1', 'a.html', 'write', 5, 'x')]).resync, ['w1'])
  overlay.update([delta('w1', 'a.html', 'write', 0, 'abc')])
  assert.deepEqual(overlay.update([delta('w1', 'a.html', 'write', 0, 'abcdef')]).resync, [])
})

test('two calls on one path: the newer owns the overlay; the older ending does not clear it', async () => {
  const { overlay, events } = await setup()
  overlay.update([delta('old', 'index.html', 'write', 0, '<p>old')])
  overlay.update([delta('new', 'index.html', 'write', 0, '<p>new')])
  await overlay.end('old', 'ok')
  mock.timers.tick(150)
  assert.equal(events.filter(e => e.type === 'live-end').length, 0)
  assert.ok(events.filter(e => e.type === 'live').at(-1).html.includes('new'))
})

test('a cut write keeps the half-written text; a later save clears it', async () => {
  const { overlay, dir } = await setup()
  overlay.update([delta('w1', 'index.html', 'write', 0, '<h1>Medio')])
  await overlay.end('w1', 'cut')
  assert.deepEqual(overlay.partials().map(p => [p.path, p.size]), [['index.html', 9]])
  const again = new Overlay({ root: ROOT, dir, hub: fakeHub().hub, lang: () => 'es' })
  await again.load()
  assert.equal(await again.readPartial('index.html'), '<h1>Medio')
  await again.clearPartial('index.html')
  assert.deepEqual(again.partials(), [])
})

test('what a lost Claude was writing is kept half-written, and is no longer under way', async () => {
  const { overlay } = await setup()
  overlay.update([delta('w1', 'index.html', 'write', 0, '<h1>Uno'), delta('w2', 'otra.html', 'write', 0, '<h1>Dos')])
  await overlay.cutAll()
  assert.deepEqual(overlay.active(), [])
  assert.deepEqual(overlay.partials().map(p => p.path), ['index.html', 'otra.html'])
  assert.deepEqual(overlay.update([delta('w1', 'index.html', 'write', 7, ' y')]).resync, ['w1'], 'if it was there after all, it says it whole again')
})

test('a failed or denied write leaves nothing behind', async () => {
  const { overlay, events } = await setup()
  overlay.update([delta('w1', 'index.html', 'write', 0, '<h1>x')])
  await overlay.end('w1', 'failed')
  assert.deepEqual(overlay.partials(), [])
  assert.deepEqual(events.at(-1), { type: 'live-end', path: 'index.html', ok: false, viewsOnly: true })
})

test('paths outside the project and unknown kinds are ignored', async () => {
  const { overlay } = await setup()
  overlay.update(['../x.html', '/etc/passwd', 'img.png', 'a/../../b.css'].map((p, i) => delta(`w${i}`, p, 'write', 0, 'x')))
  assert.deepEqual(overlay.active(), [])
})

test('content over the live limit is not painted live', async () => {
  const { overlay, events } = await setup()
  overlay.update([delta('w1', 'big.html', 'write', 0, 'x'.repeat(LIVE_LIMIT + 1))])
  mock.timers.tick(150)
  assert.equal(events.filter(e => e.type === 'live').length, 0)
})
