// The phone's door: an address on the local network that is open only for a while, only for who has the link.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startServer } from '../server/main.mjs'
import { Door, localNetwork } from '../server/door.mjs'
import { paths, readJson } from '../server/home.mjs'
import { CONSOLE_HEADER, DOOR_COOKIE, TOKEN_HEADER, projectId } from '../shared/rules.mjs'
import { get, post, request, waitFor } from './helpers/http.mjs'
import { sse } from './helpers/sse.mjs'
import { openBrowser, real as chrome } from './helpers/browser.mjs'

const MINUTE = 60_000
const HOME = { address: '192.168.1.33', netmask: '255.255.255.0' }
const v4 = (address, netmask = '255.255.255.0') => ({ family: 'IPv4', address, netmask, internal: false })

// ——— The door by itself, with a clock and a network of our own ———

function world({ network = HOME } = {}) {
  const w = { at: 1_000_000, network, opened: [], closed: 0, changes: 0 }
  w.door = new Door({
    listen: async address => { w.opened.push(address); return { view: 47100, console: 47900, close: async () => { w.closed++ } } },
    consoleKey: 'c'.repeat(32), network: () => w.network, now: () => w.at, leaveMs: 20, onChange: () => { w.changes++ },
  })
  w.asks = (url, { cookie, from = '192.168.1.40', method = 'GET', ...headers } = {}) => {
    const socket = Object.assign(new EventEmitter(), { remoteAddress: from })
    return { method, url, headers: { ...headers, ...(cookie && { cookie }) }, socket }
  }
  /** Goes in with the link, as a phone does; gives its cookie. */
  w.enters = async (link, options) => {
    const res = { headers: {}, writeHead(status, headers) { Object.assign(this, { status, headers }); return this }, end(body) { this.body = body } }
    const into = w.door.enter(w.asks(new URL(link).pathname, options), res)
    return { into, ...res, cookie: String(res.headers['set-cookie'] ?? '').split(';')[0] }
  }
  return w
}

test('the real network is chosen, never a virtual one', () => {
  const lo0 = [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true }]
  const virtual = { utun4: [v4('10.8.0.2')], bridge100: [v4('192.168.64.1')], docker0: [v4('172.17.0.1')], 'br-1f2e': [v4('172.18.0.1')], 'vEthernet (WSL)': [v4('172.20.0.1')], vmnet8: [v4('192.168.9.1')], wg0: [v4('10.9.0.2')] }
  assert.deepEqual(localNetwork({ lo0, ...virtual, en0: [{ family: 'IPv6', address: 'fe80::1', netmask: 'ffff::', internal: false }, v4('192.168.1.33')] }), HOME)
  assert.equal(localNetwork({ lo0, ...virtual }), null)
  assert.equal(localNetwork({ lo0, en0: [v4('83.40.1.2')], en1: [v4('169.254.3.4')] }), null, 'only private addresses')
  assert.equal(localNetwork({ enx: [v4('172.32.0.1')], other: [v4('10.0.0.5')] }).address, '10.0.0.5')
  assert.equal(localNetwork({ other: [v4('10.0.0.5')], 'Wi-Fi': [v4('172.31.0.9')] }).address, '172.31.0.9', 'the known names go first')
  assert.equal(localNetwork({ en0: [{ ...v4('192.168.1.2'), family: 4 }] }).address, '192.168.1.2') // Node 18.0 to 18.3 said it with a number
})

test('the link has a key of 128 bits, the same while it is open and another afterwards', async () => {
  const w = world()
  assert.deepEqual(w.door.state, { open: false, closed: null })
  assert.equal(w.door.link, null)
  const [one, two] = await Promise.all([w.door.open(), w.door.open()])
  assert.match(one.link, /^http:\/\/192\.168\.1\.33:47900\/m\/[\w-]{22}$/) // short: the code to scan is simpler
  assert.deepEqual([one, two, await w.door.open()], [one, one, one])
  assert.deepEqual([w.opened, w.door.link, w.door.state], [['192.168.1.33'], one.link, { open: true, phones: 0 }])
  await w.door.close('person')
  assert.deepEqual([w.closed, w.door.link, w.door.state], [1, null, { open: false, closed: 'person' }])
  assert.notEqual((await w.door.open()).link, one.link)
})

test('without a network, or if it cannot listen, it says why', async () => {
  const w = world({ network: null })
  assert.deepEqual(await w.door.open(), { ok: false, reason: 'no-network' })
  const broken = new Door({ listen: async () => { throw new Error('EADDRNOTAVAIL') }, consoleKey: 'k', network: () => HOME })
  assert.deepEqual(await broken.open(), { ok: false, reason: 'failed' })
  assert.deepEqual(broken.state, { open: false, closed: null })
})

test('the key lets a device in, a second one too, and never shows', async () => {
  const w = world()
  const { link } = await w.door.open()
  const one = await w.enters(link)
  assert.deepEqual([one.into, one.status], [true, 200])
  assert.ok(one.body.includes(`<meta http-equiv="refresh" content="0;url=/__lvd/#k=${'c'.repeat(32)}">`))
  assert.match(one.headers['set-cookie'], new RegExp(`^${DOOR_COOKIE}=[\\w-]{38}; HttpOnly; SameSite=Strict; Path=/$`))
  assert.deepEqual([one.headers['cache-control'], one.headers['referrer-policy']], ['no-store', 'no-referrer'])
  assert.ok(!one.headers['set-cookie'].includes(link.split('/m/')[1]), 'the cookie is not the key of the link')
  const two = await w.enters(link)
  assert.notEqual(two.cookie, one.cookie)
  for (const { cookie } of [one, two]) assert.equal(w.door.allows(w.asks('/', { cookie: `site=1; ${cookie}` })), true)
  for (const cookie of [undefined, `${DOOR_COOKIE}=`, `${DOOR_COOKIE}=${'0'.repeat(48)}`, `x${one.cookie}`, one.cookie.slice(0, -20)]) assert.equal(w.door.allows(w.asks('/', { cookie })), false, String(cookie))
  for (const wrong of ['/m/', '/m/mala', `/m/${'0'.repeat(22)}`, `${new URL(link).pathname}/x`]) assert.equal((await w.enters(`http://x${wrong}`)).into, false, wrong)
  assert.equal((await w.enters(link, { method: 'POST' })).into, false)
})

test('only the same network comes in', async () => {
  const w = world()
  const { link } = await w.door.open()
  const { cookie } = await w.enters(link)
  for (const from of ['192.168.2.40', '10.0.0.4', '83.40.1.2', '::1', undefined]) {
    assert.equal(w.door.allows(w.asks('/', { cookie, from: from ?? '' })), false, String(from))
    assert.equal((await w.enters(link, { from: from ?? '' })).into, false, String(from))
  }
  assert.equal(w.door.allows(w.asks('/', { cookie, from: '::ffff:192.168.1.50' })), true)
})

test('thirty minutes unused close it, a phone that is looking does not', async () => {
  const w = world()
  const { link } = await w.door.open()
  const { cookie } = await w.enters(link)
  const pass = minutes => { for (let i = 0; i < minutes * 2; i++) { w.at += MINUTE / 2; w.door.tick() } }
  pass(29)
  assert.equal(w.door.allows(w.asks('/', { cookie })), true) // used: it starts counting again
  pass(29)
  assert.equal(w.door.state.open, true)
  const looks = w.asks('/__lvd/events?console=1', { cookie })
  assert.equal(w.door.allows(looks), true)
  pass(90)
  assert.equal(w.door.state.open, true)
  looks.socket.emit('close')
  pass(29.5)
  assert.equal(w.door.state.open, true)
  pass(0.5)
  assert.deepEqual([w.door.state, w.closed], [{ open: false, closed: 'idle' }, 1])
})

test('a computer that slept for forty minutes closes it, at the first request or at the first look', async () => {
  for (const first of ['request', 'tick']) {
    const w = world()
    const { cookie } = await w.enters((await w.door.open()).link)
    w.door.allows(w.asks('/__lvd/events', { cookie })) // it was looking when the lid went down
    w.door.tick()
    w.at += 40 * MINUTE
    if (first === 'tick') w.door.tick()
    else assert.equal(w.door.allows(w.asks('/', { cookie })), false)
    assert.deepEqual(w.door.state, { open: false, closed: 'idle' }, first)
  }
})

test('another network closes it, and the old link does not come back', async () => {
  for (const network of [{ address: '10.0.0.7', netmask: '255.255.255.0' }, null]) {
    const w = world()
    const old = (await w.door.open()).link
    const { cookie } = await w.enters(old)
    w.network = network
    w.door.tick()
    assert.deepEqual([w.door.state, w.closed], [{ open: false, closed: 'network' }, 1])
    w.network = HOME
    const fresh = (await w.door.open()).link
    assert.notEqual(fresh, old)
    assert.equal((await w.enters(old)).into, false)
    assert.equal(w.door.allows(w.asks('/', { cookie })), false)
  }
})

test('opening it again on another network gives the link of that one', async () => {
  const w = world()
  await w.door.open()
  w.network = { address: '10.0.0.7', netmask: '255.255.255.0' }
  assert.match((await w.door.open()).link, /^http:\/\/10\.0\.0\.7:/)
  assert.equal(w.closed, 1)
})

test('it knows how many devices are looking, and a reload does not count as leaving', async () => {
  const w = world()
  const { link } = await w.door.open()
  const [one, two] = [await w.enters(link), await w.enters(link)]
  assert.equal(w.door.state.phones, 0, 'who only opened the link is not there yet')
  const looks = who => { const req = w.asks('/__lvd/events?console=1', { cookie: who.cookie }); w.door.allows(req); return req.socket }
  const [console1, site1] = [looks(one), looks(one)]
  assert.equal(w.door.state.phones, 1)
  const other = looks(two)
  assert.equal(w.door.state.phones, 2)
  const changes = w.changes
  console1.emit('close'); site1.emit('close')
  const again = looks(one)
  await new Promise(r => setTimeout(r, 40))
  assert.deepEqual([w.door.state.phones, w.changes], [2, changes])
  again.emit('close'); other.emit('close')
  await waitFor(() => w.door.state.phones === 0)
  assert.equal(w.changes, changes + 2)
})

// ——— The whole server, on the network this computer is on ———

const lan = localNetwork()
const real = { skip: lan ? false : 'this computer is on no local network' }
const browsed = { skip: real.skip || chrome.skip }
let top, home, site, browser
before(async () => {
  top = await mkdtemp(join(tmpdir(), 'lvd-door-'))
  home = join(top, 'home')
  site = join(top, 'site')
  await mkdir(site)
  await writeFile(join(site, 'index.html'), '<!doctype html><html><head><title>1</title></head><body><h1>1</h1></body></html>')
})
after(async () => { await browser?.close(); await rm(top, { recursive: true, force: true }) })

const connects = port => new Promise(resolve => {
  const socket = net.connect(port, lan.address, () => { socket.destroy(); resolve(true) })
  socket.on('error', () => resolve(false))
})

/** A server with the door open and a phone in: its addresses, its cookie and what the mod asks with. */
async function open(run, options = {}) {
  const s = await startServer({ root: site, home, version: 'test', openBrowser: () => {}, ...options })
  try {
    const rec = await readJson(paths(home, projectId(site)).server)
    const auth = { [TOKEN_HEADER]: rec.token }
    const mobile = async on => JSON.parse((on === undefined ? await get(`${s.url}/__lvd/api/mobile`, auth) : await post(`${s.url}/__lvd/api/mobile`, { on }, auth)).body)
    const session = event => post(`${s.url}/__lvd/api/session`, { event, sessionId: 's1', lang: 'es' }, auth)
    await session('start')
    assert.deepEqual(await mobile(), { open: false, closed: null })
    const before = [await connects(rec.port), await connects(rec.consolePort)]
    const opened = await mobile(true)
    const consoleAt = new URL(opened.link).origin
    const viewAt = `http://${lan.address}:${rec.port}`
    const cookie = (await get(opened.link)).headers['set-cookie'][0].split(';')[0]
    await run({ s, rec, auth, mobile, session, before, opened, link: opened.link, consoleAt, viewAt, cookie, log: () => readFile(paths(home, projectId(site)).log, 'utf8') })
  } finally { await s.close() }
}

test('nothing listens on the network until it is asked for, and nothing once it closes', real, () => open(async ({ rec, before, opened, mobile, viewAt, consoleAt, cookie }) => {
  assert.deepEqual(before, [false, false])
  assert.deepEqual([opened.open, opened.phones], [true, 0])
  assert.match(opened.svg, /^<svg /)
  assert.ok(opened.text.length > 15 && opened.text.every(line => /^[ ▀▄█]+$/.test(line)))
  assert.deepEqual([await connects(rec.port), await connects(rec.consolePort)], [true, true])
  const alive = net.connect(rec.port, lan.address)
  await once(alive, 'connect')
  alive.write(`GET /__lvd/events HTTP/1.1\r\nHost: ${lan.address}:${rec.port}\r\nCookie: ${cookie}\r\n\r\n`)
  await once(alive, 'data')
  const cut = once(alive, 'close')
  assert.deepEqual(await mobile(false), { open: false, closed: 'person' })
  await cut
  assert.deepEqual([await connects(rec.port), await connects(rec.consolePort)], [false, false])
  assert.equal((await get(`http://127.0.0.1:${rec.port}/`)).status, 200) // the computer's own goes on
  await assert.rejects(get(`${viewAt}/`, { cookie }))
  await assert.rejects(get(`${consoleAt}/__lvd/`, { cookie }))
}))

test('the link goes in from a browser, also when it is tapped in another web page', browsed, () => open(async ({ link, consoleAt, mobile }) => {
  const mail = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<a href="${link}">abrir</a>`))
  mail.listen(0, '127.0.0.1'); await once(mail, 'listening')
  browser ??= await openBrowser()
  const page = await browser.open(`http://localhost:${mail.address().port}/`)
  try {
    await page.eval(`document.querySelector('a').click()`)
    await page.until(`location.origin === '${consoleAt}' && location.pathname === '/__lvd/' && !!document.querySelector('textarea')`)
    await page.until(`!location.href.includes('k=')`) // the key does not stay in the address
    await waitFor(async () => (await mobile()).phones === 1)
  } finally { mail.closeAllConnections(); mail.close() }
}))

test('without the key everything is a 404', real, () => open(async ({ viewAt, consoleAt, cookie }) => {
  for (const at of [viewAt, consoleAt]) {
    for (const path of ['/', '/__lvd/', '/__lvd/api/status', '/__lvd/events', '/__lvd/page.js', '/m/', '/m/mala']) {
      const res = await get(at + path)
      assert.deepEqual([res.status, res.body, res.headers['content-security-policy']], [404, 'Not found', undefined], at + path)
    }
  }
  assert.equal((await get(`${viewAt}/`, { cookie })).status, 200)
  assert.equal((await get(`${consoleAt}/__lvd/`, { cookie })).status, 200)
  assert.equal((await get(`${consoleAt}/__lvd/api/status`, { cookie })).status, 200)
}))

test("the mod's routes are not served on the network, even with the token", real, () => open(async ({ viewAt, consoleAt, cookie, auth, mobile }) => {
  for (const at of [viewAt, consoleAt]) {
    assert.equal((await get(`${at}/__lvd/api/mobile`, { cookie, ...auth })).status, 404)
    assert.equal((await get(`${at}/__lvd/api/health`, { cookie, ...auth })).status, 404)
    for (const route of ['mobile', 'stop', 'session', 'inbox']) assert.equal((await post(`${at}/__lvd/api/${route}`, { on: false, event: 'end' }, { cookie, ...auth })).status, 404, route)
  }
  assert.equal((await mobile()).open, true)
}))

test('a foreign Host is refused', real, () => open(async ({ rec, viewAt, consoleAt, cookie }) => {
  for (const [at, port] of [[viewAt, rec.port], [consoleAt, rec.consolePort]]) {
    for (const host of ['ejemplo.com', `127.0.0.1:${port}`, `localhost:${port}`]) assert.equal((await get(`${at}/__lvd/api/status`, { cookie, host })).status, 403, host)
  }
  assert.equal((await get(`http://127.0.0.1:${rec.port}/`, { host: `${lan.address}:${rec.port}` })).status, 403) // nor the other way round
}))

test('the console acts from the phone, and only from its own origin', real, () => open(async ({ rec, auth, s, viewAt, consoleAt, cookie }) => {
  const inbox = post(`${s.url}/__lvd/api/inbox`, { sessionId: 's1' }, auth)
  await new Promise(r => setTimeout(r, 50))
  const says = (origin, headers = {}) => post(`${consoleAt}/__lvd/api/console`, { kind: 'comment', text: 'Más aire' }, { cookie, origin, [CONSOLE_HEADER]: rec.consoleKey, ...headers })
  assert.equal((await says(viewAt)).status, 403)
  assert.equal((await says(`http://127.0.0.1:${rec.consolePort}`)).status, 403)
  assert.equal((await says(consoleAt, { [CONSOLE_HEADER]: 'x' })).status, 403)
  assert.equal((await says(consoleAt)).status, 202)
  assert.deepEqual(JSON.parse((await inbox).body).actions.map(a => a.text), ['Más aire'])
}))

test('an element pointed at from the phone reaches Claude with the address of this computer', real, () => open(async ({ s, rec, auth, viewAt, consoleAt, cookie }) => {
  const inbox = post(`${s.url}/__lvd/api/inbox`, {}, auth)
  const element = { url: `${viewAt}/servicios`, selector: 'h1', tag: 'h1', viewport: 390 }
  await waitFor(async () => (await post(`${consoleAt}/__lvd/api/console`, { kind: 'comment', text: 'Más aire', element }, { cookie, origin: consoleAt, [CONSOLE_HEADER]: rec.consoleKey })).status === 202)
  const said = JSON.parse((await inbox).body).actions.find(a => a.kind === 'comment') ?? JSON.parse((await post(`${s.url}/__lvd/api/inbox`, {}, auth)).body).actions.find(a => a.kind === 'comment')
  assert.equal(said.element.url, `${s.url}/servicios`) // the other one asks for the key of the phone
}))

test('each door says its own addresses, also in what it tells while it is open', real, () => open(async ({ s, rec, session, viewAt, consoleAt, cookie }) => {
  const heard = { phone: sse(`${consoleAt}/__lvd/events?console=1`, { cookie }), here: sse(`http://127.0.0.1:${rec.consolePort}/__lvd/events?console=1`) }
  await Promise.all([heard.phone.ready, heard.here.ready])
  await session('beat')
  const urls = { phone: { url: `${viewAt}/`, page: '/', consoleUrl: `${consoleAt}/__lvd/` }, here: { url: `${s.url}/`, page: '/', consoleUrl: `http://127.0.0.1:${rec.consolePort}/__lvd/` } }
  for (const who of ['phone', 'here']) {
    const { status } = await heard[who].nextOfType('status')
    assert.deepEqual([status.view, status.mobile], [urls[who], { open: true }])
    heard[who].close()
  }
  assert.deepEqual(JSON.parse((await get(`${viewAt}/__lvd/api/status`, { cookie })).body).view, urls.phone)
  assert.equal((await get(`${viewAt}/__lvd/`, { cookie })).headers.location, urls.phone.consoleUrl)
  assert.equal((await get(`${consoleAt}/__lvd/box`, { cookie })).headers['content-security-policy'], `frame-ancestors 'self' ${viewAt}`)
}))

test('the site cannot learn the link, and the log does not tell it', real, () => open(async ({ s, rec, session, link, viewAt, consoleAt, cookie, log }) => {
  const secrets = [link.split('/m/')[1], cookie.split('=')[1], rec.consoleKey]
  const heard = [sse(`${s.url}/__lvd/events`), sse(`${viewAt}/__lvd/events`, { cookie })]
  await Promise.all(heard.map(h => h.ready))
  await session('beat')
  const said = await Promise.all(heard.map(async h => JSON.stringify(await h.nextOfType('status'))))
  for (const h of heard) h.close()
  for (const at of [s.url, viewAt, consoleAt]) said.push((await get(`${at}/__lvd/api/status`, { cookie })).body)
  said.push((await get(`${viewAt}/`, { cookie })).body, await log())
  await get(`${consoleAt}/m/${secrets[0]}/%zz`, { cookie })
  for (const text of [...said, await log()]) for (const secret of secrets) assert.ok(!text.includes(secret), text.slice(0, 200))
}))

test("the session's end closes it", real, () => open(async ({ rec, auth, s, session, mobile }) => {
  const inbox = () => post(`${s.url}/__lvd/api/inbox`, { sessionId: 's2' }, auth).then(res => JSON.parse(res.body).actions.map(a => a.kind))
  await post(`${s.url}/__lvd/api/session`, { event: 'start', sessionId: 's2' }, auth)
  await session('end')
  assert.equal((await mobile()).open, true, 'another session is still there')
  const told = inbox()
  await new Promise(r => setTimeout(r, 50))
  await mobile(false)
  assert.deepEqual(await told, ['mobile']) // the mod asks again when it changes
  await mobile(true)
  await post(`${s.url}/__lvd/api/session`, { event: 'end', sessionId: 's2' }, auth)
  assert.deepEqual(await mobile(), { open: false, closed: 'session' })
  assert.equal(await connects(rec.port), false)
}))

test('a session that stopped giving signs closes it too, but not at the first look after a sleep', real, async () => {
  const kept = Date.now
  let late = 0
  Date.now = () => kept() + late
  try {
    await open(async ({ session, mobile }) => {
      late = 4 * MINUTE // the lid was down: the session has not had time to speak yet
      await new Promise(r => setTimeout(r, 45))
      await session('beat')
      await new Promise(r => setTimeout(r, 150))
      assert.equal((await mobile()).open, true)
      late = 8 * MINUTE
      await waitFor(async () => !(await mobile()).open)
      assert.deepEqual(await mobile(), { open: false, closed: 'session' })
    }, { doorCheckMs: 60 })
  } finally { Date.now = kept }
})

test('a session that is listening for the console is there, though it has said nothing for a while', real, async () => {
  const kept = Date.now
  let late = 0
  Date.now = () => kept() + late
  try {
    await open(async ({ s, auth, mobile }) => {
      const inbox = post(`${s.url}/__lvd/api/inbox`, { sessionId: 's1' }, auth).catch(() => {}) // the mod's, waiting since before the sleep
      await new Promise(r => setTimeout(r, 50))
      late = 4 * MINUTE
      await new Promise(r => setTimeout(r, 250))
      assert.equal((await mobile()).open, true)
      await mobile(false)
      await inbox
    }, { doorCheckMs: 40 })
  } finally { Date.now = kept }
})

test('the hot reload of the project goes through with the cookie, and is cut without it or when the door closes', real, async () => {
  const dev = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<html><head></head><body>dev</body></html>'))
  const seen = []
  dev.on('upgrade', (req, socket) => { seen.push(req.headers.cookie); socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'); socket.on('error', () => {}) })
  dev.listen(0, '127.0.0.1'); await once(dev, 'listening')
  const root = join(top, 'dev')
  await mkdir(join(root, 'node_modules', 'vite'), { recursive: true })
  await writeFile(join(root, 'package.json'), JSON.stringify({ devDependencies: { vite: '7' }, scripts: { dev: 'vite' } }))
  const s = await startServer({ root, home, version: 'test', openBrowser: () => {}, running: async () => ({ url: `http://127.0.0.1:${dev.address().port}`, home: '/' }) })
  try {
    const rec = await readJson(paths(home, projectId(root)).server)
    const auth = { [TOKEN_HEADER]: rec.token }
    const { link } = JSON.parse((await post(`${s.url}/__lvd/api/mobile`, { on: true }, auth)).body)
    const cookie = (await get(link)).headers['set-cookie'][0].split(';')[0]
    const at = `http://${lan.address}:${rec.port}/`
    await waitFor(async () => (await get(at, { cookie })).body.includes('dev'))
    const upgrades = headers => new Promise(resolve => {
      const req = http.get(at, { agent: false, headers: { connection: 'Upgrade', upgrade: 'websocket', ...headers } })
      req.on('upgrade', (res, socket) => resolve(socket))
      req.on('error', () => resolve(null))
      req.on('response', res => resolve(res.statusCode))
    })
    assert.equal(await upgrades({}), null)
    const socket = await upgrades({ cookie: `site=1; ${cookie}` })
    assert.deepEqual(seen, ['site=1'])
    const cut = once(socket, 'close')
    await post(`${s.url}/__lvd/api/mobile`, { on: false }, auth)
    await cut
  } finally { await s.close(); dev.closeAllConnections(); dev.close() }
})
