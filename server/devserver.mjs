// Starts the project's own dev server when none is open, and stops only the one it started.
import { spawn } from 'node:child_process'
import net from 'node:net'
import { isSite, listenersIn, look, parseLocal, plain, reach } from './running.mjs'

const QUIET_MS = 3000 // a server that has not said its port by now is looked for by its folder
const ALONE_MS = 5000 // for a site to show up next to what answered and is not one
const LIMIT_MS = { next: 60_000 } // its first compile of a big site
// Astro 7 leaves for the background when an agent starts it, and would look like it had died. No tab of the browser's
// own, and no telemetry from a server that nobody started by hand.
const DEV_ENV = { BROWSER: 'none', FORCE_COLOR: '0', ASTRO_DEV_BACKGROUND: '0', ASTRO_TELEMETRY_DISABLED: '1', NEXT_TELEMETRY_DISABLED: '1' }

export function runCommand(info, port) {
  if (info.launch) return { cmd: info.launch.runtimeExecutable, args: [...info.launch.runtimeArgs] }
  const p = String(port)
  const portArgs = {
    vite: ['--port', p, '--strictPort', '--host', '127.0.0.1'],
    sveltekit: ['--port', p, '--strictPort', '--host', '127.0.0.1'],
    astro: ['--port', p, '--host', '127.0.0.1'],
    next: ['-p', p, '-H', '127.0.0.1'],
  }[info.kind] ?? []
  const pm = info.packageManager ?? 'npm'
  const args = ['run', info.script ?? 'dev']
  if (portArgs.length) args.push(...(pm === 'npm' ? ['--', ...portArgs] : portArgs))
  return { cmd: pm, args }
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.unref()
    s.on('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })
}

function killTree(child) {
  return new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve()
    child.once('exit', () => resolve())
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      return
    }
    try { process.kill(-child.pid, 'SIGTERM') } catch { return resolve() }
    setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL') } catch {} }, 3000).unref()
  })
}

/**
 * Runs the project's `dev` and waits until its site answers. It knocks until the port opens and then asks for the page
 * once, however long the first compile takes: asking again and again would start it over.
 * @returns {Promise<{ url: string, home: string, stop: () => Promise<void>, child: import('node:child_process').ChildProcess }>}
 */
export function startDevServer(root, info, port, { timeoutMs = LIMIT_MS[info.kind] ?? 30_000, quietMs = QUIET_MS, aloneMs = ALONE_MS, onLine } = {}) {
  const { cmd, args } = runCommand(info, port)
  const child = spawn(cmd, args, {
    cwd: root,
    env: { ...process.env, ...DEV_ENV },
    shell: process.platform === 'win32',
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const generic = info.kind === 'generic' && !info.launch
  const tail = []
  const said = new Map() // port → folder, as its output says; the first time counts (Vite's plugins print addresses of their own)
  const onData = chunk => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line.trim()) continue
      tail.push(plain(line))
      if (tail.length > 40) tail.shift()
      onLine?.(line)
      const local = parseLocal(line)
      if (local && !said.has(local.port)) said.set(local.port, local.home)
    }
  }
  child.stdout.on('data', onData)
  child.stderr.on('data', onData)
  const stop = () => killTree(child)

  return new Promise((resolve, reject) => {
    const startedAt = Date.now()
    const asked = new Map() // port → its address, once it takes connections
    const others = new Map() // port → what it gave, which is no site
    let done = false
    let knocking = false
    const finish = (err, found) => {
      if (done) return
      done = true
      clearInterval(poll)
      clearTimeout(timer)
      if (err) stop().then(() => reject(err))
      else resolve({ ...found, stop, child })
    }
    const ask = async (candidate, url) => {
      asked.set(candidate, url)
      const seen = await look(url, timeoutMs)
      // A script may start an API next to the site: on a port nobody asked for, only a site will do.
      if (candidate === port || (await isSite(url, seen, info.kind))) return finish(null, { url, home: homeOf(candidate, seen) })
      others.set(candidate, { seen, at: Date.now() })
    }
    // With nothing at the root, the folder it said: one that has a page there may have said the address of its panel.
    const homeOf = (candidate, { status, home }) => (home === '/' && (!status || status === 404) ? said.get(candidate) ?? '/' : home)
    child.on('error', err => finish(new Error(`dev server failed to start: ${err.message}\n${tail.join('\n')}`)))
    child.on('exit', code => finish(new Error(`dev server exited (${code})\n${tail.join('\n')}`)))
    const poll = setInterval(async () => {
      if (knocking) return
      knocking = true
      const ports = generic ? [...said.keys()] : [port, ...said.keys()]
      if (generic && !asked.size && Date.now() - startedAt >= quietMs) ports.push(...(await listenersIn(root)).filter(l => l.pid !== process.pid).map(l => l.port))
      for (const candidate of new Set(ports)) {
        const url = done || asked.has(candidate) ? null : await reach(candidate)
        if (url && !done) void ask(candidate, url)
      }
      knocking = false
      // Everything has answered and nothing is a site: one with no home page yet, or an API that is all there is.
      if (generic && others.size && others.size === asked.size && [...others.values()].every(o => Date.now() - o.at >= aloneMs)) takeFirst()
    }, 250)
    const takeFirst = () => {
      const [[candidate, url]] = asked
      finish(null, { url, home: homeOf(candidate, others.get(candidate)?.seen ?? { status: 0, home: '/' }) })
    }
    const timer = setTimeout(() => {
      if (asked.size) return takeFirst() // it is up: the view waits for it
      finish(new Error(`dev server did not start within ${timeoutMs / 1000} s\n${tail.join('\n')}`))
    }, timeoutMs)
  })
}
