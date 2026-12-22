import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { decide, findRecentVisual, inputFromFlags } from '../bin/start.mjs'
import { readJson, writeJsonAtomic, paths, isAlive } from '../server/home.mjs'
import { normalizePath, projectId, basePort, PROTOCOL, TOKEN_HEADER } from '../shared/rules.mjs'
import { getJson, post, waitFor } from './helpers/http.mjs'

const START = fileURLToPath(new URL('../bin/start.mjs', import.meta.url))
let top, home, proj, proj2, proj3
const sleep = ms => new Promise(r => setTimeout(r, ms))
const W = f => ({ hook_event_name: 'PostToolUse', session_id: 's1', tool_name: 'Write', tool_input: { file_path: f } })
const B = { hook_event_name: 'PostToolUse', session_id: 's1', tool_name: 'Bash', tool_input: { command: "sed -i '' 's/a/b/' index.html" } }
const TEN_MINUTES_AGO = () => new Date(Date.now() - 10 * 60_000)

before(async () => {
  top = await mkdtemp(join(tmpdir(), 'lvd-launch-'))
  home = join(top, 'home')
  for (const name of ['p1', 'p2', 'p3']) {
    await mkdir(join(top, name))
    await writeFile(join(top, name, 'index.html'), '<h1>x</h1>')
  }
  ;[proj, proj2, proj3] = ['p1', 'p2', 'p3'].map(n => join(top, n))
})

after(async () => {
  for (const root of [proj, proj2, proj3]) await stopServer(root)
  await rm(top, { recursive: true, force: true })
})

function runLauncherRaw(stdin, { root = proj, args = [] } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [START, ...args], {
      env: { ...process.env, LIVE_VIEW_DESIGN_HOME: home, CLAUDE_PROJECT_DIR: root, LVD_NO_BROWSER: '1' },
      stdio: ['pipe', 'ignore', 'inherit'],
    })
    child.on('exit', code => resolve({ code }))
    child.stdin.end(stdin)
  })
}
const runLauncher = (input, opts) => runLauncherRaw(JSON.stringify(input), opts)
const record = root => readJson(paths(home, projectId(root)).server)
const health = rec => getJson(`http://127.0.0.1:${rec.port}/__lvd/api/health`, { [TOKEN_HEADER]: rec.token })

async function waitForServerJson(root = proj) {
  let rec
  await waitFor(async () => {
    rec = await record(root)
    return rec && (await health(rec)).ok === true
  }, 5000)
  return rec
}

async function listeningServersFor(root) {
  const base = basePort(projectId(root))
  const found = []
  for (let port = base; port < base + 20; port++) {
    try {
      const st = await getJson(`http://127.0.0.1:${port}/__lvd/api/status`)
      if (st.project?.root === normalizePath(root)) found.push(port)
    } catch {}
  }
  return found
}

async function stopServer(root) {
  const rec = await record(root)
  if (!rec) return
  await post(`http://127.0.0.1:${rec.port}/__lvd/api/stop`, {}, { [TOKEN_HEADER]: rec.token }).catch(() => {})
  await waitFor(() => !isAlive(rec.pid), 3000).catch(() => { try { process.kill(rec.pid) } catch {} })
}

test('decide', () => {
  assert.equal(decide({ input: W('/p/index.html'), project: null, root: '/p', nodeMajor: 22 }).action, 'start')
  assert.deepEqual(decide({ input: W('/p/index.html'), project: null, root: '/p', nodeMajor: 22 }).patch, { enabled: true, autostart: true })
  assert.equal(decide({ input: W('/p/README.md'), project: null, root: '/p', nodeMajor: 22 }).action, 'skip')
  assert.equal(decide({ input: W('/tmp/x.html'), project: null, root: '/p', nodeMajor: 22 }).action, 'skip')
  assert.equal(decide({ input: W('/p2/x.html'), project: null, root: '/p', nodeMajor: 22 }).action, 'skip')
  assert.equal(decide({ input: { ...W('/p/a.css'), tool_name: 'Read' }, project: null, root: '/p', nodeMajor: 22 }).action, 'skip')
  assert.equal(decide({ input: W('/p/a.css'), project: { enabled: true, autostart: false }, root: '/p', nodeMajor: 22 }).action, 'skip')
  assert.equal(decide({ input: W('/p/a.css'), project: { enabled: true, autostart: true, pausedSession: 's1' }, root: '/p', nodeMajor: 22 }).action, 'skip')
  assert.equal(decide({ input: W('/p/a.css'), project: { enabled: true, autostart: true, pausedSession: 's0' }, root: '/p', nodeMajor: 22 }).action, 'start')
  assert.equal(decide({ input: { hook_event_name: 'SessionStart' }, project: null, root: '/p', nodeMajor: 22 }).action, 'skip')
  assert.equal(decide({ input: { hook_event_name: 'SessionStart' }, project: { enabled: true, autostart: true }, root: '/p', nodeMajor: 22 }).action, 'start')
  assert.equal(decide({ input: { hook_event_name: 'SessionStart' }, project: { enabled: true, autostart: false }, root: '/p', nodeMajor: 22 }).action, 'skip')
  assert.deepEqual(decide({ input: W('/p/index.html'), project: null, root: '/p', nodeMajor: 18 }).error, { code: 'node-too-old', version: '18' })
  const manual = decide({ input: {}, project: { enabled: true, autostart: false, pausedSession: 's1' }, root: '/p', nodeMajor: 22, activate: true })
  assert.equal(manual.action, 'start')
  assert.deepEqual(manual.patch, { enabled: true, pausedSession: undefined })
})

test('a visual write starts one server; a second write reuses it', async () => {
  assert.equal((await runLauncher(W(join(proj, 'index.html')))).code, 0)
  const a = await waitForServerJson()
  assert.equal((await health(a)).ok, true)
  assert.equal((await readJson(paths(home, projectId(proj)).project)).enabled, true)
  await runLauncher(W(join(proj, 'style.css')))
  await sleep(500)
  assert.equal((await record(proj)).pid, a.pid)
})

test('concurrent launchers leave one server', async () => {
  await Promise.all([1, 2, 3].map(() => runLauncher(W(join(proj2, 'index.html')), { root: proj2 })))
  await waitForServerJson(proj2)
  await sleep(1500)
  assert.equal((await listeningServersFor(proj2)).length, 1)
})

test('a stale server.json is replaced', async () => {
  await writeJsonAtomic(paths(home, projectId(proj3)).server, { pid: 999999, port: 1, token: 'x' })
  await writeJsonAtomic(paths(home, projectId(proj3)).project, { root: proj3, enabled: true, autostart: true })
  await runLauncher({ hook_event_name: 'SessionStart', session_id: 's2' }, { root: proj3 })
  assert.notEqual((await waitForServerJson(proj3)).pid, 999999)
})

/** A healthy server of another version for this project; it exits when told to stop. */
async function anotherServer(name, says = {}) {
  const root = join(top, name)
  await mkdir(root)
  await writeFile(join(root, 'index.html'), '<h1>x</h1>')
  const child = spawn(process.execPath, ['-e', `
    const http = require('node:http')
    const server = http.createServer((req, res) => {
      if (req.url.endsWith('/api/stop')) { res.end('{"stopping":true}'); setImmediate(() => process.exit(0)); return }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ ok: true, pid: process.pid, root: ${JSON.stringify(root)}, ...${JSON.stringify(says)} }))
    })
    server.listen(0, '127.0.0.1', () => console.log(server.address().port))
  `], { stdio: ['ignore', 'pipe', 'inherit'] })
  const port = Number(await new Promise(r => child.stdout.once('data', d => r(String(d).trim()))))
  await writeJsonAtomic(paths(home, projectId(root)).server, { pid: child.pid, port, token: 'old', root })
  await writeJsonAtomic(paths(home, projectId(root)).project, { root, enabled: true, autostart: true })
  return { root, child }
}

test('an older server is stopped and replaced, not reused: of another protocol, or of this one', async () => {
  for (const [name, says] of [['p-old', {}], ['p-older', { protocol: PROTOCOL, version: '0.0.9' }]]) {
    const { root, child: old } = await anotherServer(name, says)
    try {
      await runLauncher({ hook_event_name: 'SessionStart', session_id: 's3' }, { root })
      const fresh = await waitForServerJson(root)
      assert.notEqual(fresh.pid, old.pid, name)
      assert.equal((await health(fresh)).protocol, PROTOCOL)
      await waitFor(() => old.exitCode !== null, 3000)
    } finally {
      old.kill()
      await stopServer(root)
    }
  }
})

test('a newer server stays: an older session does not take it away from the one that started it', async () => {
  const { root, child } = await anotherServer('p-newer', { protocol: PROTOCOL, version: '99.0.0' })
  try {
    await runLauncher({ hook_event_name: 'SessionStart', session_id: 's3' }, { root })
    assert.equal((await record(root)).pid, child.pid)
    assert.equal(child.exitCode, null)
  } finally { child.kill() }
})

test('manual activation starts a server for a project that was off', async () => {
  await stopServer(proj3)
  await writeJsonAtomic(paths(home, projectId(proj3)).project, { root: proj3, enabled: false, autostart: false, pausedSession: 's7' })
  assert.equal((await runLauncherRaw('', { root: proj3, args: ['--activate', '--root', proj3, '--session', 's7'] })).code, 0)
  await waitForServerJson(proj3)
  const p = await readJson(paths(home, projectId(proj3)).project)
  assert.deepEqual([p.enabled, p.autostart, 'pausedSession' in p], [true, false, false])
})

test('node too old leaves a note for the mod and starts nothing', async () => {
  const { main } = await import('../bin/start.mjs')
  const root = join(top, 'old-node')
  await mkdir(root)
  await main({ argv: [], stdinText: JSON.stringify(W(join(root, 'index.html'))), env: { LIVE_VIEW_DESIGN_HOME: home, CLAUDE_PROJECT_DIR: root }, nodeMajor: 18 })
  const note = await readJson(join(home, 'launcher-error.json'))
  assert.deepEqual([note.code, note.version], ['node-too-old', '18'])
  assert.equal(await record(root), null)
})

test('never fails the hook: garbage stdin exits 0 quickly', async () => {
  const t0 = Date.now()
  const { code } = await runLauncherRaw('not json')
  assert.equal(code, 0)
  assert.ok(Date.now() - t0 < 1000)
})

test('SessionStart again in a paused session (compact, resume) starts nothing', () => {
  const project = { enabled: true, pausedSession: 's1' }
  for (const source of ['compact', 'resume']) {
    assert.equal(decide({ input: { hook_event_name: 'SessionStart', session_id: 's1', source }, project, root: '/p', nodeMajor: 24 }).action, 'skip')
  }
  assert.equal(decide({ input: { hook_event_name: 'SessionStart', session_id: 's2', source: 'startup' }, project, root: '/p', nodeMajor: 24 }).action, 'start')
})

test('a Bash call counts as a write of the visual file it changed on disk', () => {
  const at = { input: B, project: null, root: '/p', nodeMajor: 22 }
  assert.deepEqual(decide({ ...at, recentFile: '/p/index.html' }), { action: 'start', patch: { enabled: true, autostart: true } })
  assert.equal(decide(at).action, 'skip')
  assert.equal(decide({ ...at, recentFile: '/p/notes.md' }).action, 'skip')
  assert.equal(decide({ ...at, recentFile: '/p/a.css', project: { enabled: true, autostart: false } }).action, 'skip')
  assert.equal(decide({ ...at, recentFile: '/p/a.css', project: { enabled: true, pausedSession: 's1' } }).action, 'skip')
  // A Write still goes by its own file_path, never by what changed on disk.
  assert.equal(decide({ input: W('/p/README.md'), project: null, root: '/p', nodeMajor: 22, recentFile: '/p/index.html' }).action, 'skip')
})

test('findRecentVisual: recent visual files only, outside dependencies, hidden and build folders', async () => {
  const root = join(top, 'scan')
  for (const rel of ['index.html', 'node_modules/pkg/a.js', '.cache/b.css', 'dist/c.js', 'build/d.html', 'notes.md']) {
    await mkdir(join(root, rel, '..'), { recursive: true })
    await writeFile(join(root, rel), 'x')
  }
  await utimes(join(root, 'index.html'), TEN_MINUTES_AGO(), TEN_MINUTES_AGO())
  const since = Date.now() - 30_000
  assert.equal(await findRecentVisual(root, since), undefined)
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'src', 'App.jsx'), 'x')
  assert.equal(await findRecentVisual(root, since), join(root, 'src', 'App.jsx'))
  assert.equal(await findRecentVisual(join(top, 'no-such-folder'), since), undefined)
})

test('a Bash call that changed a visual file starts the server; one that changed none starts nothing', async () => {
  const fresh = join(top, 'bash-fresh')
  const stale = join(top, 'bash-stale')
  for (const root of [fresh, stale]) {
    await mkdir(root)
    await writeFile(join(root, 'index.html'), '<h1>x</h1>')
  }
  await utimes(join(stale, 'index.html'), TEN_MINUTES_AGO(), TEN_MINUTES_AGO())
  assert.equal((await runLauncher(B, { root: stale })).code, 0)
  assert.equal((await runLauncher(B, { root: fresh })).code, 0)
  await waitForServerJson(fresh)
  assert.equal((await readJson(paths(home, projectId(fresh)).project)).enabled, true)
  assert.equal(await record(stale), null)
  assert.equal(await readJson(paths(home, projectId(stale)).project), null)
  await stopServer(fresh)
})

test('the --write flag decides like a visual write', async () => {
  const args = f => ['--write', f, '--session', 's1']
  const decideFor = (f, project = null) => decide({ input: inputFromFlags(args(f)), project, root: '/r', nodeMajor: 22 }).action
  assert.equal(decideFor('/r/index.html'), 'start')
  assert.equal(decideFor('/r/notes.txt'), 'skip')
  assert.equal(decideFor('/elsewhere/index.html'), 'skip')
  assert.equal(decideFor('/r/index.html', { enabled: true, autostart: false }), 'skip')
  assert.equal(decideFor('/r/index.html', { enabled: true, pausedSession: 's1' }), 'skip')
  // and through the real launcher, with no stdin to wait for
  const p4 = join(top, 'p4')
  await mkdir(p4)
  const started = Date.now()
  assert.equal((await runLauncherRaw('', { root: p4, args: ['--write', join(p4, 'index.html'), '--root', p4, '--session', 's1'] })).code, 0)
  await waitForServerJson(p4)
  assert.ok(Date.now() - started < 4000)
  assert.equal((await readJson(paths(home, projectId(p4)).project)).enabled, true)
  await stopServer(p4)
})
