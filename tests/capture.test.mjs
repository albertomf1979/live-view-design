// The captures of the checkpoints: a browser the person already has, without a window, spoken to through
// a pipe (no debugging port), opened when a capture is due and closed when idle.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCapturer, findBrowser } from '../server/capture.mjs'
import { startServer } from '../server/main.mjs'
import { createProxy } from '../server/proxy.mjs'
import { isAlive } from '../server/home.mjs'
import { SHOT_AGENT } from '../shared/rules.mjs'
import { get, getJson, waitFor } from './helpers/http.mjs'
import { REAL, real } from './helpers/browser.mjs' // the others run without one (setup.mjs)

const FAKE = fileURLToPath(new URL('./helpers/fake-browser.mjs', import.meta.url))
const posix = process.platform !== 'win32' // the fake one is run by its first line

let top
before(async () => { top = await mkdtemp(join(tmpdir(), 'lvd-shot-')) })
after(async () => { await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) })

let n = 0
/** A capturer of the fake browser, how it behaves, and the pids it started. */
function fake(mode, opts = {}) {
  const log = join(top, `log-${++n}`)
  process.env.FAKE_BROWSER = mode
  process.env.FAKE_BROWSER_LOG = log
  const profileDir = join(top, `profile-${n}`)
  const capturer = createCapturer({ browser: FAKE, profileDir, timeoutMs: 800, settleMs: 5, log: () => {}, ...opts })
  return { capturer, profileDir, pids: async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(Number) }
}

test('finds Chrome, Edge, Brave and Chromium in that order', () => {
  const mac = names => findBrowser({ platform: 'darwin', env: { HOME: '/Users/x' }, exists: p => names.some(name => p.startsWith(`/Applications/${name}.app/`)) })
  assert.match(mac(['Chromium', 'Brave Browser', 'Microsoft Edge', 'Google Chrome']), /Google Chrome$/)
  assert.match(mac(['Chromium', 'Brave Browser', 'Microsoft Edge']), /Microsoft Edge$/)
  assert.match(mac(['Chromium', 'Brave Browser']), /Brave Browser$/)
  assert.match(mac(['Chromium']), /Chromium$/)
  assert.equal(mac([]), null)
  const linux = found => findBrowser({ platform: 'linux', env: { PATH: '/usr/local/bin:/usr/bin' }, exists: p => found.includes(p) })
  assert.equal(linux(['/usr/bin/chromium', '/usr/bin/microsoft-edge']), '/usr/bin/microsoft-edge')
  assert.equal(linux([]), null)
  const win = { 'PROGRAMFILES': 'C:\\Program Files', 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' }
  const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  assert.equal(findBrowser({ platform: 'win32', env: win, exists: p => p === edge }), edge)
  // The person's own choice comes first, and one that is not there means none.
  assert.equal(findBrowser({ platform: 'darwin', env: { LVD_BROWSER: '/opt/mine' }, exists: () => true }), '/opt/mine')
  assert.equal(findBrowser({ platform: 'darwin', env: { LVD_BROWSER: 'none' }, exists: p => p !== 'none' }), null)
})

test('without a browser, capture gives null and never throws', async () => {
  const capturer = createCapturer({ browser: null, profileDir: join(top, 'none'), log: () => {} })
  assert.equal(capturer.available, false)
  assert.equal(await capturer.capture({ url: 'http://127.0.0.1:1/' }), null)
  await capturer.close()
  const gone = createCapturer({ browser: join(top, 'no-such-browser'), profileDir: join(top, 'gone'), timeoutMs: 400, log: () => {} })
  assert.equal(await gone.capture({ url: 'http://127.0.0.1:1/' }), null)
  await gone.close()
})

test('a browser that hangs or dies gives null in time, and the next capture starts another', { skip: !posix }, async () => {
  for (const mode of ['hang', 'die', 'mute']) {
    const { capturer, pids } = fake(mode)
    const t0 = Date.now()
    assert.equal(await capturer.capture({ url: 'http://127.0.0.1:1/' }), null, mode)
    assert.ok(Date.now() - t0 < 4000, mode)
    await waitFor(async () => (await pids()).every(pid => !isAlive(pid)))
    process.env.FAKE_BROWSER = 'ok'
    const shot = await capturer.capture({ url: 'http://127.0.0.1:1/' })
    assert.deepEqual([shot.full.toString(), shot.thumb.toString()], ['webp', 'png'], mode)
    assert.equal((await pids()).length, 2, mode)
    await capturer.close()
  }
})

test('closes after the idle time, and on close()', { skip: !posix }, async () => {
  const idle = fake('ok', { idleMs: 150 })
  const shots = await Promise.all([1, 2].map(() => idle.capturer.capture({ url: 'http://127.0.0.1:1/' })))
  assert.ok(shots.every(Boolean))
  const [pid, ...others] = await idle.pids()
  assert.deepEqual(others, []) // one browser for both
  assert.equal(isAlive(pid), true)
  await waitFor(() => !isAlive(pid))
  await waitFor(async () => (await readdir(idle.profileDir)).length === 0) // and its profile with it
  assert.ok(await idle.capturer.capture({ url: 'http://127.0.0.1:1/' }))
  await idle.capturer.close()

  const open = fake('ok')
  await open.capturer.capture({ url: 'http://127.0.0.1:1/' })
  await open.capturer.close()
  assert.equal(isAlive((await open.pids())[0]), false)
  assert.equal(await open.capturer.capture({ url: 'http://127.0.0.1:1/' }), null) // closed for good
  // Closed while a capture is under way: the browser does not stay behind.
  const busy = fake('hang', { timeoutMs: 10_000 })
  const pending = busy.capturer.capture({ url: 'http://127.0.0.1:1/' })
  await waitFor(async () => (await busy.pids()).length === 1)
  await busy.capturer.close()
  assert.equal(await pending, null)
  assert.equal(isAlive((await busy.pids())[0]), false)
})

const pngSize = png => [png.readUInt32BE(16), png.readUInt32BE(20)]
/** Width and height of a lossy webp (VP8) or an extended one (VP8X). */
function webpSize(webp) {
  if (webp.toString('latin1', 12, 16) === 'VP8X') return [webp.readUIntLE(24, 3) + 1, webp.readUIntLE(27, 3) + 1]
  return [webp.readUInt16LE(26) & 0x3fff, webp.readUInt16LE(28) & 0x3fff]
}

async function serve(pages) {
  const agents = []
  const server = http.createServer((req, res) => {
    agents.push(req.headers['user-agent'])
    const body = pages[req.url]
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' })
    res.end(body ?? 'no')
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  return { url: `http://127.0.0.1:${server.address().port}`, agents, close: () => { server.closeAllConnections(); server.close() } }
}

test('captures the whole page and a thumbnail', real, async () => {
  const site = await serve({ '/': '<!doctype html><body style="margin:0"><div style="height:2000px;background:#1e5a43">a</div>', '/larga': '<!doctype html><body style="margin:0"><div style="height:9000px">a</div>' })
  const said = []
  const capturer = createCapturer({ browser: REAL, profileDir: join(top, 'real-1'), log: line => said.push(line), timeoutMs: 60_000 }) // a machine with a lot to do took 15 s to open its first browser
  try {
    assert.equal(capturer.available, true)
    const shot = await capturer.capture({ url: site.url + '/' })
    assert.ok(shot, said.join('\n'))
    assert.equal(shot.full.toString('latin1', 0, 4) + shot.full.toString('latin1', 8, 12), 'RIFFWEBP')
    assert.deepEqual(webpSize(shot.full), [1440, 2000])
    assert.equal(shot.thumb.toString('latin1', 1, 4), 'PNG')
    assert.deepEqual(pngSize(shot.thumb), [360, 225])
    assert.deepEqual(webpSize((await capturer.capture({ url: site.url + '/larga' })).full), [1440, 6000])
    assert.ok(site.agents.every(a => a.includes('Chrome/') && a.endsWith(SHOT_AGENT)), site.agents[0])
    // A page that is not there, or asks something in a dialog.
    assert.equal(await capturer.capture({ url: site.url + '/no-existe' }), null)
    assert.equal(await capturer.capture({ url: 'http://127.0.0.1:1/' }), null)
  } finally {
    await capturer.close()
    site.close()
  }
})

test('a page that opens a dialog, or scrolls smoothly, is captured all the same', real, async () => {
  const site = await serve({ '/': '<!doctype html><html style="scroll-behavior:smooth"><body style="margin:0"><script>alert("hola")</script><div style="height:3000px">a</div>' })
  const capturer = createCapturer({ browser: REAL, profileDir: join(top, 'real-2'), log: () => {}, timeoutMs: 60_000 })
  try {
    assert.deepEqual(webpSize((await capturer.capture({ url: site.url + '/' })).full), [1440, 3000])
  } finally {
    await capturer.close()
    site.close()
  }
})

test('what appears on scroll is in the whole capture', real, async () => {
  const page = shown => `<!doctype html><style>body{margin:0}section{height:1800px}#b{background:#c00;opacity:0}#b.ya{opacity:1}</style><section></section><section id="b"></section><script>
    ${shown ? "b.className='ya'" : "new IntersectionObserver(([e]) => { if (e.isIntersecting) e.target.className = 'ya' }).observe(b)"}</script>`
  const site = await serve({ '/al-bajar': page(false), '/siempre': page(true) })
  const capturer = createCapturer({ browser: REAL, profileDir: join(top, 'real-3'), log: () => {}, timeoutMs: 60_000 })
  try {
    const onScroll = await capturer.capture({ url: site.url + '/al-bajar' })
    const always = await capturer.capture({ url: site.url + '/siempre' })
    assert.ok(onScroll.full.equals(always.full))
  } finally {
    await capturer.close()
    site.close()
  }
})

test('a capture is not a view', real, async () => {
  const site = join(top, 'site')
  await mkdir(site)
  await writeFile(join(site, 'index.html'), '<!doctype html><html><head></head><body><h1>1</h1></body></html>')
  const s = await startServer({ root: site, home: join(top, 'home'), version: 'test', openBrowser: () => {} })
  const capturer = createCapturer({ browser: REAL, profileDir: join(top, 'real-4'), log: () => {}, timeoutMs: 60_000 })
  let most = 0
  const watch = setInterval(async () => { most = Math.max(most, (await getJson(s.url + '/__lvd/api/status').catch(() => ({ views: 0 }))).views) }, 20)
  try {
    assert.ok(await capturer.capture({ url: s.url + '/' }))
    assert.equal(most, 0)
    assert.match((await get(s.url + '/')).body, /__lvd\/page\.js/)
    assert.doesNotMatch((await get(s.url + '/', { 'user-agent': `Chrome/1 ${SHOT_AGENT}` })).body, /__lvd\/page\.js/)
  } finally {
    clearInterval(watch)
    await capturer.close()
    await s.close()
  }
})

test("the proxy leaves the page script out of a capture's page too", async () => {
  const dev = await serve({ '/': '<html><head></head><body>x</body></html>' })
  const proxy = createProxy({ target: () => dev.url, lang: () => 'en' })
  const front = http.createServer(proxy.handle)
  front.listen(0, '127.0.0.1'); await once(front, 'listening')
  const url = `http://127.0.0.1:${front.address().port}/`
  try {
    assert.match((await get(url)).body, /__lvd\/page\.js/)
    assert.equal((await get(url, { 'user-agent': `Chrome/1 ${SHOT_AGENT}` })).body, '<html><head></head><body>x</body></html>')
  } finally { front.close(); dev.close() }
})
