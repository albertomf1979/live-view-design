import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rename, rm } from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'
import { once } from 'node:events'
import { decideAction, decideLive, errorSummary, followTarget, followedHere, jumpNotice, rebaseCssUrls, scriptSignature, settleAction, sheetMatches } from '../client/page-logic.mjs'
import { Hub } from '../server/hub.mjs'
import { SessionTracker } from '../server/session.mjs'
import { watchProject } from '../server/watch.mjs'
import { sse } from './helpers/sse.mjs'
import { waitFor } from './helpers/http.mjs'

const made = []
after(async () => { for (const d of made) await rm(d, { recursive: true, force: true }) })
const sleep = ms => new Promise(r => setTimeout(r, ms))

test('decideAction', () => {
  const ev = path => ({ type: 'changed', path })
  assert.equal(decideAction(ev('index.html'), 'static', '/'), 'reload')
  assert.equal(decideAction(ev('about.html'), 'static', '/'), 'none')
  assert.equal(decideAction(ev('blog/index.html'), 'static', '/blog/'), 'reload')
  assert.equal(decideAction(ev('página.html'), 'static', '/p%C3%A1gina.html'), 'reload')
  assert.equal(decideAction(ev('css/site.css'), 'static', '/'), 'css')
  assert.equal(decideAction(ev('app.js'), 'static', '/'), 'reload')
  assert.equal(decideAction(ev('index.html'), 'dev', '/'), 'none')
  assert.equal(decideAction({ type: 'status' }, 'static', '/'), 'none')
})

test('decideLive', () => {
  assert.equal(decideLive({ type: 'live', path: 'index.html', html: '' }, 'static', '/'), 'paint')
  assert.equal(decideLive({ type: 'live', path: 'about.html', html: '' }, 'static', '/'), 'none')
  assert.equal(decideLive({ type: 'live', path: 'index.html', html: '' }, 'dev', '/'), 'none') // no live HTML in frameworks
  assert.equal(decideLive({ type: 'live', path: 'css/site.css', css: '' }, 'dev', '/'), 'css')
  assert.equal(decideLive({ type: 'live', path: 'css/site.css', css: '' }, 'static', '/'), 'css')
  assert.equal(decideLive({ type: 'live', path: 'src/App.tsx', size: 10 }, 'dev', '/'), 'none')
  assert.equal(decideLive({ type: 'live-end', path: 'index.html', ok: false }, 'static', '/'), 'end')
  assert.equal(decideLive({ type: 'live-end', path: 'about.html', ok: true }, 'static', '/'), 'none')
  assert.equal(decideLive({ type: 'live-end', path: 'css/site.css', ok: true }, 'dev', '/'), 'end')
  assert.equal(decideLive({ type: 'changed', path: 'index.html' }, 'static', '/'), 'none')
})

test('followTarget: the view goes to the page Claude starts writing, unless it is building one already', () => {
  const live = path => ({ type: 'live', path, html: '<p>hola' })
  assert.equal(followTarget(live('servicios.html'), 'static', '/'), '/servicios.html') // a new page, viewed from the home page
  assert.equal(followTarget(live('blog/post.html'), 'static', '/index.html'), '/blog/post.html')
  assert.equal(followTarget(live('página.html'), 'static', '/'), '/p%C3%A1gina.html')
  assert.equal(followTarget(live('index.html'), 'static', '/'), null) // already there
  assert.equal(followTarget(live('blog/index.html'), 'static', '/blog/'), null)
  assert.equal(followTarget(live('equipo.html'), 'static', '/precios.html', { building: true }), null) // no back and forth between subagents
  assert.equal(followTarget(live('equipo.html'), 'static', '/precios.html', { building: false }), '/equipo.html')
  assert.equal(followTarget(live('about.html'), 'dev', '/'), null) // the dev server owns the routes
  assert.equal(followTarget({ type: 'live', path: 'css/site.css', css: 'a{}' }, 'static', '/'), null)
  assert.equal(followTarget({ type: 'live-end', path: 'about.html', ok: true }, 'static', '/'), null)
  assert.equal(followTarget({ type: 'changed', path: 'about.html' }, 'static', '/'), null)
  assert.equal(followTarget(live('../fuera.html'), 'static', '/'), null)
  assert.equal(followTarget(live('/abs.html'), 'static', '/'), null)
})

test('settleAction: a page that runs scripts of its own is reloaded at the end of a write, so they rebuild what they make', () => {
  assert.equal(settleAction('', ''), 'morph') // no scripts: morphed in, no blink
  assert.equal(settleAction('|list.js', '|list.js'), 'reload') // its scripts built DOM the live paint replaced
  assert.equal(settleAction('|<inline>', '|<inline>'), 'reload')
  assert.equal(settleAction('|app.js', ''), 'reload')
  assert.equal(settleAction('', '|old.js'), 'reload')
})

test("scriptSignature: the plugin's own script is not the page's, so a page without scripts is still morphed in", () => {
  const injected = { type: 'module', src: '/__lvd/page.js?mode=static', text: '' }
  assert.equal(scriptSignature([injected]), '')
  assert.equal(settleAction(scriptSignature([injected]), scriptSignature([injected])), 'morph')
  assert.equal(scriptSignature([injected, { type: '', src: null, text: 'list()' }]), '|list()')
  assert.equal(scriptSignature([{ type: '', src: 'b.js', text: '' }, { type: '', src: 'a.js', text: '' }]), '|a.js\n|b.js')
})

test('followedHere: a page the view jumped to counts as being built while it loads, so it does not bounce away', () => {
  const mark = (path, at) => JSON.stringify({ path, at })
  assert.equal(followedHere(mark('b.html', 1000), '/b.html', 1500, 3000), true)
  assert.equal(followedHere(mark('p%C3%A1gina.html', 1000), '/p%C3%A1gina.html', 1500, 3000), false) // the mark keeps the decoded path
  assert.equal(followedHere(mark('página.html', 1000), '/p%C3%A1gina.html', 1500, 3000), true)
  assert.equal(followedHere(mark('index.html', 1000), '/', 1500, 3000), true)
  assert.equal(followedHere(mark('b.html', 1000), '/a.html', 1500, 3000), false) // another page
  assert.equal(followedHere(mark('b.html', 1000), '/b.html', 5000, 3000), false) // too long ago
  assert.equal(followedHere(null, '/b.html', 1500, 3000), false)
  assert.equal(followedHere('not json', '/b.html', 1500, 3000), false)
  assert.equal(followedHere(JSON.stringify({ path: 'b.html' }), '/b.html', 1500, 3000), false)
})

test('jumpNotice: the page the view jumped to says which file Claude is writing, in the session\'s language', () => {
  const mark = JSON.stringify({ path: 'equipo/nueva.html', at: 1000, lang: 'en' })
  assert.deepEqual(jumpNotice(mark, '/equipo/nueva.html', 1500, 3000), { file: 'equipo/nueva.html', lang: 'en' })
  assert.deepEqual(jumpNotice(JSON.stringify({ path: 'b.html', at: 1000 }), '/b.html', 1500, 3000), { file: 'b.html', lang: '' })
  assert.equal(jumpNotice(mark, '/a.html', 1500, 3000), null) // the person went elsewhere
  assert.equal(jumpNotice(mark, '/equipo/nueva.html', 9000, 3000), null) // a reload long after the jump
  assert.equal(jumpNotice(null, '/b.html', 1500, 3000), null)
})

test('after a live paint, the saved file is morphed in, not reloaded', () => {
  assert.equal(decideAction({ type: 'changed', path: 'index.html' }, 'static', '/', { liveActive: true }), 'morph')
  assert.equal(decideAction({ type: 'changed', path: 'index.html' }, 'static', '/', { liveActive: false }), 'reload')
  assert.equal(decideAction({ type: 'changed', path: 'index.html' }, 'static', '/'), 'reload')
  assert.equal(decideAction({ type: 'changed', path: 'css/site.css' }, 'static', '/', { liveActive: true }), 'css')
})

test('sheetMatches', () => {
  assert.equal(sheetMatches('/css/site.css', 'css/site.css'), true)
  assert.equal(sheetMatches('/Users/a/demo/src/index.css', 'src/index.css'), true)
  assert.equal(sheetMatches('/css/other-site.css', 'site.css'), false)
  assert.equal(sheetMatches('/Mis%20Dise%C3%B1os/a.css', 'Mis Diseños/a.css'), true)
  assert.equal(sheetMatches('/site.css', 'site.css'), true)
  assert.equal(sheetMatches('/bad%E0%A4%A.css', 'x.css'), false)
})

test('rebaseCssUrls: relative url() in live CSS point where the stylesheet would point', () => {
  const base = 'http://127.0.0.1:4000/css/site.css'
  assert.equal(rebaseCssUrls('a{background:url(img/bg.png)}', base), 'a{background:url("http://127.0.0.1:4000/css/img/bg.png")}')
  assert.equal(rebaseCssUrls("@font-face{src:url('../fonts/x.woff2') format('woff2')}", base), '@font-face{src:url("http://127.0.0.1:4000/fonts/x.woff2") format(\'woff2\')}')
  for (const kept of ['url(data:image/png;base64,AAAA)', 'url(https://cdn.test/a.png)', 'url(/img/a.png)', 'url(#grad)', 'url("//cdn.test/a.png")'])
    assert.equal(rebaseCssUrls(`a{b:${kept}}`, base), `a{b:${kept}}`)
})

test('errorSummary', () => {
  assert.deepEqual(errorSummary('/Users/a/demo/src/App.jsx:12:3', 'Unexpected token (12:3)\n  10 | …', '/Users/a/demo'), { file: 'src/App.jsx:12:3', message: 'Unexpected token (12:3)' })
  assert.equal(errorSummary('', 'x'.repeat(400)).message.length, 160)
  assert.deepEqual(errorSummary('  /r/src/App.jsx  ', '[plugin:vite:oxc] /r/src/App.jsx: Unexpected token', '/r'), { file: 'src/App.jsx', message: '[plugin:vite:oxc] src/App.jsx: Unexpected token' })
  assert.deepEqual(errorSummary('/elsewhere/x.js', '\n\n  Boom  \nmore', '/r'), { file: '/elsewhere/x.js', message: 'Boom' })
  // Vite 7 with oxc: a header line, then the error; the line and column only in the code frame
  const oxc = 'Transform failed with 1 error:\n\n[PARSE_ERROR] Expected `}` but found `EOF`\n    ╭─[ src/App.jsx:10:5 ]\n    │\n 10 │   )\n'
  assert.deepEqual(errorSummary('/r/src/App.jsx', oxc, '/r'), { file: 'src/App.jsx:10:5', message: '[PARSE_ERROR] Expected `}` but found `EOF`' })
})

test('hub broadcasts to attached clients and counts them', async () => {
  const hub = new Hub()
  const server = http.createServer((req, res) => hub.attach(req, res))
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  try {
    const c = sse(`http://127.0.0.1:${server.address().port}/e`)
    await c.ready
    await waitFor(() => hub.size === 1)
    hub.broadcast({ type: 'changed', path: 'a.css' })
    assert.deepEqual(await c.next(), { type: 'changed', path: 'a.css' })
    c.close()
    await waitFor(() => hub.size === 0)
  } finally {
    hub.closeAll(); server.close()
  }
})

test('the site inside the console hears everything and is no view: «Open view» still opens one', async () => {
  const hub = new Hub()
  const server = http.createServer((req, res) => hub.attach(req, res))
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const held = sse(`${base}/e?page=%2Fa.html&held=1`); await held.ready
    assert.deepEqual([hub.size, hub.total, hub.page], [0, 1, '/a.html'])
    hub.broadcast({ type: 'live' }, { viewsOnly: true })
    await held.nextOfType('live')
    held.close()
  } finally { hub.closeAll(); server.close() }
})

test('the last files saved are kept, each once in a row', () => {
  let at = 0
  const tracker = new SessionTracker({ file: '/dev/null/x', now: () => ++at })
  for (const path of ['a.html', 'a.html', 'b.css', 'a.html']) tracker.fileSaved(path, true)
  tracker.fileSaved('no.html', false)
  assert.deepEqual(tracker.snapshot().saved, [{ path: 'a.html', at: 2 }, { path: 'b.css', at: 3 }, { path: 'a.html', at: 4 }])
  for (let i = 0; i < 40; i++) tracker.fileSaved(`${i}.html`, true)
  assert.equal(tracker.snapshot().saved.length, 12)
})

test('console clients get events but do not count as views', async () => {
  const hub = new Hub()
  const server = http.createServer((req, res) => hub.attach(req, res, { view: !req.url.includes('console=1') }))
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  try {
    const base = `http://127.0.0.1:${server.address().port}`
    const c = sse(`${base}/e?console=1`); await c.ready
    await waitFor(() => hub.total === 1)
    assert.equal(hub.size, 0)
    const v = sse(`${base}/e`); await v.ready
    await waitFor(() => hub.size === 1)
    assert.equal(hub.total, 2)
    hub.broadcast({ type: 'status' })
    assert.deepEqual(await c.next(), { type: 'status' })
    c.close(); v.close()
    await waitFor(() => hub.total === 0)
  } finally {
    hub.closeAll(); server.close()
  }
})

for (const byFolder of [false, true]) test(`watcher reports one debounced change per file and ignores node_modules and dot folders${byFolder ? ', folder by folder too' : ''}`, async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'lvd-watch-'))
  made.push(tmp)
  await mkdir(join(tmp, 'node_modules')); await mkdir(join(tmp, '.git')); await mkdir(join(tmp, 'css'))
  await writeFile(join(tmp, 'b.tmp'), 'x')
  const seen = []
  const stop = watchProject(tmp, p => seen.push(p), { byFolder, debounceMs: 400 }) // a busy disk took 200 ms to write twice
  await sleep(100)
  writeFileSync(join(tmp, 'a.html'), '1'); writeFileSync(join(tmp, 'a.html'), '2')
  await writeFile(join(tmp, 'node_modules', 'x.js'), '1'); await writeFile(join(tmp, '.git', 'HEAD'), '1')
  await rename(join(tmp, 'b.tmp'), join(tmp, 'b.css'))
  await writeFile(join(tmp, 'css', 'site.css'), 'a{}')
  await sleep(1200)
  stop()
  assert.deepEqual([...new Set(seen)].filter(p => p !== 'b.tmp').sort(), ['a.html', 'b.css', 'css/site.css'])
  assert.equal(seen.filter(p => p === 'a.html').length, 1)
})

test('folder by folder, what is made later is watched too, and node_modules never is', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'lvd-watch-'))
  made.push(tmp)
  await mkdir(join(tmp, 'node_modules', 'big'), { recursive: true })
  await mkdir(join(tmp, 'old'))
  const seen = new Set()
  const stop = watchProject(tmp, p => seen.add(p), { byFolder: true, debounceMs: 20 })
  try {
    await sleep(100)
    await mkdir(join(tmp, 'new', 'deep'), { recursive: true })
    await writeFile(join(tmp, 'new', 'deep', 'at-once.html'), '1') // before anybody can be watching that folder
    await waitFor(() => seen.has('new/deep/at-once.html'))
    await writeFile(join(tmp, 'new', 'deep', 'later.css'), '1')
    await waitFor(() => seen.has('new/deep/later.css'))
    await rm(join(tmp, 'old'), { recursive: true })
    await sleep(60)
    await mkdir(join(tmp, 'old'))
    await sleep(60)
    await writeFile(join(tmp, 'old', 'again.html'), '1')
    await waitFor(() => seen.has('old/again.html'))
    assert.deepEqual(stop.folders().filter(f => f.includes('node_modules')), [])
  } finally { stop() }
})
