import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, copyFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'
import { once } from 'node:events'
import { runCommand, startDevServer, freePort } from '../server/devserver.mjs'
import { findRunning } from '../server/running.mjs'
import { detectProject } from '../server/detect.mjs'
import { normalizePath } from '../shared/rules.mjs'
import { get } from './helpers/http.mjs'

const made = []
after(async () => { for (const d of made) await rm(d, { recursive: true, force: true }) })
const info = over => ({ kind: 'vite', packageManager: 'npm', script: 'dev', scriptText: 'vite', packageName: 'demo', hasDeps: true, launch: null, ...over })

async function project(pkg) {
  const root = await mkdtemp(join(tmpdir(), 'lvd-dev-'))
  made.push(root)
  await writeFile(join(root, 'package.json'), JSON.stringify(pkg))
  await copyFile(new URL('./fixtures/fake-dev.mjs', import.meta.url), join(root, 'fake-dev.mjs'))
  return root
}

async function fakeViteServing(root, port) {
  const pkgText = await readFile(join(root, 'package.json'), 'utf8')
  const server = http.createServer((req, res) => {
    if (decodeURIComponent(req.url) === `/@fs/${normalizePath(root).replace(/^\//, '')}/package.json` || decodeURIComponent(req.url) === `/@fs${normalizePath(root)}/package.json`) {
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end(pkgText)
    }
    res.writeHead(200); res.end('ok')
  })
  server.listen(port, '127.0.0.1'); await once(server, 'listening')
  return { close: () => new Promise(r => { server.closeAllConnections(); server.close(r) }) }
}

test('runCommand table', () => {
  assert.deepEqual(runCommand(info({ kind: 'vite', packageManager: 'npm' }), 5200), { cmd: 'npm', args: ['run', 'dev', '--', '--port', '5200', '--strictPort', '--host', '127.0.0.1'] })
  assert.deepEqual(runCommand(info({ kind: 'vite', packageManager: 'pnpm' }), 5200).args, ['run', 'dev', '--port', '5200', '--strictPort', '--host', '127.0.0.1'])
  assert.deepEqual(runCommand(info({ kind: 'astro', packageManager: 'yarn' }), 5200).args, ['run', 'dev', '--port', '5200', '--host', '127.0.0.1'])
  assert.deepEqual(runCommand(info({ kind: 'next', packageManager: 'npm' }), 5200).args, ['run', 'dev', '--', '-p', '5200', '-H', '127.0.0.1'])
  assert.deepEqual(runCommand(info({ kind: 'generic', packageManager: 'bun', script: 'dev' }), 5200).args, ['run', 'dev'])
  assert.deepEqual(runCommand(info({ launch: { name: 'web', runtimeExecutable: 'npm', runtimeArgs: ['run', 'web'], port: 5180 } }), 5200), { cmd: 'npm', args: ['run', 'web'] })
})

test('findRunning reuses only a server that proves it is this project', async () => {
  const root = await project({ name: 'mine', devDependencies: { vite: '*' }, scripts: { dev: 'vite' } })
  const otherRoot = await project({ name: 'other', devDependencies: { vite: '*' }, scripts: { dev: 'vite' } })
  const viteInfo = await detectProject(root)
  const mine = await fakeViteServing(root, 5177)
  try { assert.deepEqual(await findRunning(root, viteInfo), { url: 'http://127.0.0.1:5177', home: '/' }) } finally { await mine.close() }
  const other = await fakeViteServing(otherRoot, 5177)
  try { assert.equal(await findRunning(root, viteInfo), null) } finally { await other.close() }
})

test('findRunning trusts a responding launch.json port', async () => {
  const root = await project({ name: 'mine', devDependencies: { next: '*' }, scripts: { dev: 'next dev' } })
  const port = await freePort()
  const any = http.createServer((req, res) => { res.writeHead(404); res.end() })
  any.listen(port, '127.0.0.1'); await once(any, 'listening')
  try {
    assert.deepEqual(await findRunning(root, info({ kind: 'next', launch: { name: 'w', runtimeExecutable: 'npm', runtimeArgs: [], port } })), { url: `http://127.0.0.1:${port}`, home: '/' })
  } finally { any.close() }
})

test('startDevServer runs the dev script and stop() kills it', async () => {
  const root = await project({ name: 'fake', devDependencies: { vite: '*' }, scripts: { dev: 'node fake-dev.mjs' } })
  const port = await freePort()
  const dev = await startDevServer(root, await detectProject(root), port)
  assert.equal(dev.url, `http://127.0.0.1:${port}`)
  assert.equal((await get(dev.url + '/')).status, 200)
  await dev.stop()
  await assert.rejects(get(dev.url + '/'))
})

test('a crashing dev script rejects with its output', async () => {
  const root = await project({ name: 'crash', devDependencies: { vite: '*' }, scripts: { dev: 'node crash-dev.mjs' } })
  await writeFile(join(root, 'crash-dev.mjs'), "console.error('boom'); process.exit(1)\n")
  await assert.rejects(startDevServer(root, await detectProject(root), await freePort(), { timeoutMs: 5000 }), /boom/)
})

test('each kind starts with its environment', async () => {
  const root = await project({ name: 'env', devDependencies: { astro: '*' }, scripts: { dev: 'node env-dev.mjs' } })
  await writeFile(join(root, 'env-dev.mjs'), "import http from 'node:http'\nconst port = Number(process.argv[process.argv.indexOf('--port') + 1])\nhttp.createServer((q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(JSON.stringify(process.env))).listen(port, '127.0.0.1')\n")
  const dev = await startDevServer(root, await detectProject(root), await freePort())
  try {
    const env = JSON.parse((await get(dev.url + '/')).body)
    assert.deepEqual([env.ASTRO_DEV_BACKGROUND, env.ASTRO_TELEMETRY_DISABLED, env.NEXT_TELEMETRY_DISABLED, env.BROWSER], ['0', '1', '1', 'none'])
  } finally { await dev.stop() }
})

test('a slow first compile is not asked twice', async () => {
  const root = await project({ name: 'slow', dependencies: { next: '*' }, scripts: { dev: 'node slow-dev.mjs' } })
  await writeFile(join(root, 'slow-dev.mjs'), "import http from 'node:http'\nlet asked = 0\nconst port = Number(process.argv[process.argv.indexOf('-p') + 1])\nhttp.createServer((q, r) => { asked += 1; const n = asked; setTimeout(() => r.writeHead(200, { 'content-type': 'text/html' }).end('asked ' + n), n === 1 ? 1200 : 0) }).listen(port, '127.0.0.1')\n")
  const dev = await startDevServer(root, await detectProject(root), await freePort())
  try { assert.equal((await get(dev.url + '/')).body, 'asked 2') } finally { await dev.stop() }
})

test('a script that starts an API and a site gives the site', async () => {
  const root = await project({ name: 'both', scripts: { dev: 'node both-dev.mjs' } })
  await writeFile(join(root, 'both-dev.mjs'), "import http from 'node:http'\nconst up = (type, name) => http.createServer((q, r) => r.writeHead(200, { 'content-type': type }).end(name)).listen(0, '127.0.0.1', function () { console.log(`${name} at http://localhost:${this.address().port}/`) })\nup('application/json', 'api')\nsetTimeout(() => up('text/html', 'site'), 300)\n")
  const dev = await startDevServer(root, await detectProject(root), await freePort())
  try { assert.equal((await get(dev.url + '/')).body, 'site') } finally { await dev.stop() }
})

test('a generic server that never says its port is found by its folder', { skip: process.platform === 'win32' }, async () => {
  const root = await project({ name: 'quiet', scripts: { dev: 'node quiet-dev.mjs' } })
  await writeFile(join(root, 'quiet-dev.mjs'), "import http from 'node:http'\nhttp.createServer((q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end('quiet')).listen(0, '127.0.0.1')\n")
  const dev = await startDevServer(root, await detectProject(root), await freePort(), { quietMs: 300 })
  try { assert.equal((await get(dev.url + '/')).body, 'quiet') } finally { await dev.stop() }
})

test('a dev server that is up but answers nothing yet is not a failure', async () => {
  const root = await project({ name: 'mute', devDependencies: { vite: '*' }, scripts: { dev: 'node mute-dev.mjs' } })
  await writeFile(join(root, 'mute-dev.mjs'), "import http from 'node:http'\nhttp.createServer(() => {}).listen(Number(process.argv[process.argv.indexOf('--port') + 1]), '127.0.0.1')\n")
  const port = await freePort()
  const dev = await startDevServer(root, await detectProject(root), port, { timeoutMs: 1500 })
  try { assert.deepEqual([dev.url, dev.home], [`http://127.0.0.1:${port}`, '/']) } finally { await dev.stop() }
})

test('the port that was asked for wins over an API that the script opens first', async () => {
  const root = await project({ name: 'first', devDependencies: { vite: '*' }, scripts: { dev: 'node first-dev.mjs' } })
  await writeFile(join(root, 'first-dev.mjs'), "import http from 'node:http'\nconst up = (port, type, name) => http.createServer((q, r) => r.writeHead(200, { 'content-type': type }).end(name)).listen(port, '127.0.0.1', function () { console.log(`${name} at http://localhost:${this.address().port}/`) })\nup(0, 'application/json', 'api')\nsetTimeout(() => up(Number(process.argv[process.argv.indexOf('--port') + 1]), 'text/html', 'site'), 600)\n")
  const port = await freePort()
  const dev = await startDevServer(root, await detectProject(root), port)
  try { assert.equal(dev.url, `http://127.0.0.1:${port}`) } finally { await dev.stop() }
})

const UP = "import http from 'node:http'\nconst up = (port, status, name, said = '/') => http.createServer((q, r) => r.writeHead(status, { 'content-type': 'text/html' }).end(name)).listen(port, '127.0.0.1', function () { console.log(`${name} at http://localhost:${this.address().port}${said}`) })\n"

test('an API that answers first, with a page of its own for the error, is not the site', async () => {
  const root = await project({ name: 'express', scripts: { dev: 'node dev.mjs' } })
  await writeFile(join(root, 'dev.mjs'), `${UP}up(0, 404, 'Cannot GET')\nsetTimeout(() => up(0, 200, 'site'), 600)\n`)
  const dev = await startDevServer(root, await detectProject(root), await freePort())
  try { assert.equal((await get(dev.url + '/')).body, 'site') } finally { await dev.stop() }
})

test('a generic site with no home page yet is shown all the same, without waiting for the limit', async () => {
  const root = await project({ name: 'homeless', scripts: { dev: 'node dev.mjs' } })
  await writeFile(join(root, 'dev.mjs'), `${UP}up(0, 404, 'nothing here')\n`)
  const from = Date.now()
  const dev = await startDevServer(root, await detectProject(root), await freePort(), { aloneMs: 500 })
  try {
    assert.equal((await get(dev.url + '/')).body, 'nothing here')
    assert.ok(Date.now() - from < 10_000)
  } finally { await dev.stop() }
})

test('the folder that a server says is its home only if there is nothing at the root', async () => {
  for (const [status, home] of [[200, '/'], [404, '/admin']]) {
    const root = await project({ name: `said-${status}`, scripts: { dev: 'node dev.mjs' } })
    await writeFile(join(root, 'dev.mjs'), `${UP}up(0, ${status}, 'page', '/admin')\n`)
    const dev = await startDevServer(root, await detectProject(root), await freePort(), { aloneMs: 500 })
    try { assert.equal(dev.home, home, String(status)) } finally { await dev.stop() }
  }
})
