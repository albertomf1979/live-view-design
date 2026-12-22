// Finds the project's dev server when it is already open, and reads where it is and in which folder its site
// lives. Nobody else's server is ever taken: each way of finding one proves that it is this project's.
import { execFile } from 'node:child_process'
import { readFile, realpath, stat } from 'node:fs/promises'
import net from 'node:net'
import { join } from 'node:path'
import { isInside, normalizePath } from '../shared/rules.mjs'

const LOOPBACKS = ['127.0.0.1', '::1'] // `vite` and `astro dev` without --host listen only on the second one
const DEFAULT_PORTS = { vite: range(5173, 5180), sveltekit: range(5173, 5180), astro: range(4321, 4325) }
const LOCKS = { next: '.next/dev/lock', astro: '.astro/dev.json' } // where Next 16 and Astro 7 write their own port down
const FIRST_COMPILE_MS = 10_000

function range(a, b) {
  return Array.from({ length: b - a + 1 }, (_, i) => a + i)
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g
export const plain = text => String(text).replace(ANSI, '')

/** The port, and the folder of the site, in a line of a dev server's output; null when it says neither. */
export function parseLocal(line) {
  const text = plain(line)
  const url = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d+)(\/[^\s"'<>)\],]*)?/i.exec(text)
  if (url) return { port: Number(url[1]), home: url[2] ?? '/' }
  const words = /\b(?:on|at|en)\b.*?\b(?:port|puerto)[\s:]+(\d{2,5})\b/i.exec(text)
  return words ? { port: Number(words[1]), home: '/' } : null
}

const urlOf = (host, port) => `http://${host.includes(':') ? `[${host}]` : host}:${port}`

function accepts(host, port, timeoutMs = 500) {
  return new Promise(resolve => {
    const socket = net.connect({ host, port })
    const end = ok => { socket.destroy(); resolve(ok) }
    socket.setTimeout(timeoutMs, () => end(false))
    socket.once('connect', () => end(true))
    socket.once('error', () => end(false))
  })
}

/** Where this machine answers on a port, or null. It only knocks: a page asked for too early would be compiled twice. */
export async function reach(port) {
  for (const host of LOOPBACKS) if (await accepts(host, port)) return urlOf(host, port)
  return null
}

/**
 * What a server gives at `/`: whether it is a site, the folder it lives in, and how it answered (0: it did not). Astro,
 * Vite and SvelteKit with a `base` answer `/` with a 404 whose link is the address it shows. Any other 404 says nothing:
 * an API's error is a page too.
 */
export async function look(url, timeoutMs = FIRST_COMPILE_MS) {
  try {
    const res = await fetch(`${url}/`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual', headers: { accept: 'text/html' } })
    const html = /text\/html/i.test(res.headers.get('content-type') ?? '') || (res.status >= 300 && res.status < 400)
    if (res.status !== 404 || !html) {
      await res.body?.cancel()
      return { html, home: '/', status: res.status }
    }
    const way = /<a href="(\/[^"/][^"]*)">\s*([^<]*?)\s*<\/a>/.exec(await res.text())
    const leads = way !== null && way[1] === way[2]
    return { html: leads, home: leads ? way[1] : '/', status: 404 }
  } catch {
    return { html: false, home: '/', status: 0 }
  }
}

const get = (url, accept) => fetch(url, { signal: AbortSignal.timeout(FIRST_COMPILE_MS), headers: { accept } })

/**
 * Whether a server is the site of a project of this kind. An API, or a component explorer, may run from the same folder
 * and give html as well: of a framework, only what it alone gives will do.
 */
export async function isSite(url, seen, kind) {
  if (kind !== 'next' && !DEFAULT_PORTS[kind]) return seen.html
  if (!seen.status) return false
  try {
    if (kind === 'next') return (await (await get(`${url}/`, 'text/html')).text()).includes('/_next/')
    for (const base of new Set(['/', seen.home.replace(/\/?$/, '/')])) {
      const res = await get(`${url}${base}@vite/client`, '*/*')
      await res.body?.cancel()
      if (res.ok && /javascript/i.test(res.headers.get('content-type') ?? '')) return true
    }
  } catch {}
  return false
}

function run(cmd, args) {
  return new Promise(resolve => {
    execFile(cmd, args, { timeout: 3000, maxBuffer: 4 * 1024 * 1024 }, (_err, stdout) => resolve(String(stdout ?? ''))) // lsof exits 1 when a process hides something
  })
}

/** What listens on this machine, by process: macOS, and Linux with lsof. Nothing elsewhere. */
async function listeners() {
  if (process.platform === 'win32') return []
  const listening = []
  let pid = 0
  for (const line of (await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'])).split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1))
    const at = line[0] === 'n' ? /^n(.*):(\d+)$/.exec(line) : null
    if (at) listening.push({ pid, host: at[1].replace(/^\[|\]$/g, ''), port: Number(at[2]) })
  }
  return listening
}

/** The folder each of these processes runs in: pid → path. */
async function foldersOf(pids) {
  const folders = new Map()
  if (!pids.length) return folders
  let pid = 0
  for (const line of (await run('lsof', ['-a', '-d', 'cwd', '-p', [...new Set(pids)].join(','), '-Fpn'])).split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1))
    else if (line[0] === 'n') folders.set(pid, line.slice(1))
  }
  return folders
}

/** The servers of this machine that run from `root`. */
export async function listenersIn(root) {
  const listening = await listeners()
  const folders = await foldersOf(listening.map(l => l.pid))
  const here = await realpath(root).catch(() => root)
  const seen = new Set()
  return listening.filter(l => folders.get(l.pid) === here && !seen.has(l.port) && seen.add(l.port))
}

const PROJECT_MARKS = ['package.json', '.git', 'index.html']

/**
 * Whether what listens on a port is another project's: it runs from that project's folder. The ports of launch.json are
 * the usual ones, and the site of the project next door may be on it. What runs from no project (Docker, a proxy) or from
 * a folder that holds this one (a workspace's root) may well be this one's; but what runs from the top of the disk and
 * gives no page is the system's (macOS has AirPlay on 5000 and 7000).
 */
export async function isTaken(root, port) {
  const at = (await listeners()).filter(l => l.port === port && l.pid !== process.pid)
  const here = await realpath(root).catch(() => root)
  for (const folder of (await foldersOf(at.map(l => l.pid))).values()) {
    if (folder === '/') {
      const url = await reach(port)
      const seen = url && (await look(url))
      if (seen?.status && !seen.html) return true
    }
    if (isInside(here, folder) || isInside(folder, here)) continue
    for (const mark of PROJECT_MARKS) if (await stat(join(folder, mark)).catch(() => null)) return true
  }
  return false
}

/** The first of these ports, in order, that gives a site of this kind. All are asked at once. */
async function siteAmong(ports, kind) {
  const answers = ports.map(async port => {
    const url = await reach(port)
    const seen = url && (await look(url))
    return seen && (await isSite(url, seen, kind)) ? { url, home: seen.home } : null
  })
  for (const answer of answers) if (await answer) return answer
  return null
}

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (err) { return err.code === 'EPERM' }
}

async function byLock(root, kind) {
  let lock
  try { lock = JSON.parse(await readFile(join(root, LOCKS[kind]), 'utf8')) } catch { return null }
  if (!isAlive(lock?.pid) || !Number.isInteger(lock.port)) return null
  const url = await reach(lock.port)
  return url && !(await isTaken(root, lock.port)) ? url : null // a lock left behind, whose numbers others have by now
}

/** Vite gives what is at its own top: another package.json there is another app's of the same workspace. */
async function isNextDoor(url, pkgText) {
  try {
    const res = await fetch(`${url}/package.json`, { signal: AbortSignal.timeout(500) })
    const text = res.ok ? await res.text() : ''
    return text.trimStart().startsWith('{') && text !== pkgText
  } catch { return false }
}

/**
 * Vite, and what is built on it, gives any file of the project, by its whole path: only one that knows this folder gives
 * this package.json. In a workspace it gives those of the apps next door too, so it must not be one of theirs.
 */
async function byOwnFile(root, info) {
  const pkgText = await readFile(join(root, 'package.json'), 'utf8').catch(() => null)
  if (pkgText === null) return null
  const path = encodeURI(`/@fs/${normalizePath(root).replace(/^\//, '')}/package.json`)
  const fromScript = /(?:--port[= ]|-p )(\d+)/.exec(info.scriptText ?? '')
  const ports = [...new Set([...(fromScript ? [Number(fromScript[1])] : []), ...DEFAULT_PORTS[info.kind]])]
  const answers = ports.flatMap(port => LOOPBACKS.map(async host => {
    const url = urlOf(host, port)
    try {
      const res = await fetch(url + path, { signal: AbortSignal.timeout(500) })
      return res.status === 200 && (await res.text()) === pkgText ? url : null
    } catch { return null }
  }))
  for (const answer of answers) {
    const url = await answer
    if (url && !(await isNextDoor(url, pkgText)) && !(await isTaken(root, Number(new URL(url).port)))) return url
  }
  return null
}

/**
 * The dev server already serving THIS project, or null: the port its launch.json names, unless another project has it,
 * the one the framework wrote down, the one that serves this project's files, or the one that runs from its folder.
 * @returns {Promise<{ url: string, home: string } | null>}
 */
export async function findRunning(root, info, { ignorePids = [process.pid] } = {}) {
  const launched = info.launch && (await reach(info.launch.port))
  const url =
    (launched && !(await isTaken(root, info.launch.port)) && launched) ||
    (LOCKS[info.kind] && (await byLock(root, info.kind))) ||
    (DEFAULT_PORTS[info.kind] && (await byOwnFile(root, info)))
  if (url) return { url, home: (await look(url)).home }
  const mine = (await listenersIn(root)).filter(l => !ignorePids.includes(l.pid))
  return mine.length ? siteAmong(mine.map(l => l.port), info.kind) : null
}
