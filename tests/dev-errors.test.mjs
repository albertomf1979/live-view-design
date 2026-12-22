// Broken code, live styles and changes under each framework, with what each dev server really says (fixtures/dev).
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { startServer } from '../server/main.mjs'
import { cssSourceOf, readError, reloadsItself, servedFrom } from '../client/page-logic.mjs'
import { paths, readJson } from '../server/home.mjs'
import { projectId, TOKEN_HEADER } from '../shared/rules.mjs'
import { openBrowser, real } from './helpers/browser.mjs'
import { getJson, post, waitFor } from './helpers/http.mjs'

const fixture = async name => JSON.parse(await readFile(new URL(`./fixtures/dev/${name}.json`, import.meta.url), 'utf8'))
const sleep = ms => new Promise(r => setTimeout(r, ms))

test("each framework's error gives its file and its message", () => {
  const read = (overlay, says) => readError({ overlay, text: selector => says[selector] ?? '', root: '/proyecto' })
  assert.deepEqual(read('vite', { '.file': '/proyecto/src/Reparacion.vue:6:47', '.message-body': 'Invalid end tag.' }), { file: 'src/Reparacion.vue:6:47', message: 'Invalid end tag.' })
  // Svelte's names the file without its folder; the message starts with the whole path.
  assert.deepEqual(read('vite', { '.file': 'Reparacion.svelte:5:41', '.message-body': '/proyecto/src/lib/Reparacion.svelte:5:41 Invalid regular expression flag\nhttps://svelte.dev/e/js_parse_error' }), { file: 'src/lib/Reparacion.svelte:5:41', message: 'Invalid regular expression flag' })
  assert.deepEqual(read('astro', { '#code header h2': '/proyecto/src/components/Reparacion.astro:4:57', '#message-content': 'sin precio (The stacktrace appears to be already rewritten by something else, but was passed to vite.ssrFixStacktrace. This may cause incorrect stacktraces.)' }), { file: 'src/components/Reparacion.astro:4:57', message: 'sin precio' })
  const next = file => read('next', { '.code-frame-link span[data-text]': file, '#nextjs__container_errors_desc': 'sin precio' })
  assert.deepEqual(next('./app/Reparacion.jsx (4:64)'), { file: 'app/Reparacion.jsx:4:64', message: 'sin precio' })
  assert.deepEqual(next('app/(tienda)/Reparacion.jsx (4:9) @ Reparacion'), { file: 'app/(tienda)/Reparacion.jsx:4:9', message: 'sin precio' })
})

test('an error without a file does not leave a hole', () => {
  assert.deepEqual(readError({ overlay: 'page', text: () => 'x', root: '/proyecto' }), { file: null, message: '' })
  assert.deepEqual(readError({ overlay: 'next', text: s => (s.startsWith('#') ? 'Hydration failed' : ''), root: '/proyecto' }), { file: null, message: 'Hydration failed' })
})

test("next's stylesheet is known by the file it came from", async () => {
  const heads = (await fixture('next')).stylesheets.map(s => cssSourceOf(s.head))
  assert.deepEqual(heads, ['app/globals.css', null, null], 'the classes of a CSS Module are not the ones that are written')
  assert.equal(cssSourceOf('/* [project]/packages/ui/a b.css [app-client] (css, ecmascript) */\n'), 'packages/ui/a b.css')
  assert.equal(cssSourceOf('/* [next]/internal/font.css [app-client] (css) */'), null)
  assert.equal(cssSourceOf('body{}'), null)
})

test('a stylesheet served from a folder of its own is the one in that folder', () => {
  assert.equal(servedFrom('/estilos.css', 'web/estilos.css'), true)
  assert.equal(servedFrom('/css/a%20b.css', 'public/css/a b.css'), true)
  assert.equal(servedFrom('/estilos.css', 'web/viejo/estilos.css'), false)
  assert.equal(servedFrom('/estilos.css', 'web/otros-estilos.css'), false)
  assert.equal(servedFrom('/%', 'web/%'), false)
})

test('a page that already changed by itself is not reloaded; one that never stops changing, is', () => {
  assert.equal(reloadsItself({ changedAt: 10_000, touches: [] }), false)
  assert.equal(reloadsItself({ changedAt: 10_000, touches: [10_200] }), true)
  assert.equal(reloadsItself({ changedAt: 10_000, touches: [9_900] }), true, 'its own notice may come before ours')
  assert.equal(reloadsItself({ changedAt: 10_000, touches: [9_400, 10_200] }), false, 'a clock, a carousel')
  assert.equal(reloadsItself({ changedAt: 10_000, touches: [3_000, 10_200] }), true)
})

// ——— in a real browser ———

let top, browser
let n = 0
before(async () => {
  if (real.skip) return
  top = await mkdtemp(join(tmpdir(), 'lvd-errors-'))
  browser = await openBrowser()
})
after(async () => {
  await browser?.close()
  if (top) await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

const GOOD = `<!doctype html><html lang="es" class="claro"><head><title>Taller</title><style>h1{color:rgb(1,2,3)}</style><link rel="stylesheet" href="/a.css"></head><body class="tienda"><h1>Buena</h1><script>
  window.breaks = (tag, html) => { document.querySelector(tag)?.remove(); const e = document.createElement(tag); e.attachShadow({ mode: 'open' }).innerHTML = html; document.body.append(e) }
</script></body></html>`

/** A project whose dev server is this one, so what it answers can be changed: `site.status`, `site.html`. */
async function open(run, { deps = { vite: '*' }, html = GOOD, status = 200, css = 'h1{margin:7px}' } = {}) {
  const root = join(top, `taller-${++n}`)
  const write = async (rel, text) => { await mkdir(dirname(join(root, rel)), { recursive: true }); await writeFile(join(root, rel), text) }
  const site = { status, html, css, module: 200 }
  const dev = http.createServer((req, res) => (req.url.startsWith('/a.css') || req.url.startsWith('/_next/')
    ? res.writeHead(200, { 'content-type': 'text/css' }).end(site.css)
    : req.url.startsWith('/src/') ? res.writeHead(site.module, { 'content-type': 'text/javascript' }).end('document.querySelector("#app").innerHTML = "<h1>Buena</h1>"') : res.writeHead(site.status, { 'content-type': 'text/html' }).end(site.html)))
  dev.listen(0, '127.0.0.1')
  await once(dev, 'listening')
  const { port } = dev.address()
  await write('node_modules/x/package.json', '{}')
  await write('package.json', JSON.stringify({ name: 'taller', devDependencies: deps, scripts: { dev: 'node nada.mjs' } }))
  await write('.claude/launch.json', JSON.stringify({ configurations: [{ name: 'web', runtimeExecutable: 'npm', runtimeArgs: ['run', 'dev'], port }] }))
  const home = join(top, 'home')
  const server = await startServer({ root, home, version: 'test', openBrowser: () => {}, lang: 'es' })
  await waitFor(async () => (await getJson(server.url + '/__lvd/api/status')).dev.state === 'ready')
  const rec = await readJson(paths(home, projectId(root)).server)
  const page = await browser.open(server.url + '/')
  const notice = `document.querySelector('[data-lvd="code-error"]')?.shadowRoot`
  const says = () => page.until(`${notice} && [${notice}.querySelector('.what').textContent, ${notice}.querySelector('.detail')?.textContent ?? '']`)
  const kept = `(sessionStorage.getItem('lvd:good:/') ?? '').includes('Buena')`
  try {
    await run({ page, site, write, says, notice, kept, root: (await getJson(server.url + '/__lvd/api/status')).project.root, tell: (path, body) => post(`${server.url}/__lvd/api/${path}`, body, { [TOKEN_HEADER]: rec.token }) })
    assert.deepEqual(page.errors, [])
  } finally {
    await page.close()
    await server.close()
    dev.closeAllConnections()
    dev.close()
  }
}

test("each framework's own notice is read, hidden, and told in the person's language", real, () => open(async ({ page, says, notice, kept, root }) => {
  await page.until(kept)
  const SEEN = {
    'vite-vue': { syntax: ['src/Reparacion.vue:6:47', 'Invalid end tag.'] },
    sveltekit: { syntax: ['src/lib/Reparacion.svelte:5:41', 'Invalid regular expression flag'] },
    astro: { syntax: ['src/components/Reparacion.astro:4:57', 'Unexpected flag p in regular expression literal'], rendered: ['src/components/Reparacion.astro:3:1', 'sin precio'] },
    next: { syntax: ['app/Reparacion.jsx:4:64', 'Expression expected'], rendered: ['app/Reparacion.jsx:4:9', 'sin precio'] },
  }
  for (const [name, errors] of Object.entries(SEEN)) {
    const recorded = await fixture(name)
    for (const [kind, [file, message]] of Object.entries(errors)) {
      const { overlay, saved } = recorded.errors[kind]
      const tag = overlay === 'next' ? 'nextjs-portal' : 'vite-error-overlay'
      await page.eval(`breaks(${JSON.stringify(tag)}, ${JSON.stringify(saved.replaceAll('/proyecto', root))})`)
      assert.deepEqual(await says(), [`Hay un error en ${file}. Se ve la última versión que funcionó.`, message], `${name}, ${kind}`)
      assert.equal(await page.eval(`document.querySelector('${tag}').checkVisibility()`), false, name)
      await page.eval(`${notice}.querySelector('button').click()`)
      assert.equal(await page.eval(`document.querySelector('${tag}').style.display`), '', 'its own can be seen')
      await page.eval(`document.querySelector('${tag}').remove()`)
      await page.until(`!${notice}`)
    }
  }
}))

test('a framework that repeats its notice in a new element does not uncover it', real, () => open(async ({ page, says, notice, kept }) => {
  await page.until(kept)
  const { saved } = (await fixture('vite-vue')).errors.syntax
  const covers = `document.querySelector('vite-error-overlay').checkVisibility()`
  const again = async () => { await page.eval(`breaks('vite-error-overlay', ${JSON.stringify(saved)})`); await sleep(100) }
  await again()
  await says()
  await again()
  assert.equal(await page.eval(covers), false)
  await page.eval(`${notice}.querySelector('button').click()`)
  await again()
  assert.equal(await page.eval(covers), true, 'whoever asked to see it goes on seeing it')
}))

test('a notice that fills up or changes while it is there is read again', real, () => open(async ({ page, says, notice }) => {
  await page.until('typeof breaks === "function"')
  await page.eval(`breaks('nextjs-portal', '<div id="indicator"></div>')`) // always there, with no error
  await sleep(100)
  assert.equal(await page.eval(`!${notice}`), true)
  const put = (file, text) => page.eval(`document.querySelector('nextjs-portal').shadowRoot.innerHTML = '<p id="nextjs__container_errors_desc">${text}</p><p class="code-frame-link"><span data-text="true">${file}</span></p>'`)
  await put('./app/page.jsx (1:2)', 'uno')
  assert.equal((await says())[1], 'uno')
  await put('./app/page.jsx (3:4)', 'dos')
  await page.until(`${notice}.querySelector('.detail').textContent === 'dos'`)
  assert.match((await says())[0], /app\/page\.jsx:3:4/)
  await page.eval(`document.querySelector('nextjs-portal').shadowRoot.innerHTML = '<div id="indicator"></div>'`)
  await page.until(`!${notice}`)
}))

test('a page that answers 500 keeps the last good version, with its styles, and comes back by itself', real, () => open(async ({ page, site, says, kept, notice }) => {
  await page.until(kept)
  Object.assign(site, { status: 500, html: '<!doctype html><html><head></head><body class="fallo"><h2>Internal Error</h2></body></html>' })
  await page.goto(await page.eval('location.href'))
  assert.deepEqual(await says(), ['Hay un error en el código. Se ve la última versión que funcionó.', ''])
  const h1 = `document.querySelector('[data-lvd="good"] h1')`
  assert.deepEqual(await page.until(`getComputedStyle(${h1}).marginTop === '7px' && [${h1}.checkVisibility(), getComputedStyle(${h1}).color, document.querySelector('h2').checkVisibility(), document.body.className, document.documentElement.className]`), [true, 'rgb(1, 2, 3)', false, 'tienda', 'claro'])
  await page.eval(`${notice}.querySelector('button').click()`)
  assert.deepEqual(await page.eval(`[!${h1}, document.querySelector('h2').checkVisibility(), document.body.className]`), [true, true, 'fallo'])
  Object.assign(site, { status: 200, html: GOOD.replace('Buena', 'Arreglada') })
  await page.until(`document.querySelector('h1')?.textContent === 'Arreglada' && !${notice}`)
}))

test('the error seen before a page fell to 500 is still told after', real, () => open(async ({ page, site, says, kept, root }) => {
  await page.until(kept)
  const { saved } = (await fixture('sveltekit')).errors.syntax
  await page.eval(`breaks('vite-error-overlay', ${JSON.stringify(saved.replaceAll('/proyecto', root))})`)
  await says()
  Object.assign(site, { status: 500, html: '<h2>Internal Error</h2>' })
  await page.goto(await page.eval('location.href'))
  assert.deepEqual(await says(), ['Hay un error en src/lib/Reparacion.svelte:5:41. Se ve la última versión que funcionó.', 'Invalid regular expression flag'])
}))

test('a page that answered 500 comes back even if a notice came later and nobody takes it away', real, () => open(async ({ page, site, says }) => {
  await page.until('typeof breaks === "function"')
  const { saved } = (await fixture('sveltekit')).errors.syntax
  await page.eval(`breaks('vite-error-overlay', ${JSON.stringify(saved)})`)
  await says()
  Object.assign(site, { status: 200, html: GOOD.replace('Buena', 'Arreglada') })
  await page.until(`document.querySelector('h1')?.textContent === 'Arreglada'`)
}, { status: 500 }))

test('a page whose code does not load, with nobody saying why, keeps the last good version', real, () => open(async ({ page, site, says, kept, notice }) => {
  await page.until(kept)
  site.module = 500 // Vite says it to the pages that are connected, and this one is not yet
  await page.goto(await page.eval('location.href'))
  assert.deepEqual(await says(), ['Hay un error en src/main.js. Se ve la última versión que funcionó.', ''])
  assert.equal(await page.eval(`document.querySelector('[data-lvd="good"] h1').checkVisibility()`), true)
  site.module = 200
  await page.until(`document.querySelector('#app h1')?.textContent === 'Buena' && !${notice}`)
}, { html: '<!doctype html><html lang="es"><head></head><body><div id="app"></div><script type="module" src="/src/main.js?t=1"></script></body></html>' }))

test('a script of another site that does not load, and an API that fails, are not broken code', real, () => open(async ({ page, site, kept, notice }) => {
  await page.until(kept)
  Object.assign(site, { module: 500, html: site.html.replace('Buena', 'Nueva') }) // the page's own API goes down
  await page.goto(await page.eval('location.href'))
  await page.until(`document.querySelector('h1')?.textContent === 'Nueva'`)
  await sleep(700)
  assert.deepEqual(await page.eval(`[!${notice}, document.querySelector('body > h1').checkVisibility(), !document.querySelector('[data-lvd="good"]')]`), [true, true, true])
}, { html: '<!doctype html><html lang="es"><head></head><body><h1>Buena</h1><script>fetch("/src/reservas")</script><script defer src="http://127.0.0.1:9/analitica.js"></script></body></html>' }))

test('a page that never worked is left as its server gives it', real, () => open(async ({ page, site, notice }) => {
  await page.until(`document.querySelector('h2')?.checkVisibility()`)
  await sleep(300)
  assert.equal(await page.eval(`!${notice}`), true)
  Object.assign(site, { status: 200, html: GOOD })
  await page.until(`document.querySelector('h1')?.textContent === 'Buena'`)
}, { html: '<h2>Internal Error</h2>', status: 500 }))

test('a generic project reloads when nobody else does', real, () => open(async ({ page, site, write }) => {
  await page.until(`document.querySelector('h1')`)
  await sleep(300)
  await page.eval('window.same = true')
  await write('datos.json', '{}') // not something that is seen
  await sleep(700)
  assert.equal(await page.eval('window.same === true'), true)
  site.html = GOOD.replace('Buena', 'Nueva')
  await write('web/index.html', 'x')
  await page.until(`document.querySelector('h1')?.textContent === 'Nueva'`)
  assert.equal(await page.eval('window.same === undefined'), true)
}, { deps: {} }))

test('a generic project that changes its own page is left alone', real, () => open(async ({ page, write }) => {
  await page.until(`document.querySelector('h1')`)
  await sleep(1200)
  await page.eval(`window.same = true; new EventSource('/__lvd/events').onmessage = e => { if (JSON.parse(e.data).type === 'changed') document.querySelector('h1').textContent = 'Por su cuenta' }`)
  await write('web/app.js', 'x')
  await page.until(`document.querySelector('h1').textContent === 'Por su cuenta'`)
  await sleep(700)
  assert.equal(await page.eval('window.same === true'), true)
}, { deps: {} }))

test('css being written shows on the sheet that Next.js compiled from it', real, () => open(async ({ page, tell }) => {
  await page.until(`getComputedStyle(document.querySelector('h1')).marginTop === '7px'`)
  await tell('live', { deltas: [{ id: 'w', path: 'app/globals.css', kind: 'write', from: 0, append: 'h1{margin:21px}\nh1{co', at: Date.now() }], ends: [] })
  await page.until(`getComputedStyle(document.querySelector('h1')).marginTop === '21px'`)
  await tell('live', { deltas: [], ends: [{ id: 'w', how: 'cut' }] })
  await page.until(`getComputedStyle(document.querySelector('h1')).marginTop === '7px'`)
}, { deps: { next: '*' }, html: GOOD.replace('/a.css', '/_next/static/chunks/app_globals_1a.css'), css: '/* [project]/app/globals.css [app-client] (css) */\nh1{margin:7px}' }))

test('css being written shows when the server gives it from a folder of its own', real, () => open(async ({ page, tell }) => {
  await page.until(`getComputedStyle(document.querySelector('h1')).marginTop === '7px'`)
  await tell('live', { deltas: [{ id: 'w', path: 'public/a.css', kind: 'write', from: 0, append: 'h1{margin:21px}\n', at: Date.now() }], ends: [] })
  await page.until(`getComputedStyle(document.querySelector('h1')).marginTop === '21px'`)
}, { deps: {} }))
