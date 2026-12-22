// The local server's API under /__lvd/api/. Mutations need the token header: a custom header forces a CORS preflight,
// which nothing answers, so other web pages cannot call them. Reads carry no CORS headers, so other origins cannot read them.
import { timingSafeEqual } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { API_PREFIX, CONSOLE_HEADER, PROTOCOL, TOKEN_HEADER } from '../shared/rules.mjs'
import { cleanElement } from '../shared/element.mjs'
import { CONSOLE_KINDS, MAX_COMMENT } from './control.mjs'
import { qrMatrix, qrSvg, qrText } from './qr.mjs'

const BASE = `${API_PREFIX}/api/`
const MAX_BODY = 64 * 1024
const MAX_LIVE_BODY = 4 * 1024 * 1024 // a whole half-written file can be resent
const ENDS = new Set(['ok', 'failed', 'cut'])
const LISTED = 5 // the checkpoints /live checkpoints lists
const PANEL_ITEMS = 3 // the ones the chat's panel shows, with the picture of one of them
/** The session a request of the mod is of: two may be open on one folder. */
const sessionOf = body => (typeof body.sessionId === 'string' ? body.sessionId.slice(0, 200) : undefined)
const SHOT_TYPES = { full: 'image/webp', thumb: 'image/png' }

/** Only our own host names: defeats DNS rebinding (a foreign domain pointed at us). `address`: the phone's door's. */
export function checkHost(req, port, address) {
  const host = String(req.headers?.host ?? '').toLowerCase()
  if (address) return host === `${address}:${port}`
  return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`
}

function text(res, status, value) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-length': Buffer.byteLength(value) })
  res.end(value)
}

function json(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', c => {
      size += c.length
      if (size > limit) reject(new Error('too large'))
      else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function secretOk(req, header, secret) {
  const given = Buffer.from(String(req.headers[header] ?? ''))
  const want = Buffer.from(secret)
  return given.length === want.length && timingSafeEqual(given, want)
}

const keyOk = (req, consoleKey) => Boolean(consoleKey) && secretOk(req, CONSOLE_HEADER, consoleKey)

/**
 * What the person sends from the console: its own key, from the console's own origin, as JSON. Anything else
 * could be another web page or a script of the page being designed acting in the person's name. null once it has been refused.
 */
async function personBody(req, res, { consoleKey, originOf }) {
  const type = String(req.headers['content-type'] ?? '')
  if (!keyOk(req, consoleKey) || req.headers.origin !== originOf(req).console || !type.startsWith('application/json')) return json(res, 403, { error: 'forbidden' }), null
  try {
    const body = JSON.parse((await readBody(req)) || '{}')
    if (body && typeof body === 'object') return body
  } catch {}
  return json(res, 400, { error: 'bad json' }), null
}

/** The checkpoints as the console asks for them: reads with the key, and what changes something as any other action. */
async function consoleHistory(req, res, route, { history, ...who }) {
  const query = new URLSearchParams((req.url ?? '').split('?')[1] ?? '')
  if (req.method === 'GET') {
    if (!keyOk(req, who.consoleKey)) return json(res, 403, { error: 'forbidden' })
    if (route === 'GET checkpoints') return json(res, 200, { items: await history.list(), tooBig: history.tooBig, shots: history.shots })
    if (route === 'GET checkpoints/diff') {
      const diff = await history.diff(query.get('id'))
      return diff ? json(res, 200, diff) : json(res, 404, { error: 'not found' })
    }
    const kind = query.get('kind')
    const shot = Object.hasOwn(SHOT_TYPES, kind) ? await history.shot(query.get('id'), kind) : null
    if (!shot) return json(res, 404, { error: 'not found' })
    res.writeHead(200, { 'content-type': SHOT_TYPES[kind], 'cache-control': 'no-store', 'content-length': shot.length })
    return res.end(shot)
  }
  const body = await personBody(req, res, who)
  if (!body) return
  if (route === 'POST checkpoint') return json(res, 200, await history.make({ reason: 'manual' }))
  const { id, digest, folders } = body
  if (folders !== undefined && !(Array.isArray(folders) && folders.every(f => typeof f === 'string'))) return json(res, 400, { error: 'folders' })
  const { ok, ...done } = await history.restore({ id, digest, folders })
  return json(res, ok ? 200 : 409, done)
}

const HISTORY = new Set(['GET checkpoints', 'GET checkpoints/diff', 'GET checkpoints/shot', 'POST checkpoint', 'POST restore'])

/** The element a comment is about. Its file is a hint only if it is there: a framework may name one of another folder. */
async function pickedElement(raw, root) {
  const real = await realpath(root).catch(() => root) // a framework says where the project really is
  const element = cleanElement(raw, root)
  if (!element) return null
  const { file = cleanElement(raw, real)?.file, ...rest } = element
  const isThere = file && (await stat(join(root, file)).catch(() => null))?.isFile()
  return isThere ? { ...rest, file } : rest
}

async function consoleAction(req, res, { control, root, ...who }) {
  const body = await personBody(req, res, who)
  if (!body) return
  if (!CONSOLE_KINDS.has(body.kind)) return json(res, 400, { error: 'kind' })
  // Continue may take a comment along.
  const says = body.kind === 'comment' || body.kind === 'continue'
  const text = says && typeof body.text === 'string' ? body.text.trim().slice(0, MAX_COMMENT) : ''
  if (body.kind === 'comment' && !text) return json(res, 400, { error: 'text' })
  const element = text && body.element !== undefined ? await pickedElement(body.element, root) : undefined
  if (element === null) return json(res, 400, { error: 'element' })
  // Claude works in this computer: the phone's address is not for it, and asks for the phone's key.
  const { view, phone, here } = who.originOf(req)
  if (element && phone && element.url.startsWith(`${view}/`)) element.url = here + element.url.slice(view.length)
  const queued = control.queue({ kind: body.kind, text, element })
  return queued ? json(res, 202, queued) : json(res, 409, { error: 'not-connected' })
}

/**
 * The API of both ports. `surface` says which one was asked: the console's answers the status and what needs the person's
 * key, and nothing that takes the mod's token; the view's never answers what needs the key, even with it. `originOf` gives
 * the two addresses of the door a request came in by, with `phone` if it is the one of the local network and then `here`, the
 * address of the view in this computer.
 */
export function createApi({ token, consoleKey, originOf = () => ({}), door, control, history, tracker, hub, overlay, getStatus, actions, version, root }) {
  const announce = () => hub.broadcast(at => ({ type: 'status', status: getStatus(at) }))
  /** What the panel shows of the phone's door; its link, and the code that carries it, go to the mod and to nobody else. */
  const mobile = more => {
    const { link } = door
    if (!link) return { ...door.state, ...more }
    const code = qrMatrix(link)
    return { ...door.state, link, svg: qrSvg(code), text: qrText(code) }
  }

  return async function handleApi(req, res, surface) {
    const path = (req.url ?? '').split('?')[0]
    if (!path.startsWith(BASE)) return false
    const route = `${req.method} ${path.slice(BASE.length)}`

    if (route === 'GET status') return json(res, 200, getStatus(originOf(req))), true
    if (surface === 'console') {
      if (route === 'POST console' && control) return await consoleAction(req, res, { consoleKey, originOf, control, root }), true
      if (history && HISTORY.has(route)) return await consoleHistory(req, res, route, { consoleKey, originOf, history }), true
      return json(res, 404, { error: 'not found' }), true
    }
    if (route === 'POST console') return json(res, 404, { error: 'not found' }), true
    // Like status, a read with no CORS headers: the console links to it, and a link cannot carry the token.
    if (route === 'GET partial') {
      const wanted = new URLSearchParams((req.url ?? '').split('?')[1] ?? '').get('path')
      const half = wanted && overlay ? await overlay.readPartial(wanted) : null
      return (half === null ? json(res, 404, { error: 'not found' }) : text(res, 200, half)), true
    }
    if (originOf(req).phone) return json(res, 404, { error: 'not found' }), true // the mod is on this computer
    if (!secretOk(req, TOKEN_HEADER, token)) return json(res, 401, { error: 'token' }), true
    if (route === 'GET health') return json(res, 200, { ok: true, pid: process.pid, root, version, protocol: PROTOCOL }), true
    if (route === 'GET mobile' && door) return json(res, 200, mobile()), true
    if (route === 'GET checkpoints' && history) {
      const items = (await history.list()).slice(0, LISTED)
      const id = items.slice(0, PANEL_ITEMS).find(c => c.shot)?.id
      const png = id && (await history.shot(id, 'thumb'))
      return json(res, 200, { items, thumb: png ? { id, png: png.toString('base64') } : null, tooBig: history.tooBig, shots: history.shots }), true
    }
    if (req.method !== 'POST') return json(res, 404, { error: 'not found' }), true

    let body
    try {
      const raw = await readBody(req, route === 'POST live' ? MAX_LIVE_BODY : MAX_BODY)
      body = raw ? JSON.parse(raw) : {}
      if (!body || typeof body !== 'object') throw new Error('not an object')
    } catch {
      return json(res, 400, { error: 'bad json' }), true
    }

    switch (route) {
      case 'POST session': {
        const { event, reason, lang } = body
        const sessionId = sessionOf(body)
        if (event === 'start') {
          tracker.start(sessionId, lang)
          actions.sessionStarted?.()
        }
        else if (event === 'beat') tracker.beat(sessionId)
        else if (event === 'end') tracker.end(String(reason ?? 'other'), sessionId), control?.end(sessionId), await actions.sessionEnded?.()
        else if (event === 'turn-cut') tracker.turnCut(reason === 'error' ? 'error' : 'aborted')
        else return json(res, 400, { error: 'event' }), true
        announce()
        return json(res, 200, { ok: true }), true
      }
      case 'POST mobile': {
        if (!door || typeof body.on !== 'boolean') return json(res, door ? 400 : 404, { error: 'on' }), true
        const { reason } = (await (body.on ? door.open() : door.close('person'))) ?? {}
        return json(res, 200, mobile(reason && { reason })), true
      }
      case 'POST live': {
        if (!overlay) return json(res, 404, { error: 'not found' }), true
        const { resync } = overlay.update(body.deltas)
        for (const end of Array.isArray(body.ends) ? body.ends : []) {
          if (typeof end?.id === 'string' && ENDS.has(end.how)) await overlay.end(end.id, end.how)
        }
        return json(res, 200, { resync }), true
      }
      case 'POST saved': {
        if (typeof body.path !== 'string') return json(res, 400, { error: 'path' }), true
        tracker.fileSaved(body.path, body.ok === true)
        if (body.ok === true) await overlay?.clearPartial(body.path)
        announce()
        return json(res, 200, { ok: true }), true
      }
      case 'POST inbox': {
        if (!control) return json(res, 404, { error: 'not found' }), true
        const gone = new AbortController()
        res.on('close', () => { if (!res.writableFinished) gone.abort() })
        const actions = await control.take(gone.signal, sessionOf(body))
        if (gone.signal.aborted) return control.requeue(actions, sessionOf(body)), true
        return json(res, 200, { actions }), true
      }
      case 'POST hold': {
        if (!control) return json(res, 404, { error: 'not found' }), true
        const gone = new AbortController()
        res.on('close', () => { if (!res.writableFinished) gone.abort() })
        await control.hold(gone.signal)
        if (!gone.signal.aborted) json(res, 200, { ok: true })
        return true
      }
      case 'POST control': {
        if (!control) return json(res, 404, { error: 'not found' }), true
        control.report(body, sessionOf(body))
        announce()
        return json(res, 200, { ok: true }), true
      }
      case 'POST checkpoint': {
        // «start» and «before-restore» are the server's own.
        if (!history || (body.reason !== 'turn' && body.reason !== 'manual')) return json(res, 400, { error: 'reason' }), true
        return json(res, 200, await history.make({ reason: body.reason, summary: body.summary })), true
      }
      case 'POST open-browser': {
        // The view opens once; the console, asked for by name, always.
        const go = body.go === 'console' ? 'console' : 'view'
        if (go === 'view' && hub.size > 0) return json(res, 200, { opened: false }), true
        const at = typeof body.at === 'string' && /^[\w-]{1,64}$/.test(body.at) ? body.at : undefined
        return json(res, 200, { opened: await actions.openBrowser({ go, at }) }), true
      }
      case 'POST stop': {
        json(res, 200, { stopping: true })
        setImmediate(() => actions.stop())
        return true
      }
      default:
        return json(res, 404, { error: 'not found' }), true
    }
  }
}
