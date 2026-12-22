// The console in a real browser: the live site, pointing at it, the checkpoints and the way back.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { startServer } from '../server/main.mjs'
import { localNetwork } from '../server/door.mjs'
import { paths, readJson } from '../server/home.mjs'
import { projectId, TOKEN_HEADER } from '../shared/rules.mjs'
import { openBrowser, real } from './helpers/browser.mjs'
import { getJson, post, waitFor } from './helpers/http.mjs'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const PAGE = '<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Taller</title><link rel="stylesheet" href="css/a.css"></head><body><header><nav class="menu">Inicio</nav></header><h1>Uno</h1></body></html>'
const TALL = PAGE.replace('</h1>', '</h1><div style="height:3000px"></div><p id="fin">Fin</p>')
const SITE = { 'index.html': PAGE, 'css/a.css': 'body{margin:0}nav{width:300px;height:40px}' }

let top, browser
let n = 0
before(async () => {
  if (real.skip) return
  top = await mkdtemp(join(tmpdir(), 'lvd-console-'))
  browser = await openBrowser()
})
after(async () => {
  await browser?.close()
  if (top) await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

/** A project served, its console open, and a session that says what it is told (`control`) and takes what is sent (`sent`). */
async function open(run, { files = SITE, go = '', key = true, listening = true, shots = true, size, record, away = false } = {}) {
  const root = join(top, `Taller ${++n}`)
  const write = async (rel, text) => { await mkdir(dirname(join(root, rel)), { recursive: true }); await writeFile(join(root, rel), text) }
  for (const [rel, text] of Object.entries(files)) await write(rel, text)
  const home = join(top, 'home')
  const capturer = { available: shots, async capture() { return { full: PNG, thumb: PNG } }, async close() {} }
  const server = await startServer({ root, home, version: 'test', openBrowser: () => {}, lang: 'es', capturer })
  const rec = await readJson(paths(home, projectId(root)).server)
  const auth = { [TOKEN_HEADER]: rec.token }
  const sent = []
  let isOver = false
  const listen = async () => {
    while (!isOver) {
      const res = await post(server.url + '/__lvd/api/inbox', {}, auth).catch(() => null)
      if (res?.status !== 200) return
      sent.push(...JSON.parse(res.body).actions.filter(a => a.kind !== 'checkpoints'))
    }
  }
  const session = listening ? listen() : null
  const mod = (path, body) => post(`${server.url}/__lvd/api/${path}`, body, auth).then(r => JSON.parse(r.body))
  if (listening) await mod('session', { event: 'start', sessionId: 's', lang: 'es' })
  const checkpoint = () => mod('checkpoint', { reason: 'turn', summary: 'Dale más carácter' })
  const items = async () => (await mod('session', { event: 'beat', sessionId: 's' }), (await getJson(`${server.url}/__lvd/api/checkpoints`, auth)).items)
  await waitFor(async () => (await getJson(`${server.url}/__lvd/api/checkpoints`, auth)).items.length > 0)
  const address = away ? (await mod('mobile', { on: true })).link : `http://127.0.0.1:${rec.consolePort}/__lvd/${key ? `#k=${rec.consoleKey}` : ''}${go ? `&go=${typeof go === 'function' ? await go({ write, checkpoint, items }) : go}` : ''}`
  const page = await browser.open(address, size)
  const c = {
    page, root, sent, mod, write, checkpoint, items, server, rec, address,
    control: state => mod('control', { working: false, comments: [], ...state }),
    read: rel => readFile(join(root, rel), 'utf8'),
    text: selector => page.eval(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? null`),
    shown: selector => page.eval(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility({ visibilityProperty: true }) ?? false`),
    async click(selector, part) {
      await page.until(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`, part) // some show only when the site answers
      const at = await page.eval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] })()`, part)
      await page.click(...at)
    },
  }
  try {
    await page.until(`document.querySelector('#state')?.textContent !== '' && document.documentElement.lang === 'es'`)
    await run(c)
    assert.deepEqual(page.errors, [])
  } finally {
    isOver = true
    await page.close()
    await server.close()
    await session
  }
}
/** Moves the mouse there until the site marks something: it hears the console a moment later. */
const marked = (c, x, y) => waitFor(async () => { await c.page.move(x, y); await c.page.move(x + 1, y); return c.page.eval(`!document.querySelector('[data-lvd="pick"]').shadowRoot.querySelector('.mark').hidden`, `:${c.rec.port}/`) })
const SITE_FRAME = `document.querySelector('#site')`
/** Starts pointing, and waits until the site knows: the console says so at once, and the site hears it a moment later. */
async function pointing(c, press) {
  const site = `:${c.rec.port}/`, mark = `document.querySelector('[data-lvd="pick"]')?.shadowRoot.querySelector('.mark').style`
  await c.page.until(`${mark} !== undefined`, site)
  await c.page.eval(`${mark}.removeProperty('--u')`, site) // its size, set each time it starts
  await press(c, '#pick')
  await c.page.until(`document.querySelector('#hint').checkVisibility()`)
  await c.page.until(`${mark}.getPropertyValue('--u') !== ''`, site)
}
const frames = c => c.page.until(`document.querySelectorAll('#strip .frame').length`)

test('the live site is in the console, and what the address said is gone from it', real, () => open(async c => {
  await c.page.until(`${SITE_FRAME}.getBoundingClientRect().width > 300`)
  await c.page.until('document.querySelector("h1")?.textContent === "Uno"', `:${c.rec.port}/`)
  assert.equal(await c.text('h1'), `Taller ${n}`)
  assert.equal(await c.page.eval('location.hash'), '')
  await c.page.until(`document.querySelector('[data-lvd="pick"]')?.shadowRoot.querySelector('.corner').hidden`, `:${c.rec.port}/`) // the console has its own
  assert.equal((await getJson(c.server.url + '/__lvd/api/status')).views, 0) // «Open view» still opens one
  // A reload keeps the key.
  await c.page.send('Page.reload')
  await c.page.until(`document.querySelector('#comment')?.checkVisibility() && document.querySelectorAll('#strip .frame').length === 1`)
}))

test('restoring from the gallery', real, () => open(async c => {
  await c.checkpoint()
  await c.write('css/a.css', 'body{margin:0;background:gold}'); await c.write('index.html', PAGE.replace('Uno', 'Dos')); await c.write('nueva.html', PAGE)
  await rm(join(c.root, 'css/a.css'))
  await c.checkpoint()
  await c.page.until(`document.querySelectorAll('#strip .frame').length === 2`)
  await c.page.until(`[...document.querySelectorAll('#strip img')].filter(i => i.naturalWidth > 0).length >= 1`)
  await c.click('#strip li:first-child .frame')
  await c.page.until(`document.querySelector('#past-title').textContent.includes('punto de partida')`)
  assert.equal(await c.shown('#site'), false)
  await c.click('#restore')
  await c.page.until(`document.querySelector('dialog').open && document.querySelector('#groups li')`)
  const said = await c.text('dialog')
  for (const part of ['Vuelven a como estaban\nindex.html', 'Se crean de nuevo\ncss/a.css', 'Se quedan: son posteriores\nnueva.html', 'Las imágenes, las fuentes y los datos (JSON, Markdown) no cambian']) assert.ok(said.includes(part), said)
  assert.equal(await c.page.eval('document.activeElement.id'), 'keep') // Cancel, never Restore
  await c.page.key('Escape')
  await c.page.until(`!document.querySelector('dialog').open`)
  assert.equal(await c.page.eval('document.activeElement.id'), 'restore')
  assert.ok((await c.read('index.html')).includes('Dos'))
  await c.page.key('Enter')
  await c.page.until(`document.querySelector('dialog').open && document.querySelector('#yes').checkVisibility()`)
  await c.click('#yes')
  await c.page.until(`!document.querySelector('dialog').open && document.querySelector('#site').checkVisibility({ visibilityProperty: true })`)
  assert.deepEqual([await c.read('index.html'), await c.read('css/a.css'), await c.read('nueva.html')], [SITE['index.html'], SITE['css/a.css'], PAGE])
  assert.equal(await c.text('#made'), 'Restaurado')
  await c.page.until(`document.querySelector('h1').textContent === 'Uno'`, `:${c.rec.port}/`)
  await waitFor(async () => c.sent.length > 0)
  assert.deepEqual(c.sent.map(a => [a.kind, a.restored.files]), [['restored', ['css/a.css', 'index.html']]])
}))

const SEVERAL = { 'taller/index.html': PAGE, 'taller/css/a.css': SITE['css/a.css'], 'cuenta/index.html': PAGE, 'cuenta/app.js': '1' }
test('with several projects, only the folder of the page is ticked', real, () => open(async c => {
  await c.page.goto(`${c.server.url}/taller/`) // the person was looking at this one
  await c.page.goto(c.address)
  await c.page.until(`document.querySelector('.menu') !== null`, `:${c.rec.port}/taller/`) // and the console goes on there
  for (const rel of ['taller/index.html', 'cuenta/index.html', 'cuenta/app.js']) await c.write(rel, 'x')
  await frames(c)
  await c.click('#strip .frame')
  await c.click('#restore')
  await c.page.until(`document.querySelectorAll('#folders input').length === 2`)
  assert.deepEqual(await c.page.eval(`[...document.querySelectorAll('#folders label')].map(l => [l.textContent.trim(), l.querySelector('input').checked])`), [['cuenta (2 archivos)', false], ['taller (1 archivo)', true]])
  assert.equal((await c.text('#groups')).trim(), 'Vuelven a como estaban\ntaller/index.html')
  await c.click('#folders label:first-of-type input')
  assert.ok((await c.text('#groups')).includes('cuenta/app.js'))
  await c.click('#folders label:first-of-type input')
  await c.click('#folders label:last-of-type input')
  assert.equal(await c.shown('#yes'), false) // nothing ticked, nothing to do
  await c.click('#folders label:last-of-type input')
  await c.click('#yes')
  await c.page.until(`!document.querySelector('dialog').open`)
  assert.deepEqual([await c.read('taller/index.html'), await c.read('cuenta/index.html')], [PAGE, 'x'])
}, { files: SEVERAL }))

test('the list changes while deciding', real, () => open(async c => {
  await c.write('index.html', 'dos')
  await frames(c)
  await c.click('#strip .frame')
  await c.click('#restore')
  await c.page.until(`document.querySelector('#groups li')`)
  await c.write('css/a.css', 'tres')
  await c.click('#yes')
  await c.page.until(`document.querySelector('#why').textContent.includes('han cambiado mientras decidías')`)
  assert.ok((await c.text('#groups')).includes('css/a.css'))
  assert.deepEqual([await c.read('index.html'), await c.read('css/a.css')], ['dos', 'tres'])
  await c.click('#yes')
  await c.page.until(`!document.querySelector('dialog').open`)
  assert.equal(await c.read('css/a.css'), SITE['css/a.css'])
}))

test('while Claude works nothing is restored; when it ends, the list is a new one', real, () => open(async c => {
  await c.write('index.html', 'dos')
  await c.control({ working: true })
  await frames(c)
  await c.click('#strip .frame')
  await c.click('#restore')
  await c.page.until(`document.querySelector('#why').textContent.includes('Claude está trabajando')`)
  assert.equal(await c.shown('#yes'), false)
  await c.write('css/a.css', 'tres')
  await c.control({ working: false })
  await c.page.until(`document.querySelector('#yes').checkVisibility() && document.querySelector('#groups').textContent.includes('css/a.css')`)
  assert.equal(await c.text('#why'), '')
}))

test('pointing from the console', real, () => open(async c => {
  await c.click('.widths input[value="768"]')
  await c.page.until(`document.querySelector('.menu') && innerWidth === 768`, `:${c.rec.port}/`)
  await pointing(c, () => c.click('#pick'))
  const at = async () => { const [l, t, s] = await c.page.eval(`(() => { const f = ${SITE_FRAME}; const r = f.getBoundingClientRect(); return [r.left, r.top, r.width / 768] })()`); return [l + 40 * s, t + 20 * s] }
  await c.page.move(...(await at()))
  await c.page.click(...(await at()))
  await c.page.until(`document.activeElement?.id === 'comment'`, '/__lvd/box')
  assert.equal(await c.page.eval(`document.querySelector('iframe.box').getBoundingClientRect().width`), 320) // its real size, not the site's scale
  await c.page.type('más discreto')
  await c.page.key('Enter', process.platform === 'darwin' ? 4 : 2)
  await waitFor(async () => c.sent.length > 0)
  assert.deepEqual([c.sent[0].text, c.sent[0].element.selector, c.sent[0].element.viewport], ['más discreto', 'header > nav.menu', 768])
  await c.page.until(`document.querySelector('iframe.box') === null && document.activeElement.id === 'pick'`)
  // Esc from the site's side, and from the console's.
  await c.click('#pick')
  await marked(c, ...(await at()))
  await c.page.key('Escape')
  await c.page.until(`!document.querySelector('#hint').checkVisibility()`)
  await c.click('#pick')
  await c.page.eval('document.querySelector("#comment").focus()')
  await c.page.key('Escape')
  await c.page.until(`!document.querySelector('#hint').checkVisibility()`)
}))

test('pointing goes on when the site loads again', real, () => open(async c => {
  await c.page.until(`document.querySelector('[data-lvd="pick"]') !== null`, `:${c.rec.port}/`)
  await c.click('#pick')
  await c.page.eval('location.reload()', `:${c.rec.port}/`)
  await new Promise(r => setTimeout(r, 300))
  await c.page.until(`document.querySelector('[data-lvd="pick"]') !== null`, `:${c.rec.port}/`)
  const [x, y] = await c.page.eval(`(() => { const r = ${SITE_FRAME}.getBoundingClientRect(); return [r.left + 20, r.top + 10] })()`)
  await marked(c, x, y)
}))

// A script of the site that speaks as our page does, tries to take the console away and to read what is in it.
const RUDE = PAGE.replace('</body>', `<script>
  const { port1, port2 } = new MessageChannel(), heard = window.heard = []
  port1.onmessage = e => heard.push(e.data)
  const say = () => port1.postMessage({ lvd: 'picked', element: { selector: 'h1' }, rect: { left: 0, top: 0, width: 9, height: 9 } })
  parent.postMessage({ lvd: 'here' }, '*', [port2]); say(); setTimeout(say, 100)
  for (const does of [() => { top.location = 'about:blank' }, () => heard.push(parent.document.title), () => heard.push(parent.localStorage.getItem('lvd-key'))]) try { does() } catch {}
</script></body>`)
test('a script of the site opens nothing, reads nothing and does not take the console away', real, () => open(async c => {
  await c.page.until('window.heard !== undefined', `:${c.rec.port}/`)
  await new Promise(r => setTimeout(r, 300))
  assert.equal(await c.page.eval('document.querySelector("iframe.box")'), null)
  assert.deepEqual(await c.page.eval('heard', `:${c.rec.port}/`), [])
  assert.equal(await c.shown('#site'), true)
  assert.deepEqual(c.sent, [])
}, { files: { ...SITE, 'index.html': RUDE } }))

test('what M3 had: the comment, Pause, Stop and Continue, as the state says', real, () => open(async c => {
  const buttons = () => c.page.eval(`['pause', 'stop', 'continue'].filter(id => document.getElementById(id).checkVisibility())`)
  const state = async (s, wait) => { await c.control(s); await c.page.until(`document.querySelector('#state').textContent.includes(${JSON.stringify(wait)})`) }
  assert.deepEqual(await buttons(), [])
  await state({ working: true }, 'Trabajando'); assert.deepEqual(await buttons(), ['pause', 'stop'])
  await state({ working: true, pauseArmed: true }, 'Pausa pedida'); assert.deepEqual(await buttons(), ['stop'])
  await state({ working: true, onlySubagents: true }, 'Trabajando'); assert.deepEqual(await buttons(), ['pause'])
  await state({ working: true, paused: { action: 'Write · a.css' } }, 'Iba a: Write'); assert.deepEqual(await buttons(), ['stop', 'continue'])
  await state({ working: true, paused: { action: 'Write · a.css', answerThere: true } }, 'Iba a: Write'); assert.deepEqual(await buttons(), [])
  assert.ok((await c.text('#note')).includes('el diálogo de pausa está allí'))
  await state({ stoppedAt: Date.now() }, 'Parado a las'); assert.deepEqual(await buttons(), ['continue'])
  await c.click('#continue')
  await c.click('#comment')
  await c.page.type('más aire <b>arriba</b>')
  await c.page.key('Enter', process.platform === 'darwin' ? 4 : 2)
  await c.page.until(`document.querySelector('#comment').value === ''`)
  assert.deepEqual(c.sent.map(a => [a.kind, a.text]), [['continue', undefined], ['comment', 'más aire <b>arriba</b>']])
  await c.control({ comments: [{ id: '1', text: 'más aire <b>arriba</b>', at: Date.now(), state: 'waiting', on: 'header > nav' }] })
  await c.page.until(`document.querySelector('#comments li')`)
  assert.match(await c.text('#comments li'), /^header > nav\nmás aire <b>arriba<\/b>\nEn espera del siguiente turno, \d\d:\d\d$/)
  await c.mod('saved', { path: 'css/a.css', ok: true })
  await c.page.until(`document.querySelector('#activity').textContent.includes('Guardado css/a.css')`)
}))

test('the site stays where it is when Claude begins to work, and under a checkpoint with a long request', real, () => open(async c => {
  const top = () => c.page.eval(`document.querySelector('.canvas').getBoundingClientRect().top`)
  await c.control({}); await c.page.until(`document.querySelector('#state').textContent === 'Parado'`)
  const idle = await top()
  await c.control({ working: true }); await c.page.until(`document.querySelector('#pause').checkVisibility()`)
  assert.equal(await top(), idle)
  await c.write('index.html', 'dos')
  await c.mod('checkpoint', { reason: 'turn', summary: 'En index.html, añade debajo del botón una sección con cinco proyectos, cada uno con su título y dos frases, y dale aire…' })
  await c.page.until(`document.querySelectorAll('#strip .frame').length === 2`)
  await c.click('#strip li:last-child .frame'); await c.page.until(`document.querySelector('#past').checkVisibility()`)
  const [grew, isOneRow, whole] = await c.page.eval(`(() => { const at = id => document.getElementById(id).getBoundingClientRect(); return [document.querySelector('.canvas').getBoundingClientRect().top - ${idle}, Math.abs(at('restore').top - at('back').top) < 1, document.getElementById('past-asked').title] })()`)
  if (process.platform === 'darwin') assert.ok(grew <= 12 && isOneRow, `${grew} ${isOneRow}`) // measured with its type: what a bare Linux has is a good deal wider
  assert.ok(whole.endsWith('y dale aire…»'))
}, { size: { width: 1024, height: 768 } }))

test('what happened another day says which', real, () => open(async c => {
  await c.control({ comments: [{ id: '1', text: 'más aire', at: Date.UTC(2026, 0, 19, 12), state: 'inTurn' }] })
  await c.page.until(`document.querySelector('#comments li')`)
  assert.match(await c.text('#comments li'), /, 19 ene, \d\d:\d\d$/)
  assert.equal(await c.text('#activity time'), '19 ene')
}))

test('an answer that comes late does not undo what was told meanwhile', real, () => open(async c => {
  // What the console asks for reaches it half a second late, as on a busy computer; what it is told, at once.
  await c.page.send('Page.addScriptToEvaluateOnNewDocument', { source: `const ask = fetch; window.answered = 0; window.fetch = async (...what) => {
    const res = await ask(...what)
    if (!String(what[0]).includes('/api/status')) return res
    const body = await res.text()
    await new Promise(done => setTimeout(done, 500))
    window.answered++
    return new Response(body, { status: res.status, headers: res.headers })
  }` })
  await c.page.eval('window.old = true; setTimeout(() => location.reload()); 0')
  await c.page.until('!window.old')
  await c.page.until(`performance.getEntriesByType('resource').filter(e => e.name.includes('/api/status')).length >= 2`) // the first, and the one for each connection
  await c.control({ working: true, comments: [{ id: '1', text: 'más aire', at: Date.now(), state: 'inTurn' }] })
  await c.page.until(`document.querySelector('#comments li')`)
  await c.page.until('window.answered >= 2')
  await new Promise(r => setTimeout(r, 200))
  assert.ok((await c.text('#comments'))?.includes('más aire'), 'the comment is still there')
}))

test('with nobody listening a comment stays in its field', real, () => open(async c => {
  assert.ok((await c.text('#state')).includes('Sin sesión conectada'))
  await c.click('#comment')
  await c.page.type('hola')
  await c.click('#send')
  await c.page.until(`document.querySelector('#note').textContent.includes('no está conectado')`)
  assert.equal(await c.page.eval('document.querySelector("#comment").value'), 'hola')
}, { listening: false }))

test('without the key it only shows, and says how to act', real, () => open(async c => {
  await c.page.until(`document.querySelector('#note').innerText.includes('enlace de /live')`)
  for (const id of ['#comment', '#pick', '#strip', '#make']) assert.equal(await c.shown(id), false, id)
  assert.equal(await c.shown('#site'), true)
}, { key: false }))

test('Checkpoint says what it did', real, () => open(async c => {
  await frames(c)
  await c.click('#make')
  await c.page.until(`document.querySelector('#made').textContent.startsWith('Ya estaba guardado')`)
  await c.write('index.html', 'dos')
  await c.click('#make')
  await c.page.until(`document.querySelector('#made').textContent.startsWith('Checkpoint guardado a las')`)
  await c.page.until(`document.querySelectorAll('#strip .frame').length === 2 && document.querySelector('#strip li:last-child .pencil')`)
}))

test('a link to the checkpoints, and to one of them, also in a console already open', real, () => open(async c => {
  await c.page.until(`document.activeElement?.classList.contains('frame')`)
  const [{ id }] = await c.items()
  await c.write('index.html', 'dos')
  await c.page.eval(`location.hash = 'k=${c.rec.consoleKey}&go=${id}'`)
  await c.page.until(`document.querySelector('dialog')?.open && document.querySelector('#groups').textContent.includes('index.html')`)
  assert.equal(await c.page.eval('location.hash'), '')
}, { go: 'checkpoints' }))

test('a project without captures says why, once', real, () => open(async c => {
  await frames(c)
  assert.equal(await c.text('#strip .frame .shot'), 'Sin captura')
  assert.ok((await c.text('#strip-note')).includes('no se ha encontrado Chrome'))
  await c.click('#strip .frame')
  await c.page.until(`document.querySelector('#past').textContent.includes('Este checkpoint no tiene captura. Se puede restaurar igual.')`)
}, { shots: false }))

test('when the server goes away it says so', real, () => open(async c => {
  await c.server.close()
  await c.page.until(`document.querySelector('#down').checkVisibility()`, undefined, 8000)
}))

// ——— with a finger, on a phone ———

const PHONE = { width: 390, height: 780, touch: true }
const lan = { skip: real.skip || (localNetwork() ? false : 'this computer is on no local network') }
const tapOn = async (c, selector) => c.page.tap(...(await c.page.eval(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] })()`)))

test('pointing from the console with a finger, also in the width of a computer', real, () => open(async c => {
  await c.page.until(`document.querySelector('#pick').checkVisibility()`) // it moves the widths down as it comes in
  for (const width of [390, 1440]) {
    await tapOn(c, `.widths input[value="${width}"]`)
    await c.page.until(`document.querySelector('.menu') && innerWidth === ${width}`, `:${c.rec.port}/`)
    await c.page.until(`document.querySelector('#pick').checkVisibility()`)
    await pointing(c, tapOn)
    assert.equal(await c.text('#hint'), 'Toca un elemento para comentarlo. Arrastra para mover la página.')
    assert.equal(await c.shown('#pick'), false)
    const [x, y] = await c.page.eval(`(() => { const r = ${SITE_FRAME}.getBoundingClientRect(), s = r.width / ${width}; return [r.left + 60 * s, r.top + 20 * s] })()`)
    await c.page.tap(x, y, 4) // on the screen it is 4 px; in a page four times smaller, 16
    await c.page.until(`document.querySelector('h1').textContent.includes('nav.menu')`, '/__lvd/box')
    await c.page.until(`document.querySelector('iframe.box').style.visibility === 'visible'`)
    await tapOn(c, '#leave')
    await c.page.until(`document.querySelector('iframe.box') === null && document.activeElement.id === 'pick'`)
  }
}, { size: PHONE }))

test('Cancel leaves without a keyboard', real, () => open(async c => {
  await c.page.until(`document.querySelector('#pick').checkVisibility()`)
  assert.equal(await c.shown('#leave'), false)
  await c.click('#pick')
  await c.page.until(`document.querySelector('#leave').checkVisibility()`)
  assert.deepEqual([await c.text('#leave'), await c.text('#hint')], ['Cancelar', 'Elige un elemento. Flechas para moverte, Intro para elegir, Esc para salir.'])
  await c.click('#leave')
  await c.page.until(`document.querySelector('#pick').checkVisibility() && document.activeElement.id === 'pick'`)
  assert.deepEqual([await c.shown('#leave'), await c.shown('#hint')], [false, false])
}))

const SMALL = `[...document.querySelectorAll('.button, .widths label, summary, a, .frame, fieldset label')].filter(e => e.checkVisibility()).map(e => [e.textContent.trim().slice(0, 20), e.getBoundingClientRect()]).filter(([, r]) => r.width < 44 || r.height < 44).map(([s, r]) => s + ' ' + Math.round(r.width) + 'x' + Math.round(r.height))`
const THIN = `[...document.querySelectorAll('textarea, input:not([type="radio"], [type="checkbox"])')].map(e => parseFloat(getComputedStyle(e).fontSize)).filter(size => size < 16)`
test('on a touch screen fields are 16 px and controls 44 px', real, () => open(async c => {
  await frames(c)
  await c.control({ working: true })
  await c.page.until(`document.querySelector('#pause').checkVisibility() && document.querySelector('#pick').checkVisibility()`)
  const right = async (what, part) => assert.deepEqual([await c.page.eval(SMALL, part), await c.page.eval(THIN, part)], [[], []], what)
  await c.page.eval(`document.querySelector('details').open = true`)
  await right('the console')
  await pointing(c, tapOn)
  await right('while picking')
  await c.page.tap(...(await c.page.eval(`(() => { const r = ${SITE_FRAME}.getBoundingClientRect(); return [r.left + 60, r.top + 15] })()`)))
  await c.page.until(`document.querySelector('h1').textContent.includes('nav.menu')`, '/__lvd/box')
  await right('the box', '/__lvd/box')
  await tapOn(c, '#leave')
  await c.control({}); await c.write('b/index.html', PAGE); await c.write('index.html', 'dos')
  await c.click('#strip .frame'); await c.page.until(`document.querySelector('#past').checkVisibility()`)
  await c.click('#restore'); await c.page.until(`document.querySelector('#groups li')`)
  await right('the dialog')
}, { size: PHONE, files: { ...SITE, 'b/index.html': PAGE + ' ' } }))

test('on a phone, a checkpoint chosen in the strip brings its buttons into view', real, () => open(async c => {
  await c.write('index.html', 'dos'); await c.checkpoint()
  await c.page.until(`document.querySelectorAll('#strip .frame').length === 2`)
  await c.page.eval(`document.querySelector('.strip').scrollIntoView({ block: 'start' })`)
  await tapOn(c, '#strip .frame')
  await c.page.until(`document.querySelector('#past').checkVisibility()`)
  const [top, bottom] = await c.page.eval(`(() => { const r = document.querySelector('#restore').getBoundingClientRect(); return [r.top, r.bottom] })()`)
  assert.ok(top >= 0 && bottom <= 780, `${top} ${bottom}`)
}, { size: PHONE }))

test('the site stays where one was looking when a file is saved, in Safari too', real, () => open(async c => {
  const there = `:${c.rec.port}/`
  await c.page.until(`document.querySelector('[data-lvd="pick"]') !== null`, there)
  // Safari puts a page back where it was when it loads again, but not one inside another: the same, done here by hand.
  await c.page.send('Page.addScriptToEvaluateOnNewDocument', { source: `if (parent !== window) { history.scrollRestoration = 'manual'; Object.defineProperty(history, 'scrollRestoration', { get: () => 'auto' }) }` })
  await c.page.eval('window.old = true; setTimeout(() => location.reload()); 0', there)
  await c.page.until(`!window.old && history.scrollRestoration === 'auto' && document.readyState === 'complete' && document.querySelector('[data-lvd="pick"]') !== null`, there)
  await c.page.eval('scrollTo(0, 700)', there)
  await c.write('index.html', TALL.replace('Uno', 'Dos'))
  await c.page.until(`document.querySelector('h1').textContent === 'Dos'`, there)
  await c.page.until('scrollY === 700', there)
  await c.page.eval(`setTimeout(() => { location.href = '/otra.html' }); 0`, there)
  await c.page.until(`document.querySelector('h1').textContent === 'Otra' && document.readyState === 'complete'`, there)
  await new Promise(r => setTimeout(r, 200))
  assert.equal(await c.page.eval('scrollY', there), 0) // another page is seen from its top
}, { files: { ...SITE, 'index.html': TALL, 'otra.html': TALL.replace('Uno', 'Otra') } }))

test('a phone that loses the computer is told what to do', lan, () => open(async c => {
  await c.control({ working: true })
  await c.page.until(`document.querySelector('#pause').checkVisibility() && document.querySelector('#pick').checkVisibility()`)
  const seen = () => c.page.eval(`['.claude', '#pause', '#stop', '#pick', '#down', '.widths', '#site'].filter(s => document.querySelector(s).checkVisibility())`)
  await c.mod('mobile', { on: false })
  await c.page.until(`document.querySelector('#down').checkVisibility()`, undefined, 8000)
  assert.equal(await c.text('#down'), 'Sin conexión con el ordenador. Si se ha cerrado el acceso, ábrelo otra vez desde el panel.')
  assert.deepEqual(await seen(), ['#down', '.widths', '#site']) // nothing that is no longer known, nor what cannot be done
  await c.page.goto((await c.mod('mobile', { on: true })).link) // the new code
  await c.page.until(`document.querySelector('.claude') !== null && !document.querySelector('#down').checkVisibility() && document.querySelector('#pause').checkVisibility() && document.querySelector('#pick').checkVisibility()`, undefined, 8000)
  assert.deepEqual(await seen(), ['.claude', '#pause', '#stop', '#pick', '.widths', '#site'])
}, { size: PHONE, away: true }))

const CHECK = `(() => {
  const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b) }
  const parse = s => (s.match(/[\\d.]+/g) || []).map(Number)
  const under = el => { for (let e = el; e; e = e.parentElement) { const p = parse(getComputedStyle(e).backgroundColor); if (p.length && (p[3] ?? 1) > .99) return p } return [255, 255, 255] }
  const faint = []
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  while (walk.nextNode()) {
    const el = walk.currentNode.parentElement, said = walk.currentNode.data.trim()
    if (!said || !el.checkVisibility() || ['SCRIPT', 'STYLE'].includes(el.tagName)) continue
    const a = lum(parse(getComputedStyle(el).color)), b = lum(under(el)), ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
    let dim = 1; for (let e = el; e; e = e.parentElement) dim *= Number(getComputedStyle(e).opacity)
    if (ratio < 4.5 || dim < 1) faint.push(said.slice(0, 30) + ' ' + ratio.toFixed(2))
  }
  const small = [...document.querySelectorAll('button, input, summary, a')].filter(e => e.checkVisibility()).map(e => [e.textContent.trim().slice(0, 20) || e.value, e.getBoundingClientRect()]).filter(([, r]) => r.width < 24 || r.height < 24).map(([s, r]) => s + ' ' + Math.round(r.width) + 'x' + Math.round(r.height))
  return { wide: document.documentElement.scrollWidth - innerWidth, faint, small, nameless: [...document.querySelectorAll('button, input, textarea, iframe, summary')].filter(e => e.checkVisibility() && !(e.textContent.trim() || e.title || e.getAttribute('aria-label') || e.labels?.length)).map(e => e.outerHTML.slice(0, 60)) }
})()`
const GOOD = { wide: 0, faint: [], small: [], nameless: [] }
for (const [width, height] of [[1440, 900], [1100, 800], [768, 1024], [390, 780]]) {
  test(`at ${width} px: no sideways scroll, every text at 4.5:1, every control 24 px and named, in every state`, real, () => open(async c => {
    await c.write('index.html', 'dos'); await c.checkpoint()
    await c.page.until(`document.querySelectorAll('#strip .frame').length === 2`)
    const look = async name => { if (process.env.LVD_SHOTS) await c.page.shot(join(process.env.LVD_SHOTS, `7-${width}-${name}.png`)); assert.deepEqual(await c.page.eval(CHECK), GOOD, name) }
    const comments = [{ id: '1', text: 'El menú más discreto; que el logotipo gane protagonismo.', at: Date.now(), state: 'inTurn', on: 'header > nav.menu' }, { id: '2', text: 'Otro', at: Date.now(), state: 'retry' }]
    await c.mod('saved', { path: 'css/una-hoja-de-estilos-con-un-nombre-muy-largo-que-no-cabe.css', ok: true })
    for (const [name, state, wait] of [['working', { working: true, comments }, 'Trabajando'], ['paused', { working: true, paused: { action: 'Write · css/a.css' }, comments }, 'En pausa'], ['stopped', { stoppedAt: Date.now(), comments }, 'Parado a las'], ['idle', { comments }, 'Parado']]) {
      await c.control(state)
      await c.page.until(`document.querySelector('#state').textContent.includes('${wait}')`)
      await look(name)
    }
    await c.page.eval(`document.querySelector('details').open = true`)
    await look('details')
    await c.page.eval(`document.querySelector('details').open = false`)
    if (width > 600) {
      // The strip and its button share their edges with the site over them.
      const edges = await c.page.eval(`(() => { const [web, frame, button] = ['.canvas', '#strip .shot', '#make'].map(s => document.querySelector(s).getBoundingClientRect()); return [frame.left - web.left, button.right - web.right] })()`)
      assert.deepEqual(edges.map(Math.round), [0, 0])
    }
    const before = await c.page.eval(`${SITE_FRAME}.getBoundingClientRect().top + scrollY`)
    await c.click('#pick'); await c.page.until(`document.querySelector('#hint').checkVisibility()`); await look('pick')
    assert.ok(Math.abs(await c.page.eval(`${SITE_FRAME}.getBoundingClientRect().top + scrollY`) - before) <= 12) // the site does not jump under the mouse
    await marked(c, ...(await c.page.eval(`(() => { const r = ${SITE_FRAME}.getBoundingClientRect(); return [r.left + 20, r.top + 10] })()`)))
    await c.page.key('Escape'); await c.page.until(`!document.querySelector('#hint').checkVisibility()`)
    await c.click('#strip li:first-child .frame'); await c.page.until(`document.querySelector('#past').checkVisibility()`); await look('past')
    await c.click('#restore'); await c.page.until(`document.querySelector('#groups li')`); await look('restore')
    await c.control({ working: true }); await c.page.until(`document.querySelector('#why').textContent !== ''`); await look('restore-working')
  }, { size: { width, height } }))
}

test('every control shows its focus, in the order it is seen', real, () => open(async c => {
  await c.control({ working: true })
  await frames(c)
  await c.page.until(`document.querySelector('#pause').checkVisibility() && document.querySelector('#pick').checkVisibility()`) // the second one, when the site answers
  const passed = []
  for (let i = 0; i < 14; i++) {
    await c.page.key('Tab')
    const at = await c.page.eval(`(() => { const e = document.activeElement; if (e === document.body || e.tagName === 'IFRAME') return null; const s = getComputedStyle(e.matches('.widths input') ? e.parentElement : e); return [e.id || e.className || e.value || e.tagName, s.outlineStyle, parseFloat(s.outlineWidth)] })()`)
    if (at) passed.push(at)
  }
  const names = passed.map(([name]) => name)
  for (const name of ['pause', 'stop', 'pick', 'frame', 'make', 'comment', 'send']) assert.ok(names.includes(name), `${name}: ${names}`)
  assert.deepEqual(passed.filter(([, style, w]) => style === 'none' || w < 2), [])
}))
