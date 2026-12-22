// Launcher, run by the classic hooks (SessionStart, PostToolUse on Write|Edit|MultiEdit|Bash, Stop) and by /live. It decides
// whether this project should have a live server and starts one, detached, so it outlives the session. It must be quick and must
// never fail the hook: it always exits 0. It imports only the small shared modules, never the rest of the server, to start fast.
import { spawn } from 'node:child_process'
import { readdir, rm, stat } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dataHome, isInside, isVisualFile, normalizePath, projectId, PROTOCOL, SKIPPED_DIRS, TOKEN_HEADER } from '../shared/rules.mjs'
import { paths, readJson, writeJsonAtomic, isAlive } from '../server/home.mjs'

const SERVER_MAIN = fileURLToPath(new URL('../server/main.mjs', import.meta.url))
const MANIFEST = fileURLToPath(new URL('../.claude-plugin/plugin.json', import.meta.url))
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit'])
const SKIP = Object.freeze({ action: 'skip' })
// Claude may write a page with a shell command (sed, a heredoc, a script): Bash names no file, so the disk says which.
const BASH_TOOL = 'Bash'
// A foreground Bash command ends within its 2-minute default timeout, so a file it wrote is no older than that.
export const BASH_WINDOW_MS = 120_000
const SCAN_LIMIT = 5000

/** The first visual file under root changed at or after `since` (breadth first, at most SCAN_LIMIT entries), or undefined. Never throws. */
export async function findRecentVisual(root, since, { limit = SCAN_LIMIT } = {}) {
  const queue = [root]
  let seen = 0
  while (queue.length) {
    const dir = queue.shift()
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (++seen > limit) return undefined
      if (entry.name.startsWith('.')) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.includes(entry.name)) queue.push(path)
      } else if (entry.isFile() && isVisualFile(entry.name)) {
        try {
          if ((await stat(path)).mtimeMs >= since) return path
        } catch {}
      }
    }
  }
  return undefined
}

function wanted({ input, project, root, activate, recentFile }) {
  if (activate) return { action: 'start', patch: { enabled: true, pausedSession: undefined } }
  const event = input?.hook_event_name
  if (event === 'SessionStart') {
    // compact and resume fire SessionStart again with the same session id: /live stop must hold for the session.
    if (project?.pausedSession && project.pausedSession === input.session_id) return SKIP
    return project?.enabled && project.autostart !== false ? { action: 'start' } : SKIP
  }
  if (event !== 'PostToolUse') return SKIP
  // A write goes by the file it names; a shell command by the visual file it changed on disk, if any.
  const raw = input.tool_name === BASH_TOOL ? recentFile : WRITE_TOOLS.has(input.tool_name) ? input.tool_input?.file_path : undefined
  if (typeof raw !== 'string' || !raw) return SKIP
  const file = isAbsolute(raw) ? raw : resolve(root, raw)
  if (!isVisualFile(file) || !isInside(root, file)) return SKIP
  if (project?.autostart === false) return SKIP
  if (project?.pausedSession && project.pausedSession === input.session_id) return SKIP
  return { action: 'start', patch: { enabled: true, autostart: project?.autostart ?? true } }
}

/** Pure: should this hook run start the project's server, and what changes in project.json. recentFile: for Bash, see findRecentVisual. */
export function decide({ input, project, root, nodeMajor, activate = false, recentFile }) {
  const d = wanted({ input, project, root, activate, recentFile })
  // Node is checked only when a start was due, so an old Node leaves a note for the mod only when it matters.
  if (d.action === 'start' && !(nodeMajor >= 20)) return { action: 'skip', error: { code: 'node-too-old', version: String(nodeMajor) } }
  return d
}

/** The project's server's health answer, or null when it does not answer as this project's server. */
async function health(rec, root) {
  try {
    const res = await fetch(`http://127.0.0.1:${rec.port}/__lvd/api/health`, { headers: { [TOKEN_HEADER]: String(rec.token) }, signal: AbortSignal.timeout(300) })
    const body = await res.json()
    return body?.ok === true && normalizePath(String(body.root)) === root ? body : null
  } catch {
    return null
  }
}

/** Asks an older server to stop and waits for it to go (up to 3 s), so a new one can take the project. */
async function retire(rec) {
  try {
    await fetch(`http://127.0.0.1:${rec.port}/__lvd/api/stop`, { method: 'POST', headers: { [TOKEN_HEADER]: String(rec.token) }, signal: AbortSignal.timeout(1000) })
  } catch {}
  for (let waited = 0; waited < 3000 && isAlive(rec.pid); waited += 100) await new Promise(r => setTimeout(r, 100))
}

/** Whether version `a` came before `b` («0.9.0» before «0.10.0»); false when either is not a version. */
function isBefore(a, b) {
  const [x, y] = [a, b].map(v => String(v).split('.').map(Number))
  const at = [0, 1, 2].find(i => x[i] !== y[i])
  return at !== undefined && x[at] < y[at]
}

/**
 * Leaves a running, healthy server alone, unless the plugin was updated since: one of another protocol or of an older
 * version, whose folder may be gone, is stopped first. A newer one stays, or two sessions of different versions would
 * take it from each other. Otherwise starts one detached. Only-one-per-project is the server's lock.
 */
export async function ensureServer(root, home, { env = process.env } = {}) {
  const rec = await readJson(paths(home, projectId(root)).server)
  const alive = rec && isAlive(rec.pid) ? await health(rec, root) : null
  if (alive?.protocol === PROTOCOL && !isBefore(alive.version, (await readJson(MANIFEST))?.version)) return 'running'
  if (alive) await retire(rec)
  const child = spawn(process.execPath, [SERVER_MAIN, '--root', root], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, ...env } })
  child.on('error', () => {})
  child.unref()
  return 'spawned'
}

/**
 * The end of a turn in a session with no mod, which would ask for this itself: the running server makes a checkpoint
 * if something changed. It never starts one. The copy goes on in the server if it takes longer than this waits.
 */
async function checkpointTurn(rec) {
  if (!rec || !isAlive(rec.pid)) return 'skip'
  const ask = (path, init) => fetch(`http://127.0.0.1:${rec.port}/__lvd/api/${path}`, { ...init, signal: AbortSignal.timeout(1500) })
  try {
    const status = await (await ask('status')).json()
    if (status?.control?.listening !== false) return 'skip'
    await ask('checkpoint', { method: 'POST', headers: { 'content-type': 'application/json', [TOKEN_HEADER]: String(rec.token) }, body: JSON.stringify({ reason: 'turn' }) })
    return 'checkpoint'
  } catch {
    return 'skip'
  }
}

/** `--write <file> --session <id>`: the mod saw a visual write begin streaming; it decides as that write's PostToolUse would. */
export function inputFromFlags(argv) {
  const flag = name => {
    const at = argv.indexOf(name)
    return at === -1 ? undefined : argv[at + 1]
  }
  const file = flag('--write')
  if (!file) return null
  return { hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: file }, session_id: flag('--session'), cwd: flag('--root') }
}

export async function main({ argv = process.argv.slice(2), stdinText = '', env = process.env, nodeMajor = Number(process.versions.node.split('.')[0]) } = {}) {
  const activate = argv.includes('--activate')
  const flag = name => {
    const at = argv.indexOf(name)
    return at === -1 ? undefined : argv[at + 1]
  }
  let input
  if (activate) input = { session_id: flag('--session') }
  else if (argv.includes('--write')) {
    input = inputFromFlags(argv)
    if (!input) return 'skip'
  } else {
    try {
      input = JSON.parse(stdinText)
    } catch {
      return 'skip'
    }
    if (!input || typeof input !== 'object') return 'skip'
  }
  const rawRoot = env.CLAUDE_PROJECT_DIR || input.cwd || flag('--root')
  if (!rawRoot) return 'skip'
  const root = normalizePath(rawRoot)
  const home = dataHome(env)
  const p = paths(home, projectId(root))
  if (!activate && input.hook_event_name === 'Stop') return checkpointTurn(await readJson(p.server))
  const project = await readJson(p.project)
  let recentFile
  if (!activate && input.hook_event_name === 'PostToolUse' && input.tool_name === BASH_TOOL) {
    // Bash runs far more often than a write: walk the disk only for a project a write could still switch on, and not
    // while its server runs (the server's own watcher already sees every change).
    if (project?.autostart === false || (project?.pausedSession && project.pausedSession === input.session_id)) return 'skip'
    const rec = await readJson(p.server)
    if (rec && isAlive(rec.pid)) return 'skip'
    recentFile = await findRecentVisual(root, Date.now() - BASH_WINDOW_MS)
  }
  const d = decide({ input, project, root, nodeMajor, activate, recentFile })
  const errorNote = `${home}/launcher-error.json`
  if (d.error) {
    await writeJsonAtomic(errorNote, { ...d.error, at: Date.now() })
    return 'error'
  }
  if (d.action !== 'start') return 'skip'
  if (d.patch) {
    const merged = { root, ...(project ?? {}), ...d.patch }
    for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key]
    await writeJsonAtomic(p.project, merged)
  }
  await ensureServer(root, home, { env })
  await rm(errorNote, { force: true })
  return 'start'
}

function readStdin(timeoutMs) {
  if (process.stdin.isTTY) return Promise.resolve('')
  return new Promise(done => {
    let text = ''
    const finish = () => {
      clearTimeout(timer)
      done(text)
    }
    const timer = setTimeout(finish, timeoutMs)
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', chunk => { text += chunk })
    process.stdin.on('end', finish)
    process.stdin.on('error', finish)
  })
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

if (isMain) {
  try {
    const argv = process.argv.slice(2)
    await main({ argv, stdinText: argv.includes('--activate') || argv.includes('--write') ? '' : await readStdin(1000) })
  } catch {}
  process.exit(0)
}
