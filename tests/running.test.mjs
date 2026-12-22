import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { findRunning, isTaken, listenersIn, look, parseLocal } from '../server/running.mjs'
import { normalizePath } from '../shared/rules.mjs'

const made = []
const children = []
after(async () => {
  for (const child of children) child.kill('SIGKILL')
  for (const dir of made) await rm(dir, { recursive: true, force: true })
})
const info = over => ({ kind: 'vite', packageManager: 'npm', script: 'dev', scriptText: 'vite', packageName: 'demo', hasDeps: true, launch: null, ...over })
const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/dev/${name}.json`, import.meta.url), 'utf8'))
const lsof = { skip: process.platform === 'win32' ? 'no lsof on Windows' : false }
const PKG = '{"name":"mine"}'

async function folder() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'lvd-run-')))
  made.push(root)
  await writeFile(join(root, 'package.json'), PKG)
  return root
}

async function serve(handler, { host = '127.0.0.1', port = 0 } = {}) {
  const server = http.createServer(handler).listen(port, host)
  await once(server, 'listening')
  return { port: server.address().port, close: () => new Promise(r => { server.closeAllConnections(); server.close(r) }) }
}
const html = (res, body = '<!doctype html><title>x</title>', status = 200) => res.writeHead(status, { 'content-type': 'text/html' }).end(body)

/** A server of another process, run from `cwd`: what `npm run dev` leaves in a terminal. `more`: { path: [status, type, body] }. */
async function serverFrom(cwd, type = 'text/html', more = {}) {
  const code = `const more = ${JSON.stringify(more)}; require('http').createServer((q, r) => { const [status, type, body] = more[decodeURIComponent(q.url)] ?? more['*'] ?? [200, '${type}', '<!doctype html>']; r.writeHead(status, { 'content-type': type }).end(body) }).listen(0, '127.0.0.1', function () { console.log(this.address().port) })`
  const child = spawn(process.execPath, ['-e', code], { cwd, stdio: ['ignore', 'pipe', 'inherit'] })
  children.push(child)
  const [line] = await once(child.stdout, 'data')
  return { port: Number(line), pid: child.pid, close: () => { child.kill(); return once(child, 'exit') } }
}

test('a dev server open on [::1] is found', async () => {
  const root = await folder()
  const path = `/@fs/${normalizePath(root).replace(/^\//, '')}/package.json`
  const mine = await serve((req, res) => (decodeURIComponent(req.url) === path ? res.end(PKG) : html(res)), { host: '::1', port: 5178 })
  try {
    assert.deepEqual(await findRunning(root, info()), { url: 'http://[::1]:5178', home: '/' })
  } finally { await mine.close() }
})

test('next and astro are found by their own lock file, if it is alive', async () => {
  const dev = await serve((req, res) => html(res))
  const cases = [
    ['next', '.next/dev', 'lock', port => ({ pid: process.pid, port, hostname: 'localhost', appUrl: `http://localhost:${port}`, startedAt: 1 })],
    ['astro', '.astro', 'dev.json', port => ({ pid: process.pid, port, url: `http://localhost:${port}`, background: false, startedAt: '2026-12-21T17:23:58.919Z' })],
  ]
  try {
    for (const [kind, dir, file, lock] of cases) {
      const root = await folder()
      await mkdir(join(root, dir), { recursive: true })
      const found = async text => { await writeFile(join(root, dir, file), text); return findRunning(root, info({ kind })) }
      assert.deepEqual(await found(JSON.stringify(lock(dev.port))), { url: `http://127.0.0.1:${dev.port}`, home: '/' }, kind)
      assert.equal(await found(JSON.stringify({ ...lock(dev.port), pid: 2 ** 22 + 1 })), null, `${kind}: its process is gone`)
      assert.equal(await found('{"pid":'), null, `${kind}: half-written`)
      assert.equal(await found(JSON.stringify(lock(1))), null, `${kind}: nobody there`)
    }
  } finally { await dev.close() }
})

test('the lock files are the ones Next and Astro write', () => {
  for (const name of ['next', 'astro']) {
    const { lock } = fixture(name)
    assert.equal(typeof lock.pid, 'number', name)
    assert.equal(typeof lock.port, 'number', name)
  }
})

test('a generic server is found by the folder it runs in', lsof, async () => {
  const root = await folder()
  const mine = await serverFrom(root)
  try {
    assert.deepEqual((await listenersIn(root)).map(l => [l.pid, l.port]), [[mine.pid, mine.port]])
    assert.deepEqual(await findRunning(root, info({ kind: 'generic' })), { url: `http://127.0.0.1:${mine.port}`, home: '/' })
    assert.equal(await findRunning(await folder(), info({ kind: 'generic' })), null, 'the server of another folder')
  } finally { await mine.close() }
  const api = await serverFrom(root, 'application/json')
  try { assert.equal(await findRunning(root, info({ kind: 'generic' })), null, 'an API is not a site') } finally { await api.close() }
})

test('a port is another project\'s when what listens there runs from its folder', lsof, async () => {
  const [mine, other, plain] = [await folder(), await folder(), await realpath(await mkdtemp(join(tmpdir(), 'lvd-run-')))]
  made.push(plain)
  await mkdir(join(mine, 'web'))
  const cases = [[mine, false], [join(mine, 'web'), false], [other, true], [plain, false]] // the last may be Docker's, or a proxy
  for (const [cwd, taken] of cases) {
    const dev = await serverFrom(cwd)
    try { assert.equal(await isTaken(mine, dev.port), taken, cwd) } finally { await dev.close() }
  }
  assert.equal(await isTaken(mine, 1), false, 'nobody is there')
})

const EXPRESS = { '*': [404, 'text/html; charset=utf-8', '<!DOCTYPE html><html lang="en"><head><title>Error</title></head><body><pre>Cannot GET /</pre></body></html>'] }

test('an API, or another tool, that runs from the project\'s folder is not its site', lsof, async () => {
  const root = await folder()
  const api = await serverFrom(root, 'text/html', EXPRESS)
  try {
    for (const kind of ['vite', 'sveltekit', 'astro', 'next', 'generic']) assert.equal(await findRunning(root, info({ kind })), null, `${kind}: an API of Express`)
  } finally { await api.close() }
  const tool = await serverFrom(root) // it gives html, as a component explorer does
  try {
    for (const kind of ['vite', 'sveltekit', 'astro', 'next']) assert.equal(await findRunning(root, info({ kind })), null, `${kind}: another tool`)
  } finally { await tool.close() }
})

test('the framework\'s own server is known by what only it gives, on any port', lsof, async () => {
  const root = await folder()
  const own = async (kind, more) => {
    const dev = await serverFrom(root, 'text/html', more)
    try { assert.deepEqual(await findRunning(root, info({ kind })), { url: `http://127.0.0.1:${dev.port}`, home: '/' }, kind) } finally { await dev.close() }
  }
  for (const kind of ['vite', 'sveltekit', 'astro']) await own(kind, { '/@vite/client': [200, 'text/javascript', ''] })
  await own('next', { '*': [404, 'text/html', '<script src="/_next/static/chunks/main.js"></script>'] }) // a site with no home page yet
})

test('in a workspace, the server of the app next door is not taken', async () => {
  const [mine, next] = [await folder(), await folder()]
  await writeFile(join(next, 'package.json'), '{"name":"next-door"}')
  const own = `/@fs/${normalizePath(mine).replace(/^\//, '')}/package.json` // Vite gives any file of the whole workspace
  const at = async (cwd, more) => {
    const dev = await serverFrom(cwd, 'text/html', { [own]: [200, 'application/json', PKG], ...more })
    try { return (await findRunning(mine, info({ scriptText: `vite --port ${dev.port}` })))?.url === `http://127.0.0.1:${dev.port}` } finally { await dev.close() }
  }
  assert.equal(await at(mine, { '/package.json': [200, 'application/json', PKG] }), true, 'its own')
  assert.equal(await at(mine), true, 'one whose root is a folder inside')
  assert.equal(await at(tmpdir(), { '/package.json': [200, 'application/json', '{"name":"next-door"}'] }), false, 'it says so itself')
  if (process.platform !== 'win32') assert.equal(await at(next), false, 'by the folder it runs in')
})

test('what macOS has on the port of launch.json is not the project\'s', lsof, async () => {
  const root = await folder()
  const launch = port => info({ kind: 'generic', launch: { name: 'w', runtimeExecutable: 'npm', runtimeArgs: [], port } })
  const airplay = await serverFrom('/', 'text/html', { '*': [403, 'text/plain', ''] })
  try {
    assert.equal(await isTaken(root, airplay.port), true)
    assert.equal(await findRunning(root, launch(airplay.port)), null)
  } finally { await airplay.close() }
  const docker = await serverFrom('/')
  try { assert.deepEqual(await findRunning(root, launch(docker.port)), { url: `http://127.0.0.1:${docker.port}`, home: '/' }) } finally { await docker.close() }
})

test('our own server is never taken for the project\'s', lsof, async () => {
  const root = await folder() // the server is started from the project's folder, and it serves html too
  const code = `const { findRunning, listenersIn } = await import(${JSON.stringify(new URL('../server/running.mjs', import.meta.url).href)})
    const ours = (await import('node:http')).createServer((q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end('ours')).listen(0, '127.0.0.1', async () => {
      console.log(JSON.stringify({ seen: (await listenersIn(process.cwd())).length, found: await findRunning(process.cwd(), ${JSON.stringify(info({ kind: 'generic' }))}) }))
      ours.closeAllConnections(); ours.close()
    })`
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] })
  children.push(child)
  const [said] = await once(child.stdout, 'data')
  assert.deepEqual(JSON.parse(said), { seen: 1, found: null })
})

test('parseLocal reads the port and the folder', () => {
  const said = name => fixture(name).output.map(line => parseLocal(line)).filter(Boolean)[0]
  assert.deepEqual(said('vite-vue'), { port: 5174, home: '/' })
  assert.deepEqual(said('next'), { port: 3000, home: '/' })
  assert.deepEqual(said('astro'), { port: 4321, home: '/taller' })
  assert.deepEqual(said('sveltekit'), { port: 5173, home: '/' })
  assert.deepEqual(said('generico'), { port: 4010, home: '/' })
  assert.deepEqual(parseLocal('Local http://127.0.0.1:62134/arte-sacro-espanol'), { port: 62134, home: '/arte-sacro-espanol' })
  assert.deepEqual(parseLocal('  \x1b[32m➜\x1b[39m  Local:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m'), { port: 5173, home: '/' }, 'Vite bolds the port')
  assert.deepEqual(parseLocal('ready - started server on 0.0.0.0:3000, url: http://localhost:3000'), { port: 3000, home: '/' })
  assert.deepEqual(parseLocal('http://[::1]:4321/'), { port: 4321, home: '/' })
  assert.deepEqual(parseLocal('Server listening on port 8080.'), { port: 8080, home: '/' })
  assert.equal(parseLocal('Port 5173 is in use, trying another one...'), null)
  assert.equal(parseLocal('- Network:       http://192.168.1.20:3000'), null)
  assert.equal(parseLocal('✓ Ready in 457ms'), null)
})

test('look follows the way out of a 404', async () => {
  const { root404 } = fixture('astro')
  const dev = await serve((req, res) => (req.url === '/taller' ? html(res) : html(res, root404, 404)))
  const own = await serve((req, res) => html(res, '<h1>404</h1><a href="/blog">Go to the blog</a>', 404))
  const vite = await serve((req, res) => (req.url === '/base/' ? html(res) : html(res, 'The server is configured with a public base URL of /base/ - did you mean to visit <a href="/base/">/base/</a> instead?', 404)))
  try {
    assert.deepEqual(await look(`http://127.0.0.1:${dev.port}`), { html: true, home: '/taller', status: 404 })
    assert.deepEqual(await look(`http://127.0.0.1:${vite.port}`), { html: true, home: '/base/', status: 404 })
    assert.deepEqual(await look(`http://127.0.0.1:${own.port}`), { html: false, home: '/', status: 404 }, 'a 404 that leads nowhere may be an API\'s')
  } finally { await Promise.all([dev.close(), own.close(), vite.close()]) }
})

test('a port that takes connections and says nothing is no site', async () => {
  const mute = net.createServer(() => {}).listen(0, '127.0.0.1')
  await once(mute, 'listening')
  try { assert.deepEqual(await look(`http://127.0.0.1:${mute.address().port}`, 200), { html: false, home: '/', status: 0 }) } finally { mute.close() }
})
