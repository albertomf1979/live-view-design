import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, copyFile, rm, utimes } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { startServer, systemLocale } from '../server/main.mjs'
import { readJson, writeJsonAtomic, paths } from '../server/home.mjs'
import { projectId, pickLang, TOKEN_HEADER } from '../shared/rules.mjs'
import { t } from '../shared/strings.mjs'
import { get, getJson, post, waitFor } from './helpers/http.mjs'
import { sse } from './helpers/sse.mjs'

let top, home, site, viteNoModules, fakeViteRoot
const stub = () => {}
const sleep = ms => new Promise(r => setTimeout(r, ms))

before(async () => {
  top = await mkdtemp(join(tmpdir(), 'lvd-main-'))
  home = join(top, 'home')
  site = join(top, 'site')
  await mkdir(site)
  await writeFile(join(site, 'index.html'), '<!doctype html><html><head><title>1</title></head><body><h1>1</h1></body></html>')
  viteNoModules = join(top, 'vite-no-modules')
  await mkdir(viteNoModules)
  await writeFile(join(viteNoModules, 'package.json'), JSON.stringify({ name: 'nm', devDependencies: { vite: '*' }, scripts: { dev: 'vite' } }))
  await writeFile(join(viteNoModules, 'index.html'), '<h1>nm</h1>')
  fakeViteRoot = join(top, 'fake-vite')
  await mkdir(join(fakeViteRoot, 'node_modules'), { recursive: true })
  await writeFile(join(fakeViteRoot, 'package.json'), JSON.stringify({ name: 'fakevite', devDependencies: { vite: '*' }, scripts: { dev: 'node fake-dev.mjs' } }))
  await copyFile(new URL('./fixtures/fake-dev.mjs', import.meta.url), join(fakeViteRoot, 'fake-dev.mjs'))
})
after(async () => { await rm(top, { recursive: true, force: true }) })

test('static project end to end: injected page, change event, wrong Host refused', async () => {
  const s = await startServer({ root: site, home, version: 'test', openBrowser: stub })
  try {
    assert.match((await get(s.url + '/')).body, /page\.js\?mode=static/)
    const ev = sse(s.url + '/__lvd/events'); await ev.ready
    await sleep(150)
    await writeFile(join(site, 'index.html'), '<h1>2</h1>')
    assert.deepEqual(await ev.nextOfType('changed'), { type: 'changed', path: 'index.html' })
    ev.close()
    assert.equal((await get(s.url + '/', { host: 'evil.example' })).status, 403)
    const rec = await readJson(paths(home, projectId(site)).server)
    assert.equal(rec.port, s.port)
    assert.match(rec.token, /^[0-9a-f]{32}$/)
    assert.equal((await readJson(paths(home, projectId(site)).project)).port, s.port)
  } finally {
    await s.close()
  }
  assert.equal(await readJson(paths(home, projectId(site)).server), null)
})

test('the server keeps what others wrote in project.json', async () => {
  await writeJsonAtomic(paths(home, projectId(site)).project, { root: site, enabled: true, autostart: false, pausedSession: 's9' })
  const s = await startServer({ root: site, home, version: 'test', openBrowser: stub })
  await s.close()
  const p = await readJson(paths(home, projectId(site)).project)
  assert.deepEqual([p.enabled, p.autostart, p.pausedSession, p.port], [true, false, 's9', s.port])
})

test('a second instance for the same project does not start', async () => {
  const a = await startServer({ root: site, home, version: 'test', openBrowser: stub })
  try {
    assert.equal(await startServer({ root: site, home, version: 'test', openBrowser: stub }), null)
    assert.equal((await get(a.url + '/')).status, 200)
  } finally {
    await a.close()
  }
})

test('serves the page script, its logic and the console; nothing else from the plugin', async () => {
  const s = await startServer({ root: site, home, version: 'test', openBrowser: stub })
  try {
    const { consoleUrl } = (await getJson(s.url + '/__lvd/api/status')).view
    const base = new URL(consoleUrl).origin
    const ofView = ['/__lvd/page.js?mode=static', '/__lvd/page-logic.mjs', '/__lvd/shared/strings.mjs', '/__lvd/shared/rules.mjs', '/__lvd/morph.mjs', '/__lvd/dev-errors.js'].map(p => s.url + p)
    const ofConsole = ['/__lvd/console.js', '/__lvd/console-logic.mjs', '/__lvd/live-site.mjs', '/__lvd/gallery.mjs', '/__lvd/act.mjs', '/__lvd/open.js', '/__lvd/key.mjs', '/__lvd/shared/strings.mjs', '/__lvd/shared/rules.mjs'].map(p => base + p)
    for (const p of [...ofView, ...ofConsole]) {
      const r = await get(p)
      assert.equal(r.status, 200, p)
      assert.match(r.headers['content-type'], /javascript/, p)
    }
    assert.match((await get(consoleUrl)).body, /name="viewport"/)
    assert.equal((await get(base + '/__lvd/constructor')).status, 404)
    assert.equal((await get(s.url + '/__lvd/shared/../../server/home.mjs')).status, 404)
    assert.equal((await get(s.url + '/__lvd/shared/missing.mjs')).status, 404)
  } finally {
    await s.close()
  }
})

test('missing deps falls back to static with a warning', async () => {
  const s = await startServer({ root: viteNoModules, home, version: 'test', openBrowser: stub })
  try {
    const st = await getJson(s.url + '/__lvd/api/status')
    assert.deepEqual(st.warnings.map(w => w.code), ['missing-deps'])
    assert.deepEqual([st.project.kind, st.project.verified, st.dev.state], ['vite', true, 'none'])
    assert.match((await get(s.url + '/')).body, /page\.js\?mode=static/)
  } finally {
    await s.close()
  }
})

test('the kinds that were tried are said to be verified; whatever else has a dev script is not', async () => {
  const kinds = { next: ['next', true], astro: ['astro', true], '@sveltejs/kit': ['sveltekit', true], nuxt: ['generic', false] }
  for (const [dependency, [kind, isVerified]] of Object.entries(kinds)) {
    const root = await mkdtemp(join(tmpdir(), 'lvd-kind-'))
    await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { dev: 'x' }, devDependencies: { [dependency]: '1' } }))
    const s = await startServer({ root, home, version: 'test', openBrowser: stub })
    try {
      const { project } = await getJson(s.url + '/__lvd/api/status')
      assert.deepEqual([project.kind, project.verified], [kind, isVerified], dependency)
    } finally {
      await s.close()
      await rm(root, { recursive: true, force: true })
    }
  }
})

test('dev project is proxied and its own dev server is stopped on close', async () => {
  const s = await startServer({ root: fakeViteRoot, home, version: 'test', openBrowser: stub })
  let st
  try {
    await waitFor(async () => (await getJson(s.url + '/__lvd/api/status')).dev.state === 'ready', 15000)
    st = await getJson(s.url + '/__lvd/api/status')
    assert.equal(st.dev.owned, true)
    assert.match((await get(s.url + '/')).body, /page\.js\?mode=dev/)
  } finally {
    await s.close()
  }
  await assert.rejects(get(st.dev.url + '/'))
})

test('idle shutdown when no session and no view', async () => {
  await startServer({ root: site, home, version: 'test', idleMs: 300, idleCheckMs: 50, openBrowser: stub })
  await waitFor(async () => (await readJson(paths(home, projectId(site)).server)) === null, 2000)
})

test('section text stays under 800 characters (≈200 tokens, O6)', () => {
  for (const l of ['es', 'en']) {
    const text = t(l, 'section.text', { url: 'http://127.0.0.1:47899/' })
    assert.ok(text.length <= 800)
    assert.ok(text.includes('http://127.0.0.1:47899/'))
    assert.ok(text.includes('[Live View Design]'))
  }
})

test('reviewed copy: neutral session end, shorter toasts, logout as a sentence', () => {
  assert.equal(t('es', 'toast.watching', { url: 'U' }), 'Vista en vivo lista · U')
  assert.equal(t('en', 'toast.watching', { url: 'U' }), 'Live view ready · U')
  assert.equal(t('es', 'status.session.ended', { time: '16:32', reason: 'r' }), 'Sesión terminada a las 16:32 · r')
  assert.equal(t('es', 'reason.logout'), 'cerraste sesión en Claude')
  assert.equal(t('en', 'reason.logout'), 'you logged out of Claude')
  assert.equal(t('es', 'toast.missingDeps'), 'Faltan las dependencias del proyecto. Mientras no estén, verás lo que se puede sin servidor de desarrollo.')
  assert.equal(t('en', 'toast.missingDeps'), "The project's dependencies are missing. Until they're installed, you'll see what works without a dev server.")
})

test('every key exists in both languages', async () => {
  const { STRINGS } = await import('../shared/strings.mjs')
  assert.deepEqual(Object.keys(STRINGS.es).sort(), Object.keys(STRINGS.en).sort())
  for (const k of ['toast.watching', 'toast.noNode', 'toast.nodeOld', 'toast.missingDeps', 'toast.devFailed', 'live.stopped', 'live.off', 'live.starting', 'live.help', 'section.text']) assert.ok(k in STRINGS.es, k)
})

test('a lock left by a pid that now belongs to another program does not block the project', async () => {
  const root = join(top, 'reused-pid')
  await mkdir(root)
  await writeFile(join(root, 'index.html'), '<h1>x</h1>')
  const p = paths(home, projectId(root))
  await mkdir(dirname(p.lock), { recursive: true })
  await writeFile(p.lock, String(process.ppid))
  const old = new Date(Date.now() - 120_000)
  await utimes(p.lock, old, old)
  const s = await startServer({ root, home, version: 'test', openBrowser: stub })
  try {
    assert.ok(s, 'the server started')
  } finally {
    await s?.close()
  }
})

test('own responses are never sniffed nor loadable from another site; cross-site calls to /__lvd are refused', async () => {
  const s = await startServer({ root: site, home, version: 'test', openBrowser: stub })
  try {
    const { consoleUrl } = (await getJson(s.url + '/__lvd/api/status')).view
    for (const url of [s.url + '/__lvd/api/status', s.url + '/__lvd/', s.url + '/', consoleUrl, new URL('/', consoleUrl).href]) {
      const r = await get(url)
      assert.equal(r.headers['x-content-type-options'], 'nosniff', url)
      assert.equal(r.headers['cross-origin-resource-policy'], 'same-origin', url)
    }
    assert.equal((await get(consoleUrl, { 'sec-fetch-site': 'cross-site' })).status, 403)
    assert.equal((await get(s.url + '/__lvd/api/status', { 'sec-fetch-site': 'cross-site' })).status, 403)
    assert.equal((await get(s.url + '/__lvd/api/status', { 'sec-fetch-site': 'same-origin' })).status, 200)
  } finally {
    await s.close()
  }
})

test('when a reused dev server goes away, the view comes back with one of its own', async () => {
  const root = join(top, 'reused-dev')
  await mkdir(join(root, 'node_modules'), { recursive: true })
  await mkdir(join(root, '.claude'))
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'rd', devDependencies: { vite: '*' }, scripts: { dev: 'node fake-dev.mjs' } }))
  await copyFile(new URL('./fixtures/fake-dev.mjs', import.meta.url), join(root, 'fake-dev.mjs'))
  const theirs = http.createServer((q, r) => {
    r.writeHead(200, { 'content-type': 'text/html' })
    r.end('<html><head></head><body>theirs</body></html>')
  })
  theirs.listen(0, '127.0.0.1')
  await once(theirs, 'listening')
  const port = theirs.address().port
  await writeFile(join(root, '.claude', 'launch.json'), JSON.stringify({ version: '0.0.1', configurations: [{ name: 'web', runtimeExecutable: 'node', runtimeArgs: ['fake-dev.mjs', '--port', String(port)], port }] }))
  const s = await startServer({ root, home, version: 'test', openBrowser: stub, comeBackMs: 300 })
  try {
    await waitFor(async () => (await getJson(s.url + '/__lvd/api/status')).dev.state === 'ready', 15000)
    assert.equal((await getJson(s.url + '/__lvd/api/status')).dev.owned, false)
    assert.match((await get(s.url + '/')).body, /theirs/)
    theirs.closeAllConnections()
    await new Promise(r => theirs.close(r))
    await get(s.url + '/')
    await waitFor(async () => {
      const st = await getJson(s.url + '/__lvd/api/status')
      return st.dev.state === 'ready' && st.dev.owned === true
    }, 15000)
    assert.match((await get(s.url + '/')).body, /fake dev/)
  } finally {
    await s.close()
  }
})

test('a dev server that is restarted by hand is waited for, not replaced', async () => {
  const root = join(top, 'restarted')
  await mkdir(join(root, 'node_modules'), { recursive: true })
  await mkdir(join(root, '.claude'))
  await copyFile(new URL('./fixtures/fake-dev.mjs', import.meta.url), join(root, 'fake-dev.mjs'))
  const run = async (body, port = 0) => {
    const dev = http.createServer((q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(`<html><head></head><body>${body}</body></html>`))
    dev.listen(port, '127.0.0.1')
    await once(dev, 'listening')
    return { port: dev.address().port, close: () => { dev.closeAllConnections(); return new Promise(r => dev.close(r)) } }
  }
  let theirs = await run('before')
  const { port } = theirs
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'rs', devDependencies: { next: '*' }, scripts: { dev: 'node fake-dev.mjs' } }))
  await writeFile(join(root, '.claude', 'launch.json'), JSON.stringify({ configurations: [{ name: 'web', runtimeExecutable: 'node', runtimeArgs: ['fake-dev.mjs', '--port', String(port)], port }] }))
  const s = await startServer({ root, home, version: 'test', openBrowser: stub })
  const dev = async () => (await getJson(s.url + '/__lvd/api/status')).dev
  try {
    await waitFor(async () => (await dev()).state === 'ready', 15000)
    await theirs.close()
    await get(s.url + '/')
    await sleep(1200) // Next.js lets only one run in the folder: with one of ours there, theirs would not start again
    assert.equal((await dev()).state, 'starting')
    theirs = await run('after', port)
    await waitFor(async () => (await dev()).state === 'ready', 15000)
    assert.equal((await dev()).owned, false)
    assert.match((await get(s.url + '/')).body, /after/)
  } finally {
    await s.close()
    await theirs.close()
  }
})

test('a project whose usual port another project has shows its own site', { skip: process.platform === 'win32' }, async () => {
  const [root, next] = [join(top, 'mine'), join(top, 'next-door')]
  await mkdir(join(root, 'node_modules'), { recursive: true })
  await mkdir(join(root, '.claude'))
  await mkdir(next)
  await writeFile(join(next, 'package.json'), '{}')
  const theirs = spawn(process.execPath, ['-e', "require('http').createServer((q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end('<html>theirs</html>')).listen(0, '127.0.0.1', function () { console.log(this.address().port) })"], { cwd: next, stdio: ['ignore', 'pipe', 'inherit'] })
  const port = Number(String((await once(theirs.stdout, 'data'))[0]))
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'mine', devDependencies: { vite: '*' }, scripts: { dev: 'node fake-dev.mjs' } }))
  await copyFile(new URL('./fixtures/fake-dev.mjs', import.meta.url), join(root, 'fake-dev.mjs'))
  await writeFile(join(root, '.claude', 'launch.json'), JSON.stringify({ configurations: [{ name: 'web', runtimeExecutable: 'node', runtimeArgs: ['fake-dev.mjs', '--port', String(port)], port }] }))
  const s = await startServer({ root, home, version: 'test', openBrowser: stub })
  try {
    await waitFor(async () => (await getJson(s.url + '/__lvd/api/status')).dev.state === 'ready', 15000)
    assert.match((await get(s.url + '/')).body, /fake dev/)
  } finally {
    await s.close()
    theirs.kill()
  }
})

test('what a Claude that was killed was writing is left half-written, not under way', async () => {
  const s = await startServer({ root: site, home, version: 'test', openBrowser: stub, doorCheckMs: 40 })
  try {
    const { token } = await readJson(paths(home, projectId(site)).server)
    await post(s.url + '/__lvd/api/live', { deltas: [{ id: 'w1', path: 'index.html', kind: 'write', from: 0, append: '<h1>Medio', at: Date.now() }], ends: [] }, { [TOKEN_HEADER]: token })
    await waitFor(async () => {
      const { live, partials } = await getJson(s.url + '/__lvd/api/status')
      return !live.length && partials.some(p => p.path === 'index.html')
    })
  } finally { await s.close() }
})

test('it closes with a page open on a dev server that is not its own, and leaves that server up', async () => {
  const root = join(top, 'reused-open')
  await mkdir(join(root, 'node_modules'), { recursive: true })
  await mkdir(join(root, '.claude'))
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'ro', devDependencies: { vite: '*' }, scripts: { dev: 'vite' } }))
  const theirs = http.createServer((q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end('<head></head>theirs'))
  theirs.on('upgrade', (req, socket) => {
    socket.on('error', () => {})
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
  })
  theirs.listen(0, '127.0.0.1')
  await once(theirs, 'listening')
  const port = theirs.address().port
  await writeFile(join(root, '.claude', 'launch.json'), JSON.stringify({ configurations: [{ name: 'web', runtimeExecutable: 'npm', runtimeArgs: ['run', 'dev'], port }] }))
  const s = await startServer({ root, home, version: 'test', openBrowser: stub })
  const page = net.connect(s.port, '127.0.0.1') // the hot reload of the page that is open
  page.on('error', () => {})
  try {
    await waitFor(async () => (await getJson(s.url + '/__lvd/api/status')).dev.state === 'ready', 15000)
    page.write(`GET /hmr HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`)
    await once(page, 'data')
    const closed = await Promise.race([s.close().then(() => true), sleep(2000).then(() => false)])
    assert.equal(closed, true, 'close() waits for the page to go away')
    assert.match((await get(`http://127.0.0.1:${port}/`)).body, /theirs/)
  } finally {
    page.destroy()
    theirs.closeAllConnections()
    theirs.close()
    await s.close()
  }
})

test('with no locale in the environment, macOS takes the language from the system preference', () => {
  assert.equal(pickLang(undefined, systemLocale({}, 'darwin', () => 'es_ES')), 'es')
  assert.equal(pickLang(undefined, systemLocale({ LANG: 'en_GB.UTF-8' }, 'darwin', () => 'es_ES')), 'en')
  assert.equal(systemLocale({ LANG: 'es_ES.UTF-8' }, 'linux', () => { throw new Error('not asked') }), 'es_ES.UTF-8')
})

test('status shows the reported control state and never the console key', async () => {
  const s = await startServer({ root: site, home, version: 'test', openBrowser: stub })
  try {
    const rec = await readJson(paths(home, projectId(site)).server)
    assert.match(rec.consoleKey, /^[0-9a-f]{32}$/)
    assert.notEqual(rec.consoleKey, rec.token)
    const res = await fetch(s.url + '/__lvd/api/control', { method: 'POST', headers: { 'content-type': 'application/json', 'x-lvd-token': rec.token }, body: JSON.stringify({ working: true, paused: null, comments: [{ id: 'c1', text: 'hola', at: 1, state: 'sent' }] }) })
    assert.equal(res.status, 200)
    const raw = (await get(s.url + '/__lvd/api/status')).body
    const status = JSON.parse(raw)
    assert.equal(status.control.working, true)
    assert.equal(status.control.listening, false)
    assert.equal(status.control.comments[0].state, 'sent')
    assert.equal(raw.includes(rec.consoleKey), false)
  } finally {
    await s.close()
  }
})
