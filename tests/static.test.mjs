import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'
import { once } from 'node:events'
import { injectScript } from '../server/inject.mjs'
import { createStaticHandler } from '../server/static.mjs'
import { t } from '../shared/strings.mjs'
import { get, getBytes, request, PNG_BYTES } from './helpers/http.mjs'

let top, site, server, base
before(async () => {
  top = await mkdtemp(join(tmpdir(), 'lvd-static-'))
  site = join(top, 'site')
  await mkdir(join(site, 'sub'), { recursive: true })
  await writeFile(join(top, 'secret.txt'), 'TOP-SECRET')
  await writeFile(join(site, 'index.html'), '<!doctype html><html><head><title>t</title></head><body>home</body></html>')
  await writeFile(join(site, 'sub', 'index.html'), '<p>sub</p>')
  await writeFile(join(site, 'página.html'), '<p>tilde</p>')
  await writeFile(join(site, 'img.png'), PNG_BYTES)
  if (process.platform !== 'win32') await symlink(top, join(site, 'link-out'))
  const handler = createStaticHandler(site, { lang: () => 'es' })
  server = http.createServer((req, res) => { handler(req, res) })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  base = `http://127.0.0.1:${server.address().port}`
})
after(async () => { server.close(); await rm(top, { recursive: true, force: true }) })

test('injectScript puts the tag first in <head>, once', () => {
  assert.equal(injectScript('<html><HEAD lang="x"><title>t</title></HEAD></html>', 'static'),
    '<html><HEAD lang="x"><script type="module" src="/__lvd/page.js?mode=static"></script><title>t</title></HEAD></html>')
  assert.equal(injectScript('<html lang="es"><body>x</body></html>', 'dev'), '<html lang="es"><script type="module" src="/__lvd/page.js?mode=dev"></script><body>x</body></html>')
  const once = injectScript('<p>x</p>', 'dev')
  assert.equal(injectScript(once, 'dev'), once)
  assert.ok(once.startsWith('<script type="module" src="/__lvd/page.js?mode=dev">'))
  assert.equal(injectScript('<header>x</header>', 'static').indexOf('<header>'), '<script type="module" src="/__lvd/page.js?mode=static"></script>'.length)
})

test('serves index.html injected, with no-store', async () => {
  const r = await get(base + '/')
  assert.equal(r.status, 200)
  assert.match(r.body, /__lvd\/page\.js\?mode=static/)
  assert.equal(r.headers['cache-control'], 'no-store')
  assert.match(r.headers['content-type'], /^text\/html/)
})

test('redirects a folder without slash', async () => {
  const r = await get(base + '/sub')
  assert.equal(r.status, 301)
  assert.equal(r.headers.location, '/sub/')
  assert.match((await get(base + '/sub/')).body, /sub/)
})

test('serves Unicode file names', async () => {
  const r = await get(base + '/p%C3%A1gina.html')
  assert.equal(r.status, 200)
  assert.match(r.body, /tilde/)
})

test('never serves outside the root', async () => {
  for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/sub/../../secret.txt', '/link-out/secret.txt']) {
    const r = await get(base + p)
    assert.equal(r.status, 404, p)
    assert.doesNotMatch(r.body, /TOP-SECRET/, p)
  }
  assert.equal((await get(base + '/%E0%A4%A')).status, 400)
  assert.equal((await get(base + '/a%00.html')).status, 400)
})

test('missing page is a live 404', async () => {
  const r = await get(base + '/nuevo.html')
  assert.equal(r.status, 404)
  assert.match(r.body, /__lvd\/page\.js/)
  assert.ok(r.body.includes(t('es', 'page.notFound', { path: 'nuevo.html' })))
})

test('binary files are byte-identical', async () => {
  assert.deepEqual(await getBytes(base + '/img.png'), PNG_BYTES)
  assert.equal((await get(base + '/img.png')).headers['content-type'], 'image/png')
})

test('a video is served in parts: Safari plays none without them', async () => {
  const ask = range => request(base + '/img.png', { headers: { range } })
  const whole = await request(base + '/img.png')
  assert.equal(whole.status, 200)
  assert.equal(whole.headers['accept-ranges'], 'bytes')
  for (const [range, from, to] of [['bytes=0-1', 0, 1], ['bytes=4-', 4, PNG_BYTES.length - 1], ['bytes=-3', PNG_BYTES.length - 3, PNG_BYTES.length - 1], ['bytes=2-9999', 2, PNG_BYTES.length - 1]]) {
    const part = await ask(range)
    assert.equal(part.status, 206, range)
    assert.equal(part.headers['content-range'], `bytes ${from}-${to}/${PNG_BYTES.length}`)
    assert.equal(part.headers['content-length'], String(to - from + 1))
    assert.deepEqual(part.bytes, PNG_BYTES.subarray(from, to + 1))
  }
  const past = await ask('bytes=9999-')
  assert.equal(past.status, 416)
  assert.equal(past.headers['content-range'], `bytes */${PNG_BYTES.length}`)
  assert.equal((await ask('bytes=0-1,4-5')).status, 200, 'several at once: all of it, as the standard allows')
  assert.equal((await request(base + '/', { headers: { range: 'bytes=0-1' } })).status, 200, 'a page goes whole, with our script')
})

test('only GET and HEAD', async () => {
  assert.equal((await request(base + '/', { method: 'POST', body: 'x' })).status, 405)
  const head = await request(base + '/', { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.body, '')
})

test('dotfiles and dot folders are never served, not even through a link', async () => {
  await writeFile(join(site, '.env'), 'KEY="value"')
  await mkdir(join(site, '.git'), { recursive: true })
  await writeFile(join(site, '.git', 'config'), '[core]')
  await writeFile(join(site, 'sub', '.secret'), 'KEY=x')
  const paths = ['/.env', '/.git/config', '/sub/.secret', '/%2eenv']
  if (process.platform !== 'win32') {
    await symlink(join(site, '.env'), join(site, 'plain.txt'))
    paths.push('/plain.txt')
  }
  for (const path of paths) {
    const r = await get(base + path)
    assert.equal(r.status, 404, path)
    assert.doesNotMatch(r.body, /KEY=|\[core\]/, path)
  }
})

test('what it serves is never sniffed nor loadable from another site', async () => {
  for (const path of ['/', '/img.png', '/nope']) {
    const r = await get(base + path)
    assert.equal(r.headers['x-content-type-options'], 'nosniff', path)
    assert.equal(r.headers['cross-origin-resource-policy'], 'same-origin', path)
  }
})
