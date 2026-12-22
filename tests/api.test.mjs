import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'
import { once } from 'node:events'
import { SessionTracker } from '../server/session.mjs'
import { createApi, checkHost } from '../server/api.mjs'
import { Hub } from '../server/hub.mjs'
import { Overlay } from '../server/overlay.mjs'
import { ControlBox } from '../server/control.mjs'
import { mkdir } from 'node:fs/promises'
import { CONSOLE_HEADER, TOKEN_HEADER } from '../shared/rules.mjs'
import { get, post, getJson, waitFor } from './helpers/http.mjs'
import { sse } from './helpers/sse.mjs'

let tmp
before(async () => { tmp = await mkdtemp(join(tmpdir(), 'lvd-api-')) })
after(async () => { await rm(tmp, { recursive: true, force: true }) })

test('session lifecycle: active → lost after 180 s without beats → ended with reason', async () => {
  let t = 0
  const s = new SessionTracker({ file: join(tmp, 's1.json'), now: () => t })
  assert.equal(s.snapshot().state, 'none')
  s.start('s1', 'es')
  assert.equal(s.snapshot().state, 'active')
  assert.equal(s.isConnected, true)
  assert.equal(s.lang, 'es')
  t = 181_000
  assert.equal(s.snapshot().state, 'lost')
  assert.equal(s.snapshot().endedAt, 0)
  assert.equal(s.isConnected, false)
  s.beat('s1')
  assert.equal(s.snapshot().state, 'active')
  s.fileSaved('index.html', true)
  s.fileSaved('x.css', false)
  s.turnCut('aborted')
  s.end('prompt_input_exit')
  const snap = s.snapshot()
  assert.deepEqual([snap.state, snap.endReason, snap.lastFile.path, snap.lastCut.reason, snap.endedAt], ['ended', 'prompt_input_exit', 'index.html', 'aborted', 181_000])
  await s.flush()
})

test('with two sessions, the end of one leaves the other active', async () => {
  let t = 0
  const s = new SessionTracker({ file: join(tmp, 's1b.json'), now: () => t })
  s.start('a', 'es')
  t = 1000
  s.start('b', 'es')
  s.end('other', 'b')
  assert.deepEqual([s.snapshot().state, s.snapshot().sessionId, s.isAlive('a'), s.isAlive('b')], ['active', 'a', true, false])
  s.end('other', 'a')
  assert.deepEqual([s.snapshot().state, s.isAlive('a')], ['ended', false])
  s.start('a', 'es') // the same session, resumed
  s.start('b', 'es')
  t = 182_000
  s.beat('b')
  assert.deepEqual([s.isAlive('a'), s.isAlive('b')], [false, true]) // a went away without a word
  s.end('other', 'b')
  assert.equal(s.snapshot().state, 'ended')
  await s.flush()
})

test('state survives a restart', async () => {
  const file = join(tmp, 's2.json')
  const a = new SessionTracker({ file })
  a.start('s2', 'en'); a.fileSaved('index.html', true); a.end('other')
  await a.flush()
  const b = new SessionTracker({ file })
  await b.load()
  assert.equal(b.snapshot().lastFile.path, 'index.html')
  assert.equal(b.snapshot().state, 'ended')
})

test('checkHost rejects DNS-rebinding hosts', () => {
  assert.equal(checkHost({ headers: { host: 'evil.example:47123' } }, 47123), false)
  assert.equal(checkHost({ headers: { host: 'localhost:47123' } }, 47123), true)
  assert.equal(checkHost({ headers: { host: '127.0.0.1:47123' } }, 47123), true)
  assert.equal(checkHost({ headers: { host: '[::1]:47123' } }, 47123), true)
  assert.equal(checkHost({ headers: { host: '127.0.0.1:47124' } }, 47123), false)
  assert.equal(checkHost({ headers: {} }, 47123), false)
})

test('API routes: token on mutations, status open, open-browser reuses a view, stop calls stop', async () => {
  const token = 'a'.repeat(32)
  const hub = new Hub()
  const tracker = new SessionTracker({ file: join(tmp, 's3.json') })
  let opened = 0, stopped = 0
  const api = createApi({ token, tracker, hub, version: 'test', root: '/p', getStatus: () => ({ ok: 'status', session: tracker.snapshot() }), actions: { openBrowser: async () => { opened++; return true }, stop: async () => { stopped++ } } })
  const server = http.createServer(async (req, res) => {
    if (req.url === '/__lvd/events') return hub.attach(req, res)
    if (!(await api(req, res))) { res.writeHead(418); res.end() }
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  const auth = { [TOKEN_HEADER]: token }
  try {
    assert.equal((await get(base + '/elsewhere')).status, 418)
    assert.equal((await get(base + '/__lvd/api/health')).status, 401)
    assert.equal((await getJson(base + '/__lvd/api/health', auth)).ok, true)
    assert.equal((await post(base + '/__lvd/api/stop', {})).status, 401)
    assert.equal((await post(base + '/__lvd/api/stop', {}, { [TOKEN_HEADER]: 'wrong' })).status, 401)
    const status = await get(base + '/__lvd/api/status')
    assert.equal(status.status, 200)
    assert.equal(JSON.parse(status.body).ok, 'status')
    assert.equal(status.headers['access-control-allow-origin'], undefined)
    assert.equal((await post(base + '/__lvd/api/session', '{bad', auth)).status, 400)

    const view = sse(base + '/__lvd/events'); await view.ready
    await waitFor(() => hub.size === 1)
    assert.equal((await post(base + '/__lvd/api/session', { event: 'start', sessionId: 's3', lang: 'es' }, auth)).status, 200)
    assert.equal((await view.nextOfType('status')).status.session.state, 'active')
    assert.equal((await post(base + '/__lvd/api/saved', { path: 'index.html', ok: true }, auth)).status, 200)
    assert.equal(tracker.snapshot().lastFile.path, 'index.html')
    assert.deepEqual(tracker.snapshot().saved.map(s => s.path), ['index.html'])
    assert.deepEqual(JSON.parse((await post(base + '/__lvd/api/open-browser', {}, auth)).body), { opened: false })
    assert.equal(opened, 0)
    view.close(); await waitFor(() => hub.size === 0)
    assert.deepEqual(JSON.parse((await post(base + '/__lvd/api/open-browser', {}, auth)).body), { opened: true })
    assert.equal(opened, 1)
    assert.deepEqual(JSON.parse((await post(base + '/__lvd/api/stop', {}, auth)).body), { stopping: true })
    await waitFor(() => stopped === 1)
  } finally {
    hub.closeAll(); server.closeAllConnections(); server.close(); await tracker.flush()
  }
})

async function liveApi(name) {
  const token = 'b'.repeat(32)
  const root = join(tmp, name, 'project')
  await mkdir(root, { recursive: true })
  const hub = new Hub()
  const tracker = new SessionTracker({ file: join(tmp, `${name}.json`) })
  const overlay = new Overlay({ root, dir: join(tmp, name, 'data'), hub, lang: () => 'es' })
  await overlay.load()
  const api = createApi({ token, tracker, hub, overlay, version: 'test', root, getStatus: () => ({}), actions: { openBrowser: async () => false, stop: async () => {} } })
  const server = http.createServer(async (req, res) => { if (!(await api(req, res))) { res.writeHead(418); res.end() } })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  const done = async () => { await overlay.close(); hub.closeAll(); server.closeAllConnections(); server.close(); await tracker.flush() }
  return { base, auth: { [TOKEN_HEADER]: token }, overlay, done }
}

test('POST live needs the token and accepts 3 MiB', async () => {
  const { base, auth, overlay, done } = await liveApi('live-post')
  try {
    const body = { deltas: [{ id: 'w1', path: 'index.html', kind: 'write', from: 0, append: 'x'.repeat(3 * 1024 * 1024), at: Date.now() }], ends: [] }
    // without the token: a small body (the server answers 401 before reading, so a 3 MiB upload would be cut mid-write)
    assert.equal((await post(base + '/__lvd/api/live', { deltas: [], ends: [] })).status, 401)
    const res = await post(base + '/__lvd/api/live', body, auth)
    assert.equal(res.status, 200)
    assert.deepEqual(JSON.parse(res.body), { resync: [] })
    assert.deepEqual(overlay.active(), [{ path: 'index.html', kind: 'write' }])
    const end = await post(base + '/__lvd/api/live', { deltas: [], ends: [{ id: 'w1', how: 'cut' }] }, auth)
    assert.equal(end.status, 200)
    assert.deepEqual(overlay.active(), [])
    assert.equal(overlay.partials()[0].path, 'index.html')
  } finally { await done() }
})

test('GET partial serves the text or 404', async () => {
  const { base, overlay, done } = await liveApi('live-partial')
  try {
    overlay.update([{ id: 'w1', path: 'index.html', kind: 'write', from: 0, append: '<h1>Medio', at: Date.now() }])
    await overlay.end('w1', 'cut')
    const res = await get(base + '/__lvd/api/partial?path=index.html')
    assert.equal(res.status, 200)
    assert.equal(res.body, '<h1>Medio')
    assert.match(res.headers['content-type'], /^text\/plain; charset=utf-8/)
    assert.equal(res.headers['x-content-type-options'], 'nosniff')
    assert.equal((await get(base + '/__lvd/api/partial?path=other.html')).status, 404)
    assert.equal((await get(base + '/__lvd/api/partial?path=..%2F..%2Fetc%2Fpasswd')).status, 404)
  } finally { await done() }
})

async function controlApi(name, { waitMs = 5000 } = {}) {
  const token = 'c'.repeat(32)
  const consoleKey = 'd'.repeat(32)
  const hub = new Hub()
  const tracker = new SessionTracker({ file: join(tmp, `${name}.json`) })
  const control = new ControlBox({ waitMs })
  let base = ''
  const api = createApi({ token, consoleKey, originOf: () => ({ console: base }), control, tracker, hub, version: 'test', root: '/p', getStatus: () => ({ control: control.snapshot() }), actions: { openBrowser: async () => false, stop: async () => {} } })
  // Both surfaces on one port: what each one answers is in surfaces.test.mjs.
  const server = http.createServer(async (req, res) => { if (!(await api(req, res, req.url.endsWith('/api/console') ? 'console' : 'view'))) { res.writeHead(418); res.end() } })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  base = `http://127.0.0.1:${server.address().port}`
  const own = { origin: base, [CONSOLE_HEADER]: consoleKey }
  const done = async () => { control.close(); hub.closeAll(); server.closeAllConnections(); server.close(); await tracker.flush() }
  return { base, auth: { [TOKEN_HEADER]: token }, own, control, hub, done }
}

test("console actions need the console key, the server's own origin and JSON", async () => {
  const { base, own, control, done } = await controlApi('console-guard')
  try {
    const taking = control.take() // a mod is listening
    const url = base + '/__lvd/api/console'
    const body = { kind: 'comment', text: 'hola' }
    assert.equal((await post(url, body, { origin: base })).status, 403)
    assert.equal((await post(url, body, { ...own, [CONSOLE_HEADER]: 'e'.repeat(32) })).status, 403)
    assert.equal((await post(url, body, { ...own, origin: 'http://evil.test' })).status, 403)
    assert.equal((await post(url, body, { [CONSOLE_HEADER]: own[CONSOLE_HEADER] })).status, 403)
    assert.equal((await post(url, body, { ...own, 'content-type': 'text/plain' })).status, 403)
    assert.equal((await post(url, { kind: 'sing' }, own)).status, 400)
    assert.equal((await post(url, { kind: 'comment', text: '   ' }, own)).status, 400)
    control.close()
    assert.deepEqual(await taking, [])
  } finally { await done() }
})

test('a console action with no session listening is refused and says so', async () => {
  const { base, own, done } = await controlApi('console-alone')
  try {
    const res = await post(base + '/__lvd/api/console', { kind: 'comment', text: 'hola' }, own)
    assert.equal(res.status, 409)
    assert.deepEqual(JSON.parse(res.body), { error: 'not-connected' })
  } finally { await done() }
})

test("the mod's inbox gets what the console sent", async () => {
  const { base, own, auth, done } = await controlApi('console-inbox')
  try {
    assert.equal((await post(base + '/__lvd/api/inbox', {})).status, 401)
    const inbox = post(base + '/__lvd/api/inbox', {}, auth)
    await waitFor(async () => (await post(base + '/__lvd/api/console', { kind: 'pause' }, own)).status === 202)
    const sent = await post(base + '/__lvd/api/console', { kind: 'comment', text: '  más aire arriba  ' }, own)
    assert.equal(sent.status, 202)
    const first = JSON.parse((await inbox).body).actions
    assert.equal(first[0].kind, 'pause')
    const rest = first.length > 1 ? first.slice(1) : JSON.parse((await post(base + '/__lvd/api/inbox', {}, auth)).body).actions
    assert.deepEqual(rest, [{ id: JSON.parse(sent.body).id, kind: 'comment', text: 'más aire arriba' }])
  } finally { await done() }
})

test('a comment on an element reaches the mod cut to size; without its selector it is refused', async () => {
  const { base, own, auth, done } = await controlApi('console-element')
  const element = { url: base + '/contacto.html?token=abc#x', viewport: 1440, selector: 'header > nav.menu', tag: 'nav', text: 'Inicio', width: 10, height: 5, x: 1, y: 2, file: 'no/existe.html' }
  const send = body => post(base + '/__lvd/api/console', body, own)
  try {
    const inbox = post(base + '/__lvd/api/inbox', {}, auth)
    await waitFor(async () => (await send({ kind: 'comment', text: 'más discreto', element })).status === 202)
    const [action] = JSON.parse((await inbox).body).actions
    const { file, ...rest } = element // a file that is not there is no hint
    assert.deepEqual([action.text, action.element], ['más discreto', { ...rest, url: base + '/contacto.html' }])
    assert.equal((await send({ kind: 'comment', text: 'x', element: { ...element, selector: '' } })).status, 400)
    // Continue may take a comment along, with its element.
    const next = post(base + '/__lvd/api/inbox', {}, auth)
    assert.equal((await send({ kind: 'continue', text: ' sigue ', element })).status, 202)
    const [go] = JSON.parse((await next).body).actions
    assert.deepEqual([go.kind, go.text, go.element.selector], ['continue', 'sigue', 'header > nav.menu'])
    const plain = post(base + '/__lvd/api/inbox', {}, auth)
    assert.equal((await send({ kind: 'pause', text: 'x', element })).status, 202)
    assert.deepEqual(Object.keys(JSON.parse((await plain).body).actions[0]), ['id', 'kind'])
  } finally { await done() }
})

test('after the session ends the console is refused, and nothing waits for the next session', async () => {
  const { base, own, auth, done } = await controlApi('console-ended')
  try {
    const inbox = post(base + '/__lvd/api/inbox', {}, auth)
    await waitFor(async () => (await post(base + '/__lvd/api/console', { kind: 'pause' }, own)).status === 202)
    await inbox // the pause went to the session, which then ends
    assert.equal((await post(base + '/__lvd/api/session', { event: 'end', reason: 'exit' }, auth)).status, 200)
    const late = await post(base + '/__lvd/api/console', { kind: 'comment', text: 'tarde' }, own)
    assert.equal(late.status, 409)
  } finally { await done() }
})

test('the mod reports its control state with the token and the console hears it', async () => {
  const { base, auth, hub, done } = await controlApi('console-report')
  try {
    assert.equal((await post(base + '/__lvd/api/control', { working: true })).status, 401)
    const events = []
    hub.broadcast = e => events.push(e()) // written for the addresses each one came in by
    assert.equal((await post(base + '/__lvd/api/control', { working: true, paused: null, comments: [] }, auth)).status, 200)
    assert.equal(JSON.parse((await get(base + '/__lvd/api/status')).body).control.working, true)
    assert.equal(events.at(-1).type, 'status')
  } finally { await done() }
})

test("a held tool's request needs the token and is answered after a while, empty", async () => {
  const { base, auth, done } = await controlApi('hold', { waitMs: 30 })
  try {
    assert.equal((await post(base + '/__lvd/api/hold', {})).status, 401)
    const held = await post(base + '/__lvd/api/hold', {}, auth)
    assert.equal(held.status, 200)
    assert.deepEqual(JSON.parse(held.body), { ok: true })
  } finally {
    await done()
  }
})
