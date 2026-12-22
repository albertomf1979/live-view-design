// Entry point of the per-project local server: one per project, started detached by the launcher,
// it serves the live view (static files or a proxy to the dev server), the change events and the API on one port, and the
// console on another, so the designed page's scripts and the person's key never share an origin.
import http from 'node:http'
import { randomBytes } from 'node:crypto'
import { readFile, rm, stat, rename, appendFile, mkdir } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { spawn, execFileSync } from 'node:child_process'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { API_PREFIX, basePort, consoleBasePort, dataHome, isVisualFile, localeFromEnv, normalizePath, pickLang, projectId, TOKEN_HEADER } from '../shared/rules.mjs'
import { paths, readJson, writeJsonAtomic, listenOnStablePort, acquireInstanceLock } from './home.mjs'
import { detectProject } from './detect.mjs'
import { createStaticHandler, MIME, OWN_HEADERS } from './static.mjs'
import { Hub } from './hub.mjs'
import { Overlay } from './overlay.mjs'
import { watchProject } from './watch.mjs'
import { createProxy } from './proxy.mjs'
import { Door, localNetwork } from './door.mjs'
import { startDevServer, freePort } from './devserver.mjs'
import { findRunning, isTaken } from './running.mjs'
import { SessionTracker } from './session.mjs'
import { createApi, checkHost } from './api.mjs'
import { ControlBox } from './control.mjs'
import { CheckpointStore } from './checkpoints.mjs'
import { createCapturer, findBrowser } from './capture.mjs'
import { createHistory } from './history.mjs'

const PLUGIN_ROOT = fileURLToPath(new URL('..', import.meta.url))
const SHARED = { '/shared/rules.mjs': 'shared/rules.mjs', '/shared/strings.mjs': 'shared/strings.mjs' }
const BOX_HOLDER = { '/box-frame.mjs': 'client/box-frame.mjs', '/pick-logic.mjs': 'client/pick-logic.mjs' } // the view and the console both open the box
// The only plugin files ever served, under /__lvd/, each on its own port.
const ASSETS = {
  view: {
    '/page.js': 'client/page.js',
    '/page-logic.mjs': 'client/page-logic.mjs',
    '/morph.mjs': 'client/morph.mjs',
    '/pick.js': 'client/pick.js',
    ...BOX_HOLDER,
    '/dev-errors.js': 'client/dev-errors.js',
    ...SHARED,
  },
  console: {
    '/': 'client/console.html',
    '/console.js': 'client/console.js',
    '/console-logic.mjs': 'client/console-logic.mjs',
    '/live-site.mjs': 'client/live-site.mjs',
    '/gallery.mjs': 'client/gallery.mjs',
    '/open': 'client/open.html',
    '/open.js': 'client/open.js',
    '/key.mjs': 'client/key.mjs',
    '/act.mjs': 'client/act.mjs',
    '/box': 'client/box.html',
    '/box.js': 'client/box.js',
    '/look.css': 'client/look.css',
    ...BOX_HOLDER,
    ...SHARED,
  },
}
/** Tried with a real project of its kind. A generic one can be anything that has a dev script. */
const isVerified = kind => kind !== 'generic'
const LOG_MAX_BYTES = 1024 * 1024

/** Opens a URL in the system browser. Never throws. */
export function openSystemBrowser(url) {
  try {
    const [cmd, args] =
      process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]]
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true })
    child.on('error', () => {})
    child.unref()
  } catch {}
}

function createLogger(file) {
  let chain = Promise.resolve()
  return line => {
    const text = `${new Date().toISOString()} ${line}\n`
    chain = chain
      .then(async () => {
        await mkdir(dirname(file), { recursive: true })
        const size = (await stat(file).catch(() => null))?.size ?? 0
        if (size > LOG_MAX_BYTES) await rename(file, `${file}.1`).catch(() => {})
        await appendFile(file, text)
      })
      .catch(() => {})
    return chain
  }
}

/** Is the process holding the lock this project's live server? Its server.json names that pid and answers health. */
async function serving(serverFile, pid) {
  const rec = await readJson(serverFile)
  if (!rec || rec.pid !== pid) return false
  try {
    const res = await fetch(`http://127.0.0.1:${rec.port}${API_PREFIX}/api/health`, { headers: { [TOKEN_HEADER]: String(rec.token) }, signal: AbortSignal.timeout(1000) })
    return (await res.json())?.ok === true
  } catch {
    return false
  }
}

/** macOS's own language preference ("es_ES"): what the desktop app's processes have when LANG arrives empty. */
function readAppleLocale() {
  try {
    return execFileSync('defaults', ['read', '-g', 'AppleLocale'], { encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || undefined
  } catch {
    return undefined
  }
}

/** The person's locale: the environment's, then macOS's preference (Intl alone says en-US when LANG is empty). */
export function systemLocale(env = process.env, platform = process.platform, appleLocale = readAppleLocale) {
  return localeFromEnv(env) ?? (platform === 'darwin' ? appleLocale() : undefined) ?? Intl.DateTimeFormat().resolvedOptions().locale
}

/** The last 50 checkpoints or 500 MB, unless the project's project.json says otherwise. */
function retention(own) {
  const positive = v => (Number.isFinite(v) && v > 0 ? v : undefined)
  const megabytes = positive(own?.megabytes)
  return { max: positive(own?.max), maxBytes: megabytes && megabytes * 1024 * 1024 }
}

/** Starts the server for one project; null when another instance already serves it. */
export async function startServer({ root, home = dataHome(process.env), version, idleMs = 7_200_000, idleCheckMs = 60_000, openBrowser = openSystemBrowser, lang, capturer, running: alreadyRunning = findRunning, network = localNetwork, doorCheckMs = 30_000, comeBackMs = 10_000, onExit = () => {} }) {
  root = normalizePath(root)
  const id = projectId(root)
  const p = paths(home, id)
  if (!(await acquireInstanceLock(p.lock, { ownerServes: pid => serving(p.server, pid) }))) return null
  try {
    return await run()
  } catch (err) {
    await rm(p.lock, { force: true })
    throw err
  }

  async function run() {
    const log = createLogger(p.log)
    const info = await detectProject(root)
    const hub = new Hub()
    const tracker = new SessionTracker({ file: p.session, lang: lang ?? pickLang(undefined, systemLocale()) })
    await tracker.load()
    const currentLang = () => tracker.lang
    const token = randomBytes(16).toString('hex')
    const consoleKey = randomBytes(16).toString('hex') // the console's own key, in its link from /live
    const control = new ControlBox()

    const before = (await readJson(p.project)) ?? {}
    const store = new CheckpointStore({ root, dir: join(p.dir, 'checkpoints'), ...retention(before.checkpoints) })
    await store.load()
    const history = createHistory({
      store,
      capturer: capturer ?? createCapturer({ browser: findBrowser(), profileDir: join(p.dir, 'browser'), log }),
      url: () => url,
      page: () => hub.page,
      ready: () => mode === 'static' || dev.state === 'ready',
      busy: () => control.working.some(sessionId => tracker.isAlive(sessionId)), // in any session of this folder
      changed: () => {
        hub.broadcast({ type: 'checkpoints' })
        control.queue({ kind: 'checkpoints' })
      },
      restored: what => control.queue({ kind: 'restored', restored: what }),
      log,
    })
    // What is there before Claude's next turn, so that turn can be undone too.
    const startingPoint = () => void history.make({ reason: 'start' }).catch(err => log(`starting point: ${err?.stack ?? err}`))

    const warnings = []
    const dev = { state: 'none' }
    let mode = 'static'
    let ownedDev = null
    let staticHandler = null
    let stopWatch = null
    let closed = false
    let closing = null
    let port = 0
    let url = ''
    let consolePort = 0
    let consoleUrl = ''
    // The addresses of the door each request came in by: this computer's, or the one of the local network.
    const here = () => ({ view: url, console: `http://127.0.0.1:${consolePort}` })
    const fromPhone = new WeakMap() // each connection of the local network → that door
    const originOf = req => {
      const at = fromPhone.get(req.socket)
      return at ? { view: `http://${at.address}:${at.view}`, console: `http://${at.address}:${at.console}`, phone: true, here: url } : here()
    }

    const getStatus = (at = here()) => ({
      project: { root, id, kind: info.kind, verified: isVerified(info.kind) },
      view: { url: `${at.view}/`, page: hub.page, consoleUrl: `${at.console}${API_PREFIX}/` },
      dev: { ...dev },
      warnings: warnings.map(w => ({ ...w })),
      session: tracker.snapshot(),
      views: hub.size,
      lang: tracker.lang,
      partials: overlay.partials(),
      live: overlay.active(),
      control: { ...control.snapshot(), listening: control.listening },
      shots: history.shots ? 'ready' : 'no-browser',
      mobile: { open: door.state.open }, // and nothing else: any script of the page can read this
      version,
    })
    const announce = () => hub.broadcast(at => ({ type: 'status', status: getStatus(at) }))
    const door = new Door({
      listen: listenToPhones, consoleKey, network,
      onChange: () => {
        log(`phone access: ${door.state.open ? `open, ${door.state.phones} looking` : `closed (${door.state.closed})`}`)
        control.queue({ kind: 'mobile' })
        announce()
      },
    })
    const overlay = new Overlay({ root, dir: p.dir, hub, lang: currentLang, onChange: () => announce() })
    await overlay.load()

    const proxy = createProxy({ target: () => (dev.state === 'ready' ? dev.url : null), home: () => dev.home ?? '/', kind: info.kind, lang: currentLang, onDown: devGone })
    const api = createApi({
      token, consoleKey, originOf, door, control, history, tracker, hub, overlay, version, root, getStatus,
      actions: {
        // The view is opened through the console's /open, which keeps the key there and goes on to the page.
        openBrowser: async ({ go, at }) => {
          if (process.env.LVD_NO_BROWSER === '1') return false
          openBrowser(`${consoleUrl}${go === 'console' ? '' : 'open'}#k=${consoleKey}${at ? `&go=${at}` : ''}`)
          return true
        },
        sessionStarted: startingPoint,
        sessionEnded: () => (tracker.isConnected ? undefined : sessionGone()),
        stop: () => close(),
      },
    })

    async function sessionGone() {
      await Promise.all([door.close('session'), overlay.cutAll()])
    }

    function useStatic() {
      mode = 'static'
      staticHandler ??= createStaticHandler(root, { lang: currentLang })
      watchDisk()
    }

    /** In dev mode only what is seen counts: a generic server says nothing of what changed. */
    function watchDisk() {
      stopWatch ??= watchProject(root, path => { if (mode === 'static' || isVisualFile(path)) hub.broadcast({ type: 'changed', path }) })
    }

    function devFailed(message) {
      if (closed) return
      const detail = String(message).split('\n').slice(-15).join('\n')
      Object.assign(dev, { state: 'failed', error: detail })
      warnings.push({ code: 'dev-failed', detail })
      log(`dev failed: ${detail}`)
      useStatic()
      announce()
    }

    // A reused dev server lives in someone else's shell (Claude's, which ends with the session): when it goes away,
    // look for one again, or start our own, so the view outlives the session.
    let rebooting = false
    function devGone() {
      if (closed || rebooting || dev.state !== 'ready' || dev.owned) return
      rebooting = true
      log(`reused dev server at ${dev.url} is gone: looking again`)
      bootDev({ waitMs: comeBackMs }).finally(() => { rebooting = false })
    }

    /** `waitMs`: how long the person has to start theirs again. Next.js lets only one run in a folder: ours would be in the way. */
    async function bootDev({ waitMs = 0 } = {}) {
      dev.state = 'starting'
      const until = Date.now() + waitMs
      try {
        let running = await alreadyRunning(root, info)
        while (!running && !closed && Date.now() < until) {
          await new Promise(resolve => setTimeout(resolve, 500))
          running = await alreadyRunning(root, info)
        }
        if (closed) return
        if (running) {
          Object.assign(dev, { state: 'ready', ...running, owned: false })
          log(`dev reused at ${running.url}${running.home}`)
          return announce()
        }
        // With its port taken by another project, what launch.json runs would find that one there: the project's own script.
        const how = info.launch && (await isTaken(root, info.launch.port)) ? { ...info, launch: null } : info
        const devPort = how.launch?.port ?? (await freePort())
        const started = await startDevServer(root, how, devPort, { onLine: line => log(`dev: ${line}`) })
        if (closed) return started.stop()
        ownedDev = started
        started.child.on('exit', code => { if (!closed) devFailed(`dev server exited (${code})`) })
        Object.assign(dev, { state: 'ready', url: started.url, home: started.home, owned: true })
        log(`dev started at ${started.url}${started.home}`)
        announce()
      } catch (err) {
        devFailed(err?.message ?? err)
      }
    }

    async function serveAsset(sub, req, res, surface) {
      const file = Object.hasOwn(ASSETS[surface], sub) ? ASSETS[surface][sub] : null
      if (!file || (req.method !== 'GET' && req.method !== 'HEAD')) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        return res.end('Not found')
      }
      const body = await readFile(join(PLUGIN_ROOT, file))
      const type = MIME[extname(file)]
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'content-length': body.length })
      res.end(req.method === 'HEAD' ? undefined : body)
    }

    /** Said to us by our name, the one of the door it came in by. */
    function named(req, surface) {
      const at = fromPhone.get(req.socket)
      return checkHost(req, at ? at[surface] : surface === 'console' ? consolePort : port, at?.address)
    }
    const allowed = req => !fromPhone.has(req.socket) || door.allows(req)

    async function route(req, res, surface) {
      if (!named(req, surface)) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
        return res.end('Forbidden')
      }
      if (surface === 'console' && fromPhone.has(req.socket) && door.enter(req, res)) return
      if (!allowed(req)) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        return res.end('Not found')
      }
      const at = originOf(req)
      const path = (req.url ?? '/').split('?')[0]
      const own = path === API_PREFIX || path.startsWith(`${API_PREFIX}/`)
      if (own && req.headers['sec-fetch-site'] === 'cross-site') {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
        return res.end('Forbidden')
      }
      if (own || surface === 'console' || mode !== 'dev') for (const [k, v] of Object.entries(OWN_HEADERS)) res.setHeader(k, v)
      // Nobody frames the console, or a page could hide it under its own buttons; the comment box, the view and the console.
      if (surface === 'console') res.setHeader('content-security-policy', `frame-ancestors ${path === `${API_PREFIX}/box` ? `'self' ${at.view}` : "'none'"}`)
      if (await api(req, res, surface)) return
      if (path === `${API_PREFIX}/events`) return hub.attach(req, res, { at, view: surface === 'view' && !(req.url ?? '').includes('console=1') })
      if (own && surface === 'view' && (path === API_PREFIX || path === `${API_PREFIX}/`)) {
        res.writeHead(302, { location: `${at.console}${API_PREFIX}/`, 'cache-control': 'no-store' }) // where the console used to be
        return res.end()
      }
      if (own) return serveAsset(path.slice(API_PREFIX.length) || '/', req, res, surface)
      if (surface === 'console') {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        return res.end('Not found')
      }
      if (mode === 'dev') return proxy.handle(req, res)
      return staticHandler(req, res)
    }

    const listener = surface => (req, res) => {
      route(req, res, surface).catch(err => {
        log(`error ${surface} ${req.method} ${(req.url ?? '').replace(/^\/m\/.*/, '/m/…')}: ${err?.stack ?? err}`)
        if (!res.headersSent) res.writeHead(500)
        res.end()
      })
    }
    const server = http.createServer(listener('view'))
    const consoleServer = http.createServer(listener('console'))
    const upgrade = (req, socket, head) => {
      if (mode !== 'dev' || !named(req, 'view') || !allowed(req)) return socket.destroy()
      proxy.upgrade(req, socket, head)
    }
    server.on('upgrade', upgrade)

    /** The same two servers, on this computer's address of the local network, and with the same ports if they are free. */
    async function listenToPhones(address) {
      const at = { address, view: 0, console: 0 }
      const open = new Set()
      const servers = ['view', 'console'].map(surface => http.createServer(listener(surface)).on('connection', socket => {
        fromPhone.set(socket, at)
        open.add(socket)
        socket.on('close', () => open.delete(socket))
      }))
      servers[0].on('upgrade', upgrade)
      const close = async () => {
        const closed = servers.map(s => new Promise(resolve => s.close(() => resolve())))
        for (const socket of open) socket.destroy() // the events, and the hot reload's too
        await Promise.all(closed)
      }
      try {
        at.view = await listenOnStablePort(servers[0], port, { address })
        at.console = await listenOnStablePort(servers[1], consolePort, { address })
      } catch (err) {
        log(`phone access: ${err?.message ?? err}`)
        await close()
        throw err
      }
      return { view: at.view, console: at.console, close }
    }

    port = await listenOnStablePort(server, Number.isInteger(before.port) ? before.port : basePort(id))
    url = `http://127.0.0.1:${port}`
    try {
      consolePort = await listenOnStablePort(consoleServer, Number.isInteger(before.consolePort) ? before.consolePort : consoleBasePort(id))
    } catch (err) {
      server.close()
      throw err
    }
    consoleUrl = `${here().console}${API_PREFIX}/`
    await writeJsonAtomic(p.project, { root, ...((await readJson(p.project)) ?? {}), port, consolePort })
    await writeJsonAtomic(p.server, { pid: process.pid, port, consolePort, url, token, consoleKey, root, id, version, startedAt: Date.now() }, 0o600)
    log(`listening on ${url} (console: ${consolePort}) for ${root} (${info.kind})`)

    if (info.kind === 'static') useStatic()
    else if (!info.hasDeps) {
      warnings.push({ code: 'missing-deps' })
      useStatic()
    } else {
      mode = 'dev'
      if (info.kind === 'generic') watchDisk()
      if (!isVerified(info.kind)) warnings.push({ code: 'kind-unverified', detail: info.kind })
      bootDev()
    }
    startingPoint()

    // With no session and nothing open for idleMs, the server goes away by itself.
    let idleSince = null
    const idleTimer = setInterval(() => {
      if (tracker.isConnected || hub.total > 0) {
        idleSince = null
        return
      }
      idleSince ??= Date.now()
      if (Date.now() - idleSince >= idleMs) {
        log('idle: shutting down')
        close()
      }
    }, idleCheckMs)
    idleTimer.unref()

    // The phone's door closes by itself, and what a Claude that is gone was writing is left half-written.
    // After a sleep, the session needs a moment before it speaks again; one that listens for the console is there already.
    let missed = false
    const doorTimer = setInterval(() => {
      door.tick()
      if (tracker.isConnected || control.listening) missed = false
      else if (missed) sessionGone()
      else missed = true
    }, doorCheckMs)
    doorTimer.unref()

    function close() {
      closing ??= (async () => {
        closed = true
        clearInterval(idleTimer)
        clearInterval(doorTimer)
        await door.close('stop')
        stopWatch?.()
        await overlay.close()
        await history.close() // first: Claude hears of a restore that was under way
        control.close()
        hub.closeAll()
        await ownedDev?.stop() // never a reused dev server
        proxy.close()
        await Promise.all([server, consoleServer].map(s => new Promise(resolve => {
          s.close(() => resolve())
          s.closeAllConnections()
        })))
        await tracker.flush()
        if ((await readJson(p.server))?.token === token) await rm(p.server, { force: true })
        await rm(p.lock, { force: true })
        await log('closed')
        onExit()
      })()
      return closing
    }

    return { port, url, close }
  }
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

if (isMain) {
  const at = process.argv.indexOf('--root')
  const root = at === -1 ? null : process.argv[at + 1]
  if (!root) process.exit(2)
  const manifest = JSON.parse(await readFile(join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8'))
  const idle = Number(process.env.LVD_IDLE_MS)
  const server = await startServer({ root, version: manifest.version, idleMs: idle > 0 ? idle : undefined, onExit: () => process.exit(0) })
  if (!server) process.exit(0)
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close())
}
