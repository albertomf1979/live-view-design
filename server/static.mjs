// Static file server for plain HTML projects and artefacts, with the page script injected and strict path safety.
import { createReadStream } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { pipeline } from 'node:stream'
import { resolve, join, extname, relative, sep } from 'node:path'
import { isInside } from '../shared/rules.mjs'
import { t } from '../shared/strings.mjs'
import { injectScript, isShot, statusPage } from './inject.mjs'

export const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.pdf': 'application/pdf',
}

// Never sniffed into a script, never loadable by another site's page (a malicious page can guess the port).
export const OWN_HEADERS = Object.freeze({ 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin' })

/** A path with a segment that starts with a dot (.env, .git/, .ssh/): never served, as Vite's fs.deny does. */
const hidden = rel => rel.split(/[\\/]/).some(seg => seg.startsWith('.') && seg !== '.' && seg !== '..')

function send(res, status, headers, body, isHead) {
  res.writeHead(status, { 'cache-control': 'no-store', ...OWN_HEADERS, ...headers })
  res.end(isHead ? undefined : body)
}

const STREAMED = 1024 * 1024 // past this a file goes in pieces; under it, whole, so one being rewritten is never sent cut

/** The part of a file that was asked for (`bytes=0-1`): null for all of it, false when the file does not reach there. */
function partOf(range, size) {
  const [, first, last] = /^bytes=(\d*)-(\d*)$/.exec(range ?? '') ?? []
  if (!first && !last) return null
  const from = first ? Number(first) : Math.max(0, size - Number(last))
  const to = first && last ? Math.min(Number(last), size - 1) : size - 1
  return from <= to ? { from, to } : false
}

/** What is not a page. In parts when asked: a browser jumps around a video with them, and Safari plays none without. */
async function sendFile(req, res, file, size, type) {
  const isHead = req.method === 'HEAD'
  const headers = { 'content-type': type, 'accept-ranges': 'bytes' }
  const part = partOf(req.headers.range, size)
  if (part === false) return send(res, 416, { ...headers, 'content-range': `bytes */${size}` }, '', isHead)
  if (!part && size <= STREAMED) {
    const body = await readFile(file)
    return send(res, 200, { ...headers, 'content-length': body.length }, body, isHead)
  }
  const { from, to } = part ?? { from: 0, to: size - 1 }
  const said = { ...headers, 'content-length': to - from + 1, ...(part ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}) }
  if (isHead) return send(res, part ? 206 : 200, said, undefined, true)
  res.writeHead(part ? 206 : 200, { 'cache-control': 'no-store', ...OWN_HEADERS, ...said })
  pipeline(createReadStream(file, { start: from, end: to }), res, () => {}) // whoever asked may leave halfway: it closes both
}

export function createStaticHandler(root, { lang }) {
  let realRoot
  const notFound = (res, rel, isHead) =>
    send(res, 404, { 'content-type': MIME['.html'] }, statusPage({ lang: lang(), text: t(lang(), 'page.notFound', { path: rel }), mode: 'static' }), isHead)

  return async function handleStatic(req, res) {
    const isHead = req.method === 'HEAD'
    if (req.method !== 'GET' && !isHead) return send(res, 405, { allow: 'GET, HEAD' }, '', false)
    realRoot ??= await realpath(root)
    const rawPath = (req.url ?? '/').split('?')[0]
    let decoded
    try {
      decoded = decodeURIComponent(rawPath)
    } catch {
      return send(res, 400, {}, 'Bad request', isHead)
    }
    if (decoded.includes('\0')) return send(res, 400, {}, 'Bad request', isHead)

    const rel = decoded.replace(/^\/+/, '')
    if (hidden(rel)) return notFound(res, rel, isHead)
    const candidate = resolve(realRoot, '.' + (decoded.startsWith('/') ? decoded : '/' + decoded))
    if (!isInside(realRoot, candidate)) return notFound(res, rel, isHead)

    let real
    try {
      real = await realpath(candidate)
    } catch {
      return notFound(res, rel, isHead)
    }
    if (!isInside(realRoot, real) || hidden(relative(realRoot, real).split(sep).join('/'))) return notFound(res, rel, isHead)

    let file = real
    let info = await stat(real)
    if (info.isDirectory()) {
      if (!rawPath.endsWith('/')) return send(res, 301, { location: rawPath + '/' }, '', isHead)
      file = join(real, 'index.html')
      try {
        info = await stat(file)
      } catch {
        return notFound(res, rel + 'index.html', isHead)
      }
    }

    const ext = extname(file).toLowerCase()
    const type = MIME[ext] ?? 'application/octet-stream'
    if (ext !== '.html' && ext !== '.htm') return sendFile(req, res, file, info.size, type)
    let body = await readFile(file)
    if (!isShot(req)) body = Buffer.from(injectScript(body.toString('utf8'), 'static'))
    return send(res, 200, { 'content-type': type, 'content-length': body.length }, body, isHead)
  }
}
