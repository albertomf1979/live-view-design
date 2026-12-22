// Reverse proxy to the project's dev server: HTML gets the page script, everything else passes untouched,
// and WebSocket upgrades are piped through so the dev server's hot reload keeps working.
import http from 'node:http'
import net from 'node:net'
import { API_PREFIX, DOOR_COOKIE } from '../shared/rules.mjs'
import { t } from '../shared/strings.mjs'
import { injectScript, isShot, statusPage } from './inject.mjs'

const HOP = new Set(['content-length', 'transfer-encoding', 'etag', 'connection', 'keep-alive'])
const HEAD_WITHIN = 64 * 1024 // a streamed page that has not opened its <head> by here does not have one
const NEXT_OWN = /^[^?]*\/(?:_next\/|__nextjs)/

/** Whether an Origin or a Referer is the page we serve: the same name and port that the request was made to. */
function isOurs(from, host) {
  try { return new URL(from).host === host } catch { return false }
}

/**
 * What the dev server is asked with: the same as the browser said, except three things. Bodies come uncompressed, so a
 * page can be edited. The cookie of the phone's door stays here. And what Next.js asks for itself, from the page we
 * serve, says it comes from localhost, the one origin that it accepts in development whatever its configuration: another
 * site's requests keep theirs, so Next refuses them, and so do the page's own, or a form would not agree with its Host.
 */
export function upstreamHeaders(headers, { kind, path }) {
  const out = { ...headers }
  delete out['accept-encoding']
  if (out.cookie !== undefined) {
    out.cookie = out.cookie.split(/;\s*/).filter(pair => pair && !pair.startsWith(`${DOOR_COOKIE}=`)).join('; ')
    if (!out.cookie) delete out.cookie
  }
  if (kind === 'next' && NEXT_OWN.test(path)) {
    for (const name of ['origin', 'referer']) if (isOurs(out[name], headers.host)) out[name] = out[name].replace(/^(https?:\/\/)(?:\[[^\]]*\]|[^/:]*)/, '$1localhost')
  }
  return out
}

const REWRITTEN = new Set(['cookie', 'origin', 'referer'])
const hostOf = url => url.hostname.replace(/^\[|\]$/g, '') // sockets want ::1 without its brackets

/** A page that forbids being framed still shows in the console: only that rule goes, the rest of its policy stays. */
function framable(headers) {
  const out = {}
  for (const [k, v] of Object.entries(headers)) {
    if (HOP.has(k) || k === 'x-frame-options') continue
    if (k !== 'content-security-policy') { out[k] = v; continue }
    const kept = [v].flat().map(policy => policy.split(';').filter(d => !/^\s*frame-ancestors\b/i.test(d)).join(';')).filter(policy => policy.trim())
    if (kept.length) out[k] = kept
  }
  return out
}

function sendPage(res, status, lang, key, refreshSeconds) {
  if (res.headersSent) return res.destroy()
  const body = statusPage({ lang, text: t(lang, key), mode: 'dev', refreshSeconds })
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

/**
 * A page that comes in pieces (Next.js and Astro stream theirs) goes on as it comes: it is held only until its <head>
 * opens, where our script goes. Bytes are read as latin1, so a letter cut in two between pieces is put back whole.
 */
function streamPage(up, res, told) {
  let held = []
  const release = () => {
    res.write(injectScript(Buffer.concat(held).toString('latin1'), 'dev', told), 'latin1')
    held = null
  }
  up.on('data', chunk => {
    if (held === null) { if (!res.write(chunk)) { up.pause(); res.once('drain', () => up.resume()) }; return }
    held.push(chunk)
    const soFar = Buffer.concat(held).toString('latin1')
    if (/<head(\s[^>]*)?>/i.test(soFar) || soFar.length > HEAD_WITHIN) release()
  })
  up.on('end', () => {
    if (held !== null) release()
    res.end()
  })
}

/** Reaches the dev server on behalf of the browser. `close()` cuts the WebSockets: no server counts them as its own. */
export function createProxy({ target, home = () => '/', kind = 'vite', lang, onDown = () => {} }) {
  const open = new Set() // what ends each WebSocket under way
  function handle(req, res) {
    const base = target()
    if (!base) return sendPage(res, 503, lang(), 'page.starting', 1)
    // The site of a project with a `base` lives in a folder, and at `/` its server only says so.
    const [path, query] = (req.url ?? '/').split('?')
    if (path === '/' && home() !== '/' && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(302, { location: home() + (query ? `?${query}` : ''), 'cache-control': 'no-store', 'content-length': 0 })
      return res.end()
    }
    const url = new URL(base)
    let left = false
    const headers = upstreamHeaders(req.headers, { kind, path: req.url ?? '/' })
    const upstream = http.request({ host: hostOf(url), port: url.port, method: req.method, path: req.url, headers, agent: false }, up => {
      const type = String(up.headers['content-type'] ?? '')
      const status = up.statusCode ?? 502
      up.on('error', () => res.destroy())
      // Not a page, or one that cannot be edited: without a body, or compressed even though nobody asked for it.
      if (!type.includes('text/html') || req.method === 'HEAD' || up.headers['content-encoding']) {
        res.writeHead(status, up.headers)
        return up.pipe(res)
      }
      const told = { status: status >= 500 ? status : 0, reload: kind === 'generic' }
      if (up.headers['content-length'] === undefined && !isShot(req)) {
        res.writeHead(status, framable(up.headers))
        return streamPage(up, res, told)
      }
      const chunks = []
      up.on('data', c => chunks.push(c))
      up.on('end', () => {
        const page = Buffer.concat(chunks)
        const body = isShot(req) ? page : Buffer.from(injectScript(page.toString('utf8'), 'dev', told))
        const out = framable(up.headers)
        out['content-length'] = body.length
        res.writeHead(status, out)
        res.end(body)
      })
    })
    res.on('close', () => { left = true; upstream.destroy() }) // whoever asked is gone: a stream would stay open for nobody
    upstream.on('error', () => {
      if (left) return
      onDown()
      sendPage(res, 502, lang(), 'page.devDown', 2)
    })
    req.pipe(upstream)
  }

  function upgrade(req, socket, head) {
    const base = target()
    if (!base || (req.url ?? '').startsWith(API_PREFIX)) return socket.destroy()
    // A browser lets any site open a WebSocket to this computer, and the dev server's tells what is in the project.
    if (req.headers.origin && !isOurs(req.headers.origin, req.headers.host)) return socket.destroy()
    const url = new URL(base)
    const kept = upstreamHeaders(req.headers, { kind, path: req.url ?? '/' })
    const up = net.connect(Number(url.port), hostOf(url), () => {
      let lines = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i].toLowerCase()
        if (name in kept) lines += `${req.rawHeaders[i]}: ${REWRITTEN.has(name) ? kept[name] : req.rawHeaders[i + 1]}\r\n`
      }
      up.write(lines + '\r\n')
      if (head?.length) up.write(head)
      up.pipe(socket)
      socket.pipe(up)
    })
    const close = () => { open.delete(close); up.destroy(); socket.destroy() }
    open.add(close)
    up.on('error', close)
    socket.on('error', close)
    // HTTP server sockets allow half-open connections: when either side ends, close both.
    for (const side of [up, socket]) {
      side.on('end', close)
      side.on('close', close)
    }
  }

  return { handle, upgrade, close: () => open.forEach(end => end()) }
}
