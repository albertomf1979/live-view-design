import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { once } from 'node:events'
import { createProxy, upstreamHeaders } from '../server/proxy.mjs'
import { DOOR_COOKIE } from '../shared/rules.mjs'
import { get, getBytes, post, PNG_BYTES } from './helpers/http.mjs'

let upstream, proxyServer, proxyPort, proxyUrl, target
const seen = { headers: null }

before(async () => {
  upstream = http.createServer((req, res) => {
    seen.headers = req.headers
    if (req.url === '/') { const page = '<html><head></head><body>vite</body></html>'; res.writeHead(200, { 'content-type': 'text/html', etag: '"abc"', 'content-length': page.length }); return res.end(page) }
    if (req.url === '/logo.png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG_BYTES) }
    if (req.url === '/echo') { const c = []; req.on('data', d => c.push(d)); return req.on('end', () => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(Buffer.concat(c)) }) }
    res.writeHead(404); res.end()
  })
  upstream.on('upgrade', (req, socket) => {
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    socket.on('data', d => socket.write(d))
    socket.on('end', () => socket.destroy())
  })
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening')
  target = `http://127.0.0.1:${upstream.address().port}`
  const proxy = createProxy({ target: () => target, lang: () => 'es' })
  proxyServer = http.createServer((req, res) => proxy.handle(req, res))
  proxyServer.on('upgrade', (req, socket, head) => proxy.upgrade(req, socket, head))
  proxyServer.listen(0, '127.0.0.1'); await once(proxyServer, 'listening')
  proxyPort = proxyServer.address().port
  proxyUrl = `http://127.0.0.1:${proxyPort}`
})
after(() => { proxyServer.closeAllConnections(); proxyServer.close(); upstream.closeAllConnections(); upstream.close() })

function readUntil(socket, marker) {
  return new Promise(resolve => {
    let buf = ''
    const onData = d => { buf += d; if (buf.includes(marker)) { socket.off('data', onData); resolve(buf) } }
    socket.on('data', onData)
  })
}

test('HTML is injected and its length fixed; upstream never sees accept-encoding', async () => {
  const r = await get(proxyUrl + '/', { 'accept-encoding': 'gzip' })
  assert.equal(r.status, 200)
  assert.match(r.body, /__lvd\/page\.js\?mode=dev/)
  assert.equal(Number(r.headers['content-length']), Buffer.byteLength(r.body))
  assert.equal(r.headers.etag, undefined)
  assert.equal(seen.headers['accept-encoding'], undefined)
  assert.equal(seen.headers.host, `127.0.0.1:${proxyPort}`)
})

test('non-HTML passes byte-identical', async () => {
  assert.deepEqual(await getBytes(proxyUrl + '/logo.png'), PNG_BYTES)
})

test('POST bodies pass through', async () => {
  assert.equal((await post(proxyUrl + '/echo', 'hola')).body, 'hola')
})

test('starting and down pages', async () => {
  const saved = target
  try {
    target = null
    const starting = await get(proxyUrl + '/')
    assert.equal(starting.status, 503)
    assert.match(starting.body, /Arrancando el servidor de desarrollo/)
    target = 'http://127.0.0.1:1'
    const down = await get(proxyUrl + '/')
    assert.equal(down.status, 502)
    assert.match(down.body, /refresh/)
    assert.match(down.body, /__lvd\/page\.js/)
  } finally {
    target = saved
  }
})

test('WebSocket upgrades are piped both ways; our own prefix is refused', async () => {
  const s = net.connect(proxyPort, '127.0.0.1')
  s.setEncoding('utf8')
  s.write('GET /hmr HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
  assert.match(await readUntil(s, '\r\n\r\n'), /^HTTP\/1\.1 101/)
  s.write('ping')
  assert.equal(await readUntil(s, 'ping'), 'ping')
  s.destroy()

  const own = net.connect(proxyPort, '127.0.0.1')
  own.write('GET /__lvd/events HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
  await once(own, 'close')
})

/** A dev server of its own and the proxy in front of it. */
async function pair(handler, { host = '127.0.0.1', kind = 'vite', home = '/', onDown, onUpgrade } = {}) {
  const dev = http.createServer(handler).listen(0, host)
  if (onUpgrade) dev.on('upgrade', onUpgrade)
  await once(dev, 'listening')
  const at = `http://${host === '::1' ? '[::1]' : host}:${dev.address().port}`
  const proxy = createProxy({ target: () => at, home: () => home, kind, lang: () => 'es', onDown })
  const front = http.createServer((req, res) => proxy.handle(req, res)).listen(0, '127.0.0.1')
  front.on('upgrade', (req, socket, head) => proxy.upgrade(req, socket, head))
  await once(front, 'listening')
  return { url: `http://127.0.0.1:${front.address().port}`, port: front.address().port, close() { for (const server of [front, dev]) { server.closeAllConnections(); server.close() } } }
}

test("next's own requests come from localhost, the page's do not change", () => {
  const headers = { host: '192.168.1.33:48703', origin: 'http://192.168.1.33:48703', referer: 'http://192.168.1.33:48703/contacto?a=1', accept: '*/*' }
  for (const path of ['/_next/webpack-hmr', '/_next/static/chunks/a.js', '/__nextjs_original-stack-frames', '/docs/_next/webpack-hmr?id=1']) {
    assert.deepEqual(upstreamHeaders(headers, { kind: 'next', path }), { ...headers, origin: 'http://localhost:48703', referer: 'http://localhost:48703/contacto?a=1' }, path)
  }
  assert.deepEqual(upstreamHeaders(headers, { kind: 'next', path: '/contacto' }), headers, 'a form checks that they agree with Host')
  assert.deepEqual(upstreamHeaders(headers, { kind: 'next', path: '/contacto?next=/_next/x' }), headers)
  assert.deepEqual(upstreamHeaders(headers, { kind: 'astro', path: '/_next/x' }), headers)
  assert.equal(upstreamHeaders({ origin: 'null' }, { kind: 'next', path: '/_next/x' }).origin, 'null')
  assert.equal('accept-encoding' in upstreamHeaders({ 'accept-encoding': 'gzip' }, { kind: 'vite', path: '/' }), false)
})

test('another site gains nothing by going through us', async () => {
  // Next.js refuses, in development, what other sites ask of it: said as ours, it would answer them.
  const evil = { host: '127.0.0.1:48703', origin: 'https://evil.example', referer: 'https://evil.example/x' }
  assert.deepEqual(upstreamHeaders(evil, { kind: 'next', path: '/_next/webpack-hmr' }), evil)
  const heard = []
  const p = await pair((req, res) => res.end(), { kind: 'next', onUpgrade: (req, socket) => { heard.push(req.headers.origin); socket.destroy() } })
  const ask = async origin => {
    const ws = net.connect(p.port, '127.0.0.1')
    ws.on('error', () => {})
    ws.write(`GET /_next/webpack-hmr HTTP/1.1\r\nHost: 127.0.0.1:${p.port}\r\nOrigin: ${origin}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`)
    await once(ws, 'close')
  }
  try {
    for (const origin of ['https://evil.example', `http://127.0.0.1:${p.port + 1}`, 'null', p.url]) await ask(origin)
    assert.deepEqual(heard, [`http://localhost:${p.port}`], 'only the page we serve opens one')
  } finally { p.close() }
})

test("the phone's cookie never reaches the dev server", async () => {
  const got = []
  const p = await pair((req, res) => { got.push(req.headers.cookie); res.end() }, { onUpgrade: (req, socket) => { got.push(req.headers.cookie); socket.destroy() } })
  try {
    await get(p.url + '/a', { cookie: `a=1; ${DOOR_COOKIE}=secret; b=2` })
    await get(p.url + '/a', { cookie: `${DOOR_COOKIE}=secret` })
    await get(p.url + '/a', { cookie: `not-${DOOR_COOKIE}=1` })
    const ws = net.connect(p.port, '127.0.0.1')
    ws.on('error', () => {})
    ws.write(`GET /hmr HTTP/1.1\r\nHost: x\r\nCookie: ${DOOR_COOKIE}=secret; a=1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`)
    await once(ws, 'close')
    assert.deepEqual(got, ['a=1; b=2', undefined, `not-${DOOR_COOKIE}=1`, 'a=1'])
  } finally { p.close() }
})

test('a site in a subfolder opens at its folder', async () => {
  const p = await pair((req, res) => res.writeHead(200, { 'content-type': 'text/plain' }).end(req.url), { home: '/taller' })
  try {
    const r = await get(p.url + '/')
    assert.deepEqual([r.status, r.headers.location], [302, '/taller'])
    assert.equal((await get(p.url + '/?ver=1')).headers.location, '/taller?ver=1')
    assert.equal((await get(p.url + '/otra')).body, '/otra')
    assert.equal((await post(p.url + '/', 'x')).body, '/', 'only pages are sent on')
  } finally { p.close() }
})

test('streamed html is not held back', async () => {
  const first = '<!DOCTYPE html><html lang="es"><head><title>Revisión</title>'
  const rest = '</head><body><p>Bicis de niño</p></body></html>'
  const cut = Buffer.from(first).indexOf(0xc3) + 1 // in the middle of the «ó»
  const p = await pair((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.write(Buffer.from(first).subarray(0, 20))
    res.write(Buffer.from(first).subarray(20, cut))
    setTimeout(() => res.end(Buffer.concat([Buffer.from(first).subarray(cut), Buffer.from(rest)])), 800)
  })
  try {
    const started = Date.now()
    const { body, at } = await new Promise((resolve, reject) => http.get(p.url + '/', res => {
      const chunks = []
      let at = 0
      res.on('data', c => { chunks.push(c); if (!at && Buffer.concat(chunks).includes('/__lvd/page.js')) at = Date.now() - started })
      res.on('end', () => resolve({ body: Buffer.concat(chunks).toString(), at }))
    }).on('error', reject))
    assert.ok(at > 0 && at < 500, `our script took ${at} ms`)
    assert.equal(body.replace(/<script type="module" src="\/__lvd\/page\.js[^>]*><\/script>/, ''), first + rest)
    assert.match(body, /<head><script type="module" src="\/__lvd\/page\.js/)
  } finally { p.close() }
})

test('html without a head, long or short, still gets the script once', async () => {
  const long = '<html><body>' + 'x'.repeat(100_000)
  const p = await pair((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); const body = req.url === '/long' ? long : '<p>hola</p>'; res.write(body.slice(0, 5)); setTimeout(() => res.end(body.slice(5)), 20) })
  try {
    for (const [path, body] of [['/long', long], ['/short', '<p>hola</p>']]) {
      const got = (await get(p.url + path)).body
      assert.equal(got.split('/__lvd/page.js').length, 2, path)
      assert.equal(got.replace(/<script type="module" src="\/__lvd[^>]*><\/script>/, ''), body, path)
    }
  } finally { p.close() }
})

test('a dev server on [::1] is reached', async () => {
  const p = await pair((req, res) => res.writeHead(200, { 'content-type': 'text/plain' }).end('v6'), { host: '::1', onUpgrade: (req, socket) => { socket.write('HTTP/1.1 101 Switching Protocols\r\n\r\n') } })
  try {
    assert.equal((await get(p.url + '/')).body, 'v6')
    const ws = net.connect(p.port, '127.0.0.1')
    ws.write('GET /hmr HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    assert.match(await readUntil(ws, '\r\n\r\n'), /101/)
    ws.destroy()
  } finally { p.close() }
})

test('the page is told how the server answered, and that nobody reloads it', async () => {
  const handler = (req, res) => res.writeHead(req.url === '/mal' ? 500 : 200, { 'content-type': 'text/html' }).end('<head></head>')
  const tag = async (p, path) => /page\.js\?([^"]*)"/.exec((await get(p.url + path)).body)[1]
  const [astro, generic] = await Promise.all([pair(handler, { kind: 'astro' }), pair(handler, { kind: 'generic' })])
  try {
    assert.equal(await tag(astro, '/mal'), 'mode=dev&status=500')
    assert.equal(await tag(astro, '/'), 'mode=dev')
    assert.equal(await tag(generic, '/'), 'mode=dev&reload=1')
  } finally { astro.close(); generic.close() }
})

test('a page that is left closes its request, and that is no sign of a dead server', async () => {
  let gone, down = 0
  const left = new Promise(resolve => { gone = resolve })
  const p = await pair((req, res) => { req.socket.on('close', gone); if (req.url === '/stream') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: 1\n\n') } }, { onDown: () => { down += 1 } })
  try {
    for (const path of ['/stream', '/never']) {
      const req = http.get(p.url + path)
      req.on('error', () => {})
      await new Promise(r => setTimeout(r, 60))
      req.destroy()
      await left
    }
    await new Promise(r => setTimeout(r, 60))
    assert.equal(down, 0)
  } finally { p.close() }
})
