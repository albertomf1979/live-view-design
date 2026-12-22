// The checkpoints from end to end, as the mod, the classic hook and the console ask for them.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main as runLauncher } from '../bin/start.mjs'
import { startServer } from '../server/main.mjs'
import { paths, readJson, writeJsonAtomic } from '../server/home.mjs'
import { CONSOLE_HEADER, TOKEN_HEADER, projectId } from '../shared/rules.mjs'
import { request, get, getJson, post, waitFor } from './helpers/http.mjs'
import { sse } from './helpers/sse.mjs'

let top, home
before(async () => {
  top = await mkdtemp(join(tmpdir(), 'lvd-cp-api-'))
  home = join(top, 'home')
})
after(async () => { await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })

const sleep = ms => new Promise(r => setTimeout(r, ms))
const FULL = Buffer.from('RIFF0000WEBP')
const THUMB = Buffer.from('89504e470d0a1a0a', 'hex')
/** A browser that answers at once, or when `hold` says; `urls` is what it was asked to capture. */
function fakeCapturer({ available = true, hold = () => {}, shot = { full: FULL, thumb: THUMB } } = {}) {
  const urls = []
  return { available, urls, closed: false, async capture({ url }) { urls.push(url); await hold(); return shot }, async close() { this.closed = true } }
}

let n = 0
/** A project with a page and a style, its server, and ways to speak to it as the mod does (`view`) and as the person (`person`). */
async function project({ files = { 'index.html': '<h1>1</h1>', 'estilos.css': 'h1{color:red}' }, capturer = fakeCapturer({ available: false }), record } = {}) {
  const root = join(top, `site-${++n}`)
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(join(root, rel, '..'), { recursive: true })
    await writeFile(join(root, rel), text)
  }
  if (record) await writeJsonAtomic(paths(home, projectId(root)).project, { root, ...record })
  const start = () => startServer({ root, home, version: 'test', openBrowser: () => {}, capturer })
  let s = await start()
  const p = {
    root, capturer,
    get url() { return s.url },
    restart: async () => { await s.close(); s = await start(); await p.read() },
    close: () => s.close(),
    write: (rel, text) => writeFile(join(root, rel), text),
    text: rel => readFile(join(root, rel), 'utf8'),
    read: async () => {
      const rec = await readJson(paths(home, projectId(root)).server)
      p.token = { [TOKEN_HEADER]: rec.token }
      p.console = `http://127.0.0.1:${rec.consolePort}`
      p.person = { [CONSOLE_HEADER]: rec.consoleKey, origin: p.console }
    },
    view: async (path, body) => JSON.parse((body ? await post(`${s.url}/__lvd/api/${path}`, body, p.token) : await get(`${s.url}/__lvd/api/${path}`, p.token)).body),
    ask: path => get(`${p.console}/__lvd/api/${path}`, p.person),
    all: async () => JSON.parse((await p.ask('checkpoints')).body).items,
    send: (path, body, headers = p.person) => post(`${p.console}/__lvd/api/${path}`, body, headers),
    diff: async id => JSON.parse((await p.ask(`checkpoints/diff?id=${id}`)).body),
  }
  try {
    await p.read()
    await waitFor(async () => (await p.all()).length > 0)
  } catch (err) {
    await p.close() // or the open server would keep the test run waiting
    throw err
  }
  return p
}

test('a starting point when the server starts and when a session does, if something changed', async () => {
  const p = await project()
  try {
    assert.deepEqual((await p.all()).map(c => [c.reason, c.files]), [['start', 2]])
    await p.view('session', { event: 'start', sessionId: 's1', lang: 'es' })
    assert.equal((await p.all()).length, 1) // nothing changed since
    await p.write('index.html', '<h1>otra persona</h1>')
    await p.view('session', { event: 'start', sessionId: 's2', lang: 'es' })
    assert.deepEqual((await p.all()).map(c => [c.reason, c.changed]), [['start', ['index.html']], ['start', []]])
    await p.restart()
    assert.equal((await p.all()).length, 2) // kept, and not repeated
  } finally { await p.close() }
})

test('a turn that changed nothing leaves no checkpoint', async () => {
  const p = await project()
  try {
    const [first] = await p.all()
    assert.deepEqual(await p.view('checkpoint', { reason: 'turn', summary: 'hola' }), { id: first.id, at: first.at, created: false })
    // A file changed by a shell command, which no «saved» told of, counts as any other.
    execFileSync(process.execPath, ['-e', "const fs = require('fs'); fs.writeFileSync('nuevo.css', fs.readFileSync('estilos.css', 'utf8').replace('red', 'blue')); fs.renameSync('nuevo.css', 'estilos.css')"], { cwd: p.root })
    const made = await p.view('checkpoint', { reason: 'turn', summary: 'Azul, por favor\ny más' })
    assert.equal(made.created, true)
    const [last] = await p.all()
    assert.deepEqual([last.id, last.reason, last.summary, last.changed], [made.id, 'turn', 'Azul, por favor y más', ['estilos.css']])
    assert.equal((await post(`${p.url}/__lvd/api/checkpoint`, { reason: 'before-restore' }, p.token)).status, 400)
    assert.equal((await post(`${p.url}/__lvd/api/checkpoint`, { reason: 'turn' })).status, 401)
  } finally { await p.close() }
})

test('what the mod gets: the last ones, and the newest capture', async () => {
  const p = await project({ capturer: fakeCapturer() })
  try {
    for (const word of ['uno', 'dos', 'tres']) {
      await p.write('index.html', word)
      const { id } = await p.view('checkpoint', { reason: 'turn', summary: word })
      await waitFor(async () => (await p.all()).find(c => c.id === id).shot)
    }
    const panel = await p.view('checkpoints')
    assert.deepEqual(panel.items.map(c => c.summary), ['tres', 'dos', 'uno', null])
    assert.deepEqual(panel.thumb, { id: panel.items[0].id, png: THUMB.toString('base64') })
    assert.deepEqual([panel.tooBig, panel.shots], [false, true])
    assert.equal((await get(`${p.url}/__lvd/api/checkpoints`)).status, 401)
  } finally { await p.close() }
  assert.equal(p.capturer.closed, true)
})

test('the capture is of the last page seen, and comes back by its id', async () => {
  const p = await project({ capturer: fakeCapturer(), files: { 'index.html': 'a', 'cv/index.html': 'b' } })
  try {
    await waitFor(() => p.capturer.urls.length === 1)
    assert.equal(p.capturer.urls[0], `${p.url}/`) // no view yet
    for (const page of ['/cv/index.html', '//evil.example/', 'http://evil.example/', '/a b']) {
      const view = sse(`${p.url}/__lvd/events?page=${encodeURIComponent(page)}`)
      await view.ready
      view.close()
    }
    await p.write('cv/index.html', 'c')
    const { id } = await p.view('checkpoint', { reason: 'turn' })
    await waitFor(async () => (await p.all())[0].shot)
    assert.equal(p.capturer.urls[1], `${p.url}/cv/index.html`)
    assert.equal((await p.all())[0].page, '/cv/index.html')
    const full = await p.ask(`checkpoints/shot?id=${id}&kind=full`)
    assert.equal(full.headers['content-type'], 'image/webp')
    assert.deepEqual(full.bytes, FULL)
    const thumb = await p.ask(`checkpoints/shot?id=${id}&kind=thumb`)
    assert.equal(thumb.headers['content-type'], 'image/png')
    assert.deepEqual(thumb.bytes, THUMB)
    assert.equal((await p.ask(`checkpoints/shot?id=${id}&kind=../../server.json`)).status, 404)
    assert.equal((await get(`${p.console}/__lvd/api/checkpoints/shot?id=${id}&kind=full`)).status, 403)
  } finally { await p.close() }
})

test('the capture is kept only if the disk is still that checkpoint', async () => {
  let release
  const p = await project({ capturer: fakeCapturer({ hold: () => new Promise(r => { release = r }) }) })
  try {
    await waitFor(() => release)
    await p.write('index.html', 'Claude sigue')
    release()
    await sleep(150)
    assert.equal((await p.all())[0].shot, false)
  } finally { release(); await p.close() }
})

test('without a browser the checkpoints go on, and the status says there are no captures', async () => {
  const p = await project()
  try {
    assert.equal((await getJson(`${p.url}/__lvd/api/status`)).shots, 'no-browser')
    assert.equal((await p.view('checkpoints')).shots, false)
    assert.deepEqual(p.capturer.urls, [])
  } finally { await p.close() }
})

test('who looks hears of each checkpoint, and so does the session', async () => {
  const p = await project()
  try {
    const events = sse(`${p.console}/__lvd/events`); await events.ready
    const inbox = p.view('inbox', {})
    await sleep(50)
    await p.write('index.html', '2')
    await p.send('checkpoint', {})
    assert.deepEqual(await events.nextOfType('checkpoints'), { type: 'checkpoints' })
    assert.deepEqual((await inbox).actions.map(a => a.kind), ['checkpoints'])
    assert.equal((await p.all())[0].reason, 'manual')
    events.close()
  } finally { await p.close() }
})

test('restoring puts the files back, and the view hears of it within 3 s', async () => {
  const p = await project()
  try {
    const [first] = await p.all()
    await p.write('index.html', '<h1>2</h1>')
    await rm(join(p.root, 'estilos.css'))
    await p.write('nueva.css', 'a{}')
    const diff = await p.diff(first.id)
    assert.deepEqual([diff.back, diff.recreated, diff.newer, diff.folders, diff.folder], [['index.html'], ['estilos.css'], ['nueva.css'], null, null])
    const view = sse(`${p.url}/__lvd/events?page=%2F`); await view.ready
    await sleep(300) // the watcher has told what the test wrote
    const t0 = Date.now()
    const res = await p.send('restore', { id: first.id, digest: diff.digest })
    assert.equal(res.status, 200, res.body)
    await view.nextOfType('changed')
    assert.ok(Date.now() - t0 < 3000)
    view.close()
    assert.deepEqual([await p.text('index.html'), await p.text('estilos.css'), await p.text('nueva.css')], ['<h1>1</h1>', 'h1{color:red}', 'a{}'])
    const [safety] = await p.all()
    assert.deepEqual([safety.reason, JSON.parse(res.body).safety], ['before-restore', safety.id])
    // The turn that follows and changes nothing leaves none.
    assert.equal((await p.view('checkpoint', { reason: 'turn' })).created, false)
  } finally { await p.close() }
})

test('no restore while Claude works', async () => {
  const p = await project()
  try {
    const [first] = await p.all()
    await p.write('index.html', '2')
    const { digest } = await p.diff(first.id)
    await p.view('session', { event: 'start', sessionId: 's1' })
    await p.view('control', { working: true, comments: [] })
    const no = await p.send('restore', { id: first.id, digest })
    assert.deepEqual([no.status, JSON.parse(no.body)], [409, { reason: 'working' }])
    assert.equal(await p.text('index.html'), '2')
    // The session is gone and never said it had finished: nobody works.
    await p.view('session', { event: 'end', reason: 'other' })
    assert.equal((await p.send('restore', { id: first.id, digest })).status, 200)
    assert.equal(await p.text('index.html'), '<h1>1</h1>')
  } finally { await p.close() }
})

test('with two sessions on the folder, no restore while either works, and both hear of it', async () => {
  const p = await project()
  try {
    const [first] = await p.all()
    await p.write('index.html', '2')
    const { digest } = await p.diff(first.id)
    const restore = async () => (await p.send('restore', { id: first.id, digest })).status
    for (const sessionId of ['a', 'b']) await p.view('session', { event: 'start', sessionId })
    const heard = { a: [], b: [] }
    let over = false
    const listen = async sessionId => { while (!over) heard[sessionId].push(...(await p.view('inbox', { sessionId })).actions) }
    const listening = Promise.allSettled([listen('a'), listen('b')])
    await p.view('control', { sessionId: 'a', working: true, comments: [] })
    await p.view('control', { sessionId: 'b', working: false, comments: [] }) // b has just begun, and says it is idle
    assert.equal(await restore(), 409)
    await p.view('session', { event: 'end', sessionId: 'b', reason: 'other' })
    assert.equal(await restore(), 409)
    assert.equal((await getJson(`${p.url}/__lvd/api/status`)).session.state, 'active')
    assert.equal(await p.text('index.html'), '2')
    await p.view('session', { event: 'start', sessionId: 'b' })
    await p.view('control', { sessionId: 'a', working: false, comments: [] })
    await sleep(50) // b asks again
    assert.equal(await restore(), 200)
    await waitFor(() => ['a', 'b'].every(id => heard[id].some(x => x.kind === 'restored')))
    over = true
    for (const sessionId of ['a', 'b']) await p.view('session', { event: 'end', sessionId, reason: 'other' })
    await listening
  } finally { await p.close() }
})

test('a server told to stop finishes the restore under way, and says so', async () => {
  const names = Array.from({ length: 1500 }, (_, i) => `css/f${i}.css`)
  const p = await project({ files: Object.fromEntries(names.map(rel => [rel, '1'])) })
  let closing
  try {
    const [first] = await p.all()
    await Promise.all(names.map(rel => p.write(rel, '2')))
    const { digest } = await p.diff(first.id)
    const inbox = p.view('inbox', { sessionId: 'a' })
    const restoring = p.send('restore', { id: first.id, digest })
    restoring.catch(() => {})
    await waitFor(async () => (await p.text(names[0])) === '1', 15_000) // 1500 files, on a busy computer
    closing = p.close()
    await closing
    const left = (await Promise.all(names.map(p.text))).filter(text => text !== '1').length
    assert.equal(left, 0, `${left} files were left as they were`)
    assert.equal((await restoring).status, 200)
    assert.deepEqual((await inbox).actions.map(a => a.kind), ['restored']) // Claude hears of it before the server goes
  } finally { await (closing ?? p.close()) }
})

test('a list that is no longer true comes back instead of being written', async () => {
  const p = await project()
  try {
    const [first] = await p.all()
    await p.write('index.html', '2')
    const { digest } = await p.diff(first.id)
    await p.write('estilos.css', 'b{}')
    const no = await p.send('restore', { id: first.id, digest })
    const body = JSON.parse(no.body)
    assert.deepEqual([no.status, body.reason, body.diff.back], [409, 'changed', ['estilos.css', 'index.html']])
    assert.equal(await p.text('index.html'), '2')
    const gone = await p.send('restore', { id: '20260101-000000-0000', digest })
    assert.deepEqual([gone.status, JSON.parse(gone.body).reason], [409, 'gone'])
    assert.equal((await p.ask('checkpoints/diff?id=../x')).status, 404)
  } finally { await p.close() }
})

test('a folder with several projects: the list says which one is on screen', async () => {
  const p = await project({ files: { 'cv/index.html': 'a', 'tienda/index.html': 'b' } })
  try {
    const [first] = await p.all()
    await p.write('cv/index.html', 'a2')
    await p.write('tienda/index.html', 'b2')
    const view = sse(`${p.url}/__lvd/events?page=%2Ftienda%2Findex.html`); await view.ready; view.close()
    const diff = await p.diff(first.id)
    assert.deepEqual([diff.folders, diff.folder], [['cv', 'tienda'], 'tienda'])
    assert.equal((await p.send('restore', { id: first.id, digest: diff.digest })).status, 409) // none chosen
    assert.equal((await p.send('restore', { id: first.id, digest: diff.digest, folders: 'cv' })).status, 400)
    assert.equal((await p.send('restore', { id: first.id, digest: diff.digest, folders: ['tienda'] })).status, 200)
    assert.deepEqual([await p.text('cv/index.html'), await p.text('tienda/index.html')], ['a2', 'b'])
  } finally { await p.close() }
})

test('a project one folder down is known by its page as well', async () => {
  const p = await project({ files: { 'trabajo/uno/index.html': 'a', 'trabajo/dos/index.html': 'b', 'trabajo/nota.css': 'c' } })
  try {
    const [first] = await p.all()
    const seen = async page => {
      const view = sse(`${p.url}/__lvd/events?page=${encodeURIComponent(page)}`); await view.ready; view.close()
      return (await p.diff(first.id)).folder
    }
    await p.write('trabajo/uno/index.html', 'a2')
    await p.write('trabajo/nota.css', 'c2')
    assert.deepEqual((await p.diff(first.id)).folders, ['trabajo', 'trabajo/uno'])
    assert.equal(await seen('/trabajo/uno/'), 'trabajo/uno')
    assert.equal(await seen('/trabajo/dos/index.html'), null) // nothing of it changed, and the loose files are not its own
  } finally { await p.close() }
})

test('/live checkpoints is given the last five', async () => {
  const p = await project()
  try {
    for (let i = 0; i < 6; i++) {
      await p.write('index.html', `v${i}`)
      await p.view('checkpoint', { reason: 'turn', summary: `v${i}` })
    }
    assert.deepEqual((await p.view('checkpoints')).items.map(c => c.summary), ['v5', 'v4', 'v3', 'v2', 'v1'])
  } finally { await p.close() }
})

test("restoring needs the key, the console's own origin and JSON", async () => {
  const p = await project()
  try {
    const [first] = await p.all()
    await p.write('index.html', '2')
    const { digest } = await p.diff(first.id)
    const body = { id: first.id, digest }
    const key = { [CONSOLE_HEADER]: p.person[CONSOLE_HEADER] }
    for (const route of ['restore', 'checkpoint']) {
      assert.equal((await p.send(route, body, { origin: p.console })).status, 403)
      assert.equal((await p.send(route, body, { origin: p.console, [CONSOLE_HEADER]: 'x'.repeat(32) })).status, 403)
      assert.equal((await p.send(route, body, { ...key, origin: p.url })).status, 403)
      assert.equal((await p.send(route, body, key)).status, 403)
      assert.equal((await p.send(route, body, { ...p.person, 'content-type': 'text/plain' })).status, 403)
    }
    // The page's own port never restores, whatever it is given.
    assert.equal((await post(`${p.url}/__lvd/api/restore`, body, { ...p.person, ...p.token })).status, 404)
    for (const path of ['checkpoints', `checkpoints/diff?id=${first.id}`]) assert.equal((await get(`${p.console}/__lvd/api/${path}`)).status, 403)
    assert.equal(await p.text('index.html'), '2')
    assert.equal((await p.all()).length, 1)
  } finally { await p.close() }
})

test('a restore is queued for Claude only if a session listens', async () => {
  const p = await project()
  try {
    const [first] = await p.all()
    const back = async () => {
      await p.write('index.html', `${Math.random()}`)
      const { digest } = await p.diff(first.id)
      assert.equal((await p.send('restore', { id: first.id, digest })).status, 200)
    }
    await back()
    const inbox = p.view('inbox', {})
    await sleep(50)
    const early = await Promise.race([inbox, sleep(100)])
    assert.equal(early, undefined) // the first one, with nobody listening, was not kept
    await back()
    const got = [...(await inbox).actions]
    while (!got.some(a => a.kind === 'restored')) got.push(...(await p.view('inbox', {})).actions)
    assert.deepEqual(got.find(a => a.kind === 'restored').restored, { at: first.at, files: ['index.html'] })
    // Only the server says so: the console cannot queue it in its own words.
    assert.equal((await p.send('console', { kind: 'restored', restored: { at: 1, files: ['x'] } })).status, 400)
    assert.equal((await p.send('console', { kind: 'checkpoints' })).status, 400)
  } finally { await p.close() }
})

test('the classic Stop hook makes the checkpoint only when no mod listens', async () => {
  const p = await project()
  const stop = () => runLauncher({ argv: [], stdinText: JSON.stringify({ hook_event_name: 'Stop', session_id: 's1', cwd: p.root }), env: { LIVE_VIEW_DESIGN_HOME: home, CLAUDE_PROJECT_DIR: p.root } })
  try {
    await p.write('index.html', '2')
    const inbox = request(`${p.url}/__lvd/api/inbox`, { method: 'POST', headers: { 'content-type': 'application/json', ...p.token }, body: '{}' })
    await sleep(50)
    assert.equal(await stop(), 'skip')
    assert.equal((await p.all()).length, 1)
    await p.view('session', { event: 'end', reason: 'other' }) // the mod's session ends: nobody listens
    await inbox
    assert.equal(await stop(), 'checkpoint')
    assert.deepEqual((await p.all()).map(c => c.reason), ['turn', 'start'])
  } finally { await p.close() }
  assert.equal(await stop(), 'skip') // no server: nothing to ask
})

test('a folder too large has no checkpoints, and says so; the limits are the project\'s own', async () => {
  const p = await project({ record: { checkpoints: { max: 2, megabytes: 500 } } })
  try {
    for (const word of ['uno', 'dos', 'tres']) {
      await p.write('index.html', word)
      await p.view('checkpoint', { reason: 'turn', summary: word })
    }
    assert.deepEqual((await p.all()).map(c => c.summary), ['tres', 'dos'])
    await p.write('grande.css', 'a'.repeat(1024))
    await mkdir(join(p.root, 'muchos'))
    await Promise.all(Array.from({ length: 5001 }, (_, i) => p.write(`muchos/${i}.css`, '')))
    assert.deepEqual(await p.view('checkpoint', { reason: 'manual' }), { tooBig: true })
    assert.equal((await p.view('checkpoints')).tooBig, true)
  } finally { await p.close() }
})
