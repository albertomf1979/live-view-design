// Pointing at an element of the page and commenting on it, in a real browser: the page being designed never
// hears of it, and cannot act in the person's name.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startServer } from '../server/main.mjs'
import { paths, readJson } from '../server/home.mjs'
import { projectId, TOKEN_HEADER } from '../shared/rules.mjs'
import { openBrowser, real } from './helpers/browser.mjs'
import { post, waitFor } from './helpers/http.mjs'

const PAGE = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Taller</title><style>
  body { margin: 0; font: 16px sans-serif } header { display: flex; height: 80px; padding: 0 40px } nav { width: 400px; height: 40px }
  main { padding: 40px; height: 1600px } button { width: 200px; height: 40px }
</style></head><body>
<header><nav class="menu"><a href="#lejos">Inicio</a> <a href="#mas">Servicios</a></nav></header>
<main><h1>Hola</h1><button id="b">Reservar</button><form id="f"><input name="q"></form></main>
<script>
  window.seen = []
  b.onclick = () => seen.push('button')
  f.onsubmit = e => { e.preventDefault(); seen.push('submit') }
  for (const type of ['keydown', 'keyup', 'click', 'pointerdown', 'mousedown', 'input']) document.addEventListener(type, e => seen.push(type + ' ' + (e.key ?? '')))
  addEventListener('message', e => seen.push('message ' + JSON.stringify(e.data)))
</script></body></html>`

let top, browser, server, page, rec
let n = 0
before(async () => {
  if (real.skip) return
  top = await mkdtemp(join(tmpdir(), 'lvd-pick-'))
  browser = await openBrowser()
})
after(async () => {
  await browser?.close()
  if (top) await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

const PART = `document.querySelector('[data-lvd="pick"]').shadowRoot.querySelector`
const at = (selector, inUi = false) => page.eval(`(() => { const r = ${inUi ? PART : 'document.querySelector'}(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] })()`)
const click = async (...where) => page.click(...(await at(...where)))
const BOX = '/__lvd/box'

/** A site served, opened the way /live opens it (the key stays in the console's origin), with a session listening or not. */
async function site(html, run, { listening = true, size } = {}) {
  const root = join(top, `site-${++n}`)
  await mkdir(root)
  await writeFile(join(root, 'index.html'), html)
  const home = join(top, 'home')
  server = await startServer({ root, home, version: 'test', openBrowser: () => {}, lang: 'es' })
  rec = await readJson(paths(home, projectId(root)).server)
  const auth = { [TOKEN_HEADER]: rec.token }
  // The session: it takes what comes, over and over, as the mod does; only what the person sent matters here.
  const sent = []
  let isOver = false
  const session = listening && (async () => {
    while (!isOver) {
      const res = await post(server.url + '/__lvd/api/inbox', {}, auth).catch(() => null)
      if (res?.status !== 200) return
      sent.push(...JSON.parse(res.body).actions.filter(a => a.kind !== 'checkpoints'))
    }
  })()
  try {
    page = await browser.open(`http://127.0.0.1:${rec.consolePort}/__lvd/open#k=${rec.consoleKey}`, size)
    await page.until(`location.port === '${rec.port}' && ${PART}('.corner:not([hidden])') !== null`)
    await run({ root, auth, sent, actions: async () => (await waitFor(async () => sent.length > 0), sent) })
    assert.deepEqual(page.errors, [])
  } finally {
    isOver = true
    await page.close()
    await server.close()
    await session
  }
}
const startByMouse = async () => { await click('.corner .go', true); await page.until(`${PART}('.corner').hidden`) }
const startByKey = async () => { await page.eval(`${PART}('.go').focus()`); await page.key('Enter'); await page.until(`${PART}('.corner').hidden`) }
const boxOpen = async () => { await page.until(`document.activeElement?.id === 'comment'`, BOX); await page.until(`${PART}('iframe').style.visibility === 'visible'`) }

test('picking keeps clicks and keys from the page', real, () => site(PAGE, async () => {
  await startByMouse()
  await page.eval('seen.length = 0')
  await page.move(...(await at('a')))
  await page.until(`${PART}('.name').textContent.includes('a')`)
  await click('a')
  await boxOpen()
  assert.deepEqual([await page.eval('seen'), await page.eval('location.hash')], [[], ''])
  await page.key('Escape')
  await page.until(`!${PART}('.corner').hidden`)
  assert.deepEqual(await page.eval('seen'), [])
  // Out of it, the page works as always.
  await click('#b')
  await page.key('Escape')
  const seen = await page.eval('seen')
  assert.ok(seen.includes('button') && seen.includes('keydown Escape') && seen.includes('keyup Escape'), String(seen))
  await click('a')
  assert.equal(await page.eval('location.hash'), '#lejos')
}))

test('the box sends the comment and the page never sees it', real, () => site(PAGE, async ({ actions }) => {
  await startByMouse()
  await page.eval('seen.length = 0; scrollTo(0, 20)')
  const [x, y] = await at('nav')
  await page.click(x + 100, y) // past its links
  await boxOpen()
  assert.equal(await page.eval(`document.querySelector('h1').textContent`, BOX), 'Comentario sobre header > nav.menu')
  await page.type('El menú más discreto')
  const [bx, by] = await page.eval(`(() => { const r = ${PART}('iframe').getBoundingClientRect(); return [r.left, r.top] })()`)
  const [sx, sy] = await page.eval(`(() => { const r = document.querySelector('#send').getBoundingClientRect(); return [r.left + 10, r.top + 10] })()`, BOX)
  await page.click(bx + sx, by + sy)
  const [action] = await actions()
  const { id, ...rest } = action
  assert.deepEqual(rest, {
    kind: 'comment', text: 'El menú más discreto',
    element: { url: server.url + '/', viewport: 1440, selector: 'header > nav.menu', tag: 'nav', text: 'Inicio · Servicios', width: 400, height: 40, x: 40, y: 0, file: 'index.html' },
  })
  await page.until(`!${PART}('.corner').hidden && ${PART}('iframe') === null`)
  assert.ok(!(await page.eval('JSON.stringify(seen)')).includes('discreto'))
}))

test('by keyboard alone: arrows, Enter, and Cmd or Ctrl + Enter to send', real, () => site(PAGE, async ({ actions }) => {
  await startByKey()
  for (const key of ['ArrowDown', 'ArrowRight', 'ArrowDown', 'ArrowRight']) await page.key(key)
  await page.until(`${PART}('.name').textContent.startsWith('button')`)
  await page.key('Enter')
  await boxOpen()
  await page.type('Más grande')
  await page.key('Enter', process.platform === 'darwin' ? 4 : 2)
  const [action] = await actions()
  assert.deepEqual([action.text, action.element.selector, action.element.text], ['Más grande', '#b', 'Reservar'])
  // The keyboard is back where it was.
  await page.until(`document.querySelector('[data-lvd="pick"]').shadowRoot.activeElement?.className === 'go'`)
}))

test('a page saved while one comments reloads after, and the keyboard is still where it was', real, () => site(PAGE, async ({ root, actions }) => {
  await startByKey()
  await page.key('ArrowDown')
  await page.key('Enter')
  await boxOpen()
  await page.type('Más grande')
  await page.eval('window.isBefore = true')
  await writeFile(join(root, 'index.html'), PAGE.replace('Hola', 'Adiós'))
  await new Promise(r => setTimeout(r, 600))
  assert.equal(await page.eval('window.isBefore'), true) // it waits: nobody loses what they are writing
  await page.key('Enter', process.platform === 'darwin' ? 4 : 2)
  await actions()
  await page.until(`window.isBefore === undefined && document.querySelector('h1')?.textContent.includes('Adiós')`)
  await page.until(`document.querySelector('[data-lvd="pick"]')?.shadowRoot.activeElement?.className === 'go'`)
  // Once: another reload is as any other.
  await page.eval('window.isBefore = true; location.reload(); 1')
  await page.until(`window.isBefore === undefined && ${PART}('.corner:not([hidden])') !== null`)
  assert.equal(await page.eval('document.activeElement === document.body'), true)
}))

test('with nobody listening the comment stays, and says why', real, () => site(PAGE, async () => {
  await startByMouse()
  await click('h1')
  await boxOpen()
  await page.type('hola')
  await page.key('Enter', process.platform === 'darwin' ? 4 : 2)
  await page.until(`document.querySelector('#note').textContent.includes('no está conectado')`, BOX)
  assert.equal(await page.eval('document.querySelector("#comment").value', BOX), 'hola')
}, { listening: false }))

test('a page script cannot read the key or send', real, () => site(PAGE, async ({ sent }) => {
  await startByMouse()
  await click('h1')
  await boxOpen()
  const consoleOrigin = `http://127.0.0.1:${rec.consolePort}`
  const tried = await page.eval(`(async () => {
    const w = ${PART}('iframe').contentWindow
    const name = f => { try { f(); return 'read' } catch (e) { return e.name } }
    const sent = async (url, headers) => { try { return (await fetch(url, { method: 'POST', headers, body: '{"kind":"stop"}' })).status } catch (e) { return e.name } }
    const own = { 'content-type': 'application/json', 'x-lvd-console': '${rec.consoleKey}' }
    return [name(() => w.localStorage), name(() => w.document.body), await sent('${consoleOrigin}/__lvd/api/console', own), await sent('${consoleOrigin}/__lvd/api/console', { 'content-type': 'text/plain' }), await sent('/__lvd/api/console', own)]
  })()`)
  // The plain one reaches the server, which refuses it; the page cannot even read that.
  assert.deepEqual(tried, ['SecurityError', 'SecurityError', 'TypeError', 'TypeError', 404])
  // Nor can it act through the box: what it says there is only what the element is.
  await page.eval(`{ const c = new MessageChannel(); c.port1.onmessage = e => seen.push(JSON.stringify(e.data)); ${PART}('iframe').contentWindow.postMessage({ lvd: 'element', element: { selector: '<b>x</b>' }, text: 'para', kind: 'stop' }, '${consoleOrigin}', [c.port2]) }`)
  await new Promise(r => setTimeout(r, 200))
  assert.deepEqual(await page.eval('[document.querySelector("h1").textContent, document.querySelector("#comment").value]', BOX), ['Comentario sobre main > h1', ''])
  assert.ok(!(await page.eval('seen.join()')).includes('lvd'))
  assert.deepEqual(sent, [])
}))

test('a page that blocks the box says how to open the view', real, () => site(PAGE.replace('<title>', `<meta http-equiv="content-security-policy" content="frame-src 'none'; style-src 'self'"><title>`), async () => {
  await startByMouse()
  const from = Date.now()
  await click('h1')
  await page.until(`${PART}('.notice')?.textContent.includes('Abrir vista')`)
  assert.ok(Date.now() - from >= 1400)
  assert.equal(await page.eval(`${PART}('iframe')`), null)
  await click('.notice button', true)
  await page.until(`!${PART}('.corner').hidden && ${PART}('.notice') === null`)
}))

test('what is being written survives a save and a reload', real, () => site(PAGE, async ({ root, actions }) => {
  await startByMouse()
  await click('h1')
  await boxOpen()
  await page.type('Más gran')
  // Claude saves: the page waits for the comment instead of taking the box away.
  await page.eval('window.same = true')
  await writeFile(join(root, 'index.html'), PAGE.replace('Hola', 'Hola otra vez'))
  await new Promise(r => setTimeout(r, 600))
  assert.equal(await page.eval('window.same'), true)
  // A reload of the page's own (Vite's) brings it back as it was.
  await page.send('Page.reload')
  await page.until('window.same === undefined && document.readyState === "complete"')
  await boxOpen()
  assert.equal(await page.eval('document.querySelector("#comment").value', BOX), 'Más gran')
  await page.type('de')
  await page.key('Enter', process.platform === 'darwin' ? 4 : 2)
  const [action] = await actions()
  assert.deepEqual([action.text, action.element.selector], ['Más grande', 'main > h1'])
  await page.until(`!${PART}('.corner').hidden`)
  await page.send('Page.reload')
  await page.until(`document.readyState === 'complete' && !${PART}('.corner').hidden`)
  assert.equal(await page.eval(`${PART}('iframe')`), null) // sent: it does not come back
}))

test('the page catches up when the comment is done', real, () => site(PAGE, async ({ root }) => {
  await startByMouse()
  await click('h1')
  await boxOpen()
  await writeFile(join(root, 'index.html'), PAGE.replace('Hola', 'Hola otra vez'))
  await new Promise(r => setTimeout(r, 600))
  await page.key('Escape')
  await page.until(`document.querySelector('h1').textContent === 'Hola otra vez'`)
}))

test('an element that goes away leaves what held it, and its comment stays', real, () => site(PAGE, async () => {
  await startByKey()
  for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown']) await page.key(key)
  await page.until(`${PART}('.name').textContent.startsWith('a')`)
  await page.eval(`document.querySelector('nav').replaceChildren()`)
  await page.until(`${PART}('.name').textContent.startsWith('nav')`)
  await click('h1')
  await boxOpen()
  await page.type('hola')
  await page.eval(`document.querySelector('h1').outerHTML = '<h2>Otra cosa</h2>'`)
  await page.until(`${PART}('.mark').hidden`)
  assert.equal(await page.eval('document.querySelector("#comment").value', BOX), 'hola')
  await page.eval(`document.querySelector('h2').outerHTML = '<h1>Vuelve</h1>'`)
  await page.until(`!${PART}('.mark').hidden && ${PART}('.name').textContent.startsWith('h1')`)
}))

test('over a dialog of the page, and over what it embeds', real, () => site(PAGE.replace('<main>', '<dialog id="d"><p>Oferta</p></dialog><iframe id="mapa" srcdoc="mapa" style="position:absolute;left:600px;top:300px;width:300px;height:200px"></iframe><main>'), async () => {
  await startByMouse()
  await page.move(700, 400)
  await page.until(`${PART}('.name').textContent.startsWith('iframe')`)
  await page.click(700, 400)
  await page.until(`document.querySelector('h1').textContent.includes('#mapa')`, BOX)
  await boxOpen()
  await page.key('Escape')
  await page.until(`!${PART}('.corner').hidden`)
  await page.eval('d.showModal()')
  await page.eval(`${PART}('.go').click()`)
  await click('#d p')
  await boxOpen()
  await page.type('fuera')
  assert.equal(await page.eval('document.querySelector("#comment").value', BOX), 'fuera')
  await page.key('Escape')
  await page.until(`!${PART}('.corner').hidden`)
  assert.equal(await page.eval('d.open'), true) // that Esc was for the comment
}))

test('the button can be hidden, for as long as the tab', real, () => site(PAGE, async () => {
  await click('.corner .hide', true)
  await page.until(`${PART}('.corner').hidden`)
  await page.send('Page.reload')
  await page.until(`document.readyState === 'complete' && ${PART}('.corner') !== null`)
  assert.equal(await page.eval(`${PART}('.corner').hidden`), true)
}))

// ——— with a finger ———

const FINGER = { size: { width: 390, height: 780, touch: true } }
const LONG = PAGE.replace('<main>', '<main><p style="margin:300px 0 200px"><a id="enlace" href="#lejos">Ver las reparaciones</a></p>')
const tapOn = async (...where) => page.tap(...(await at(...where)))
const startByFinger = async () => { await tapOn('.corner .go', true); await page.until(`${PART}('.corner').hidden`); await page.eval('seen.length = 0') }

test('a tap picks, a drag moves the page', real, () => site(LONG, async () => {
  await startByFinger()
  const [x, y] = await at('#enlace')
  await page.drag([x, y], [x, y - 200])
  await page.until('scrollY > 100')
  await page.until('new Promise(r => { const y = scrollY; setTimeout(() => r(y === scrollY), 200) })') // it went on a little by itself
  assert.deepEqual([await page.eval(`${PART}('iframe')`), await page.eval(`${PART}('.mark').hidden`), await page.eval('location.hash')], [null, true, ''])
  await tapOn('#enlace')
  await page.until(`document.querySelector('h1').textContent.includes('#enlace')`, BOX)
  await page.until(`${PART}('iframe').style.visibility === 'visible'`)
  assert.equal(await page.eval(`${PART}('.mark').hidden`), false)
  assert.deepEqual(await page.eval('seen'), [])
}, FINGER))

test('a tap on a link comments, it does not follow it', real, () => site(LONG, async () => {
  await startByFinger()
  const [x, y] = await at('#enlace')
  await page.tap(x, y, 5)
  await page.until(`document.querySelector('h1').textContent.includes('#enlace')`, BOX)
  await new Promise(r => setTimeout(r, 400)) // what a tap gives comes after it: the click too
  assert.deepEqual([await page.eval('location.hash'), await page.eval('seen')], ['', []])
}, FINGER))

test('a touch that stops the page as it goes by picks nothing', real, () => site(LONG, async () => {
  await startByFinger()
  await page.drag([200, 500], [200, 440])
  await page.eval(`{ let y = scrollY; const go = () => { if (y < 500) { scrollTo(0, y += 8); requestAnimationFrame(go) } }; go() }`) // it goes on by itself, as when thrown
  await page.until('scrollY > 150')
  await page.tap(200, 300)
  await page.until('scrollY >= 500')
  await new Promise(r => setTimeout(r, 200))
  assert.equal(await page.eval(`${PART}('iframe')`), null)
  await tapOn('main')
  await page.until(`${PART}('iframe') !== null`)
}, FINGER))

test('the hint speaks of fingers on a touch screen, and Cancel leaves without a keyboard', real, () => site(PAGE, async () => {
  await startByFinger()
  assert.equal(await page.eval(`${PART}('.hint').textContent`), 'Toca un elemento para comentarlo. Arrastra para mover la página.')
  const [width, height] = await page.eval(`(() => { const r = ${PART}('.leave').getBoundingClientRect(); return [r.width, r.height] })()`)
  assert.ok(width >= 44 && height >= 44, `${width} × ${height}`)
  await tapOn('.leave', true)
  await page.until(`!${PART}('.corner').hidden`)
  assert.equal(await page.eval(`document.querySelector('[data-lvd="pick"]').shadowRoot.activeElement?.className`), 'go')
  assert.deepEqual([await page.eval(`${PART}('.hint').checkVisibility()`), await page.eval('seen')], [false, []])
  await tapOn('#b')
  await page.until(`seen.includes('button')`) // out of it, the page works as always
}, FINGER))

test('with a mouse the hint speaks of the keyboard, and Cancel is there too', real, () => site(PAGE, async () => {
  await startByMouse()
  assert.equal(await page.eval(`${PART}('.hint').textContent`), 'Elige un elemento. Flechas para moverte, Intro para elegir, Esc para salir.')
  await click('.leave', true)
  await page.until(`!${PART}('.corner').hidden`)
}))

test('in Safari the view opens through the console', real, () => site(PAGE, async () => {
  const opens = async vendor => {
    const { identifier } = await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(Navigator.prototype, 'vendor', { get: () => ${JSON.stringify(vendor)} })` })
    await page.send('Page.navigate', { url: `http://127.0.0.1:${rec.consolePort}/__lvd/open#k=${rec.consoleKey}` })
    await page.until(`!location.pathname.endsWith('/open') && document.readyState === 'complete'`)
    await page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier })
    return page.eval('location.port + location.pathname')
  }
  assert.equal(await opens('Apple Computer, Inc.'), `${rec.consolePort}/__lvd/`)
  assert.equal(await opens('Google Inc.'), `${rec.port}/`)
}))

test('an element of the page named as one of ours is picked like any other', real, () => site(PAGE.replace('<h1>', '<p class="notice leave"><a id="aviso" href="#lejos">Aviso</a></p><h1>'), async () => {
  await startByMouse()
  await click('#aviso')
  await page.until(`document.querySelector('h1').textContent.includes('#aviso')`, BOX)
  assert.equal(await page.eval('location.hash'), '')
}))
