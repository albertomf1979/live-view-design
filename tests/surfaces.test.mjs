// The two ports of a project's server: the view, where the designed page and its scripts live, and the console,
// another origin for the browser, where the person's key is.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { startServer } from '../server/main.mjs'
import { createProxy } from '../server/proxy.mjs'
import { readJson, paths } from '../server/home.mjs'
import { CONSOLE_HEADER, TOKEN_HEADER, basePort, consoleBasePort, projectId } from '../shared/rules.mjs'
import { get, getJson, post } from './helpers/http.mjs'
import { sse } from './helpers/sse.mjs'

let top, home, site
before(async () => {
  top = await mkdtemp(join(tmpdir(), 'lvd-surfaces-'))
  home = join(top, 'home')
  site = join(top, 'site')
  await mkdir(site)
  await writeFile(join(site, 'index.html'), '<!doctype html><html><head><title>1</title></head><body><h1>1</h1></body></html>')
})
after(async () => { await rm(top, { recursive: true, force: true }) })

const start = (opts = {}) => startServer({ root: site, home, version: 'test', openBrowser: () => {}, ...opts })
const record = () => readJson(paths(home, projectId(site)).server)
const originOf = url => new URL(url).origin

test('the console lives on its own port, the same after a restart', async () => {
  const id = projectId(site)
  assert.equal(consoleBasePort(id), basePort(id) + 800)
  const first = await start()
  const a = (await getJson(first.url + '/__lvd/api/status')).view.consoleUrl
  await first.close()
  const second = await start()
  try {
    const b = (await getJson(second.url + '/__lvd/api/status')).view.consoleUrl
    assert.match(a, /^http:\/\/127\.0\.0\.1:\d+\/__lvd\/$/)
    const port = Number(new URL(a).port)
    assert.notEqual(port, first.port)
    assert.ok(port >= 47900 && port <= 48719, String(port))
    assert.equal(b, a)
    const rec = await record()
    assert.equal(rec.consolePort, port)
    assert.equal((await readJson(paths(home, id).project)).consolePort, port)
    assert.equal((await get(b)).status, 200)
  } finally { await second.close() }
})

test("the view's port refuses the console's actions, even with the key", async () => {
  const s = await start()
  try {
    const { consoleKey, token, consolePort } = await record()
    const auth = { [TOKEN_HEADER]: token }
    const inbox = post(s.url + '/__lvd/api/inbox', {}, auth) // a session listens, so an accepted action would be queued
    await new Promise(r => setTimeout(r, 50))
    for (const origin of [s.url, `http://127.0.0.1:${consolePort}`]) {
      const res = await post(s.url + '/__lvd/api/console', { kind: 'pause' }, { origin, [CONSOLE_HEADER]: consoleKey })
      assert.equal(res.status, 404)
    }
    // On the console's own port the same action goes in, and it is the only one the session gets.
    const consoleOrigin = `http://127.0.0.1:${consolePort}`
    assert.equal((await post(consoleOrigin + '/__lvd/api/console', { kind: 'stop' }, { origin: s.url, [CONSOLE_HEADER]: consoleKey })).status, 403)
    assert.equal((await post(consoleOrigin + '/__lvd/api/console', { kind: 'stop' }, { origin: consoleOrigin, [CONSOLE_HEADER]: consoleKey })).status, 202)
    assert.deepEqual(JSON.parse((await inbox).body).actions.map(a => a.kind), ['stop'])
  } finally { await s.close() }
})

test("the console's port serves no page of the project and takes no token", async () => {
  const s = await start()
  try {
    const { token, consolePort } = await record()
    const base = `http://127.0.0.1:${consolePort}`
    assert.equal((await get(base + '/index.html')).status, 404)
    assert.equal((await get(base + '/')).status, 404)
    assert.equal((await get(base + '/__lvd/page.js')).status, 404)
    assert.equal((await post(base + '/__lvd/api/session', { event: 'start', sessionId: 'x', lang: 'es' }, { [TOKEN_HEADER]: token })).status, 404)
    assert.equal((await get(base + '/__lvd/', { host: 'evil.example' })).status, 403)
    assert.equal((await get(base + '/__lvd/api/status')).status, 200)
    const events = sse(base + '/__lvd/events'); await events.ready // the console is never a view
    assert.equal((await getJson(s.url + '/__lvd/api/status')).views, 0)
    events.close()
  } finally { await s.close() }
})

test('only the box can be framed, and only by the view and the console', async () => {
  const s = await start()
  try {
    const { consolePort } = await record()
    const base = `http://127.0.0.1:${consolePort}`
    const policy = async path => (await get(base + path)).headers['content-security-policy']
    assert.equal(await policy('/__lvd/'), "frame-ancestors 'none'")
    assert.equal(await policy('/__lvd/open'), "frame-ancestors 'none'")
    assert.equal(await policy('/__lvd/box'), `frame-ancestors 'self' ${originOf(s.url)}`)
  } finally { await s.close() }
})

test("the view's port sends /__lvd/ to the console", async () => {
  const s = await start()
  try {
    const { view } = await getJson(s.url + '/__lvd/api/status')
    for (const path of ['/__lvd/', '/__lvd']) {
      const res = await get(s.url + path)
      assert.equal(res.status, 302)
      assert.equal(res.headers.location, view.consoleUrl)
    }
  } finally { await s.close() }
})

test('a proxied page that forbids framing still shows in the console', async () => {
  const dev = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html', 'x-frame-options': 'DENY', 'content-security-policy': "img-src 'self'; frame-ancestors 'none'", 'x-other': 'kept' })
    res.end('<html><head></head><body>x</body></html>')
  })
  dev.listen(0, '127.0.0.1'); await once(dev, 'listening')
  const proxy = createProxy({ target: () => `http://127.0.0.1:${dev.address().port}`, lang: () => 'en' })
  const front = http.createServer(proxy.handle)
  front.listen(0, '127.0.0.1'); await once(front, 'listening')
  try {
    const res = await get(`http://127.0.0.1:${front.address().port}/`)
    assert.equal(res.headers['x-frame-options'], undefined)
    assert.equal(res.headers['content-security-policy'], "img-src 'self'") // the rest of its policy stays
    assert.equal(res.headers['x-other'], 'kept')
  } finally { front.close(); dev.close() }
})

test('the server opens the view through the console, with the key, and the console even with a view open', async () => {
  const opened = []
  const s = await start({ openBrowser: url => opened.push(url) })
  const before = process.env.LVD_NO_BROWSER
  delete process.env.LVD_NO_BROWSER
  try {
    const { token, consoleKey, consolePort } = await record()
    const auth = { [TOKEN_HEADER]: token }
    const base = `http://127.0.0.1:${consolePort}/__lvd/`
    await post(s.url + '/__lvd/api/open-browser', {}, auth)
    const view = sse(s.url + '/__lvd/events'); await view.ready
    await post(s.url + '/__lvd/api/open-browser', {}, auth) // a view is open already: nothing
    await post(s.url + '/__lvd/api/open-browser', { go: 'console', at: 'checkpoints' }, auth)
    await post(s.url + '/__lvd/api/open-browser', { go: 'console', at: '"><script>' }, auth)
    assert.deepEqual(opened, [`${base}open#k=${consoleKey}`, `${base}#k=${consoleKey}&go=checkpoints`, `${base}#k=${consoleKey}`])
    view.close()
  } finally {
    if (before !== undefined) process.env.LVD_NO_BROWSER = before
    await s.close()
  }
})
