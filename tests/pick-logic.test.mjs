// What picking an element says of it, outside the browser.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { boxPlace, isHolder, isTap, nameOf, nextFrames, probableFile, selectorFor, separatesPorts, step, visibleText } from '../client/pick-logic.mjs'
import { el, text } from './helpers/fake-dom.mjs'

const find = (node, test) => (test(node) ? node : node.children.map(c => find(c, test)).find(Boolean))
const a = label => el('a', {}, text(label))
function page() {
  return el('html', {}, el('head', {}, el('title', {}, text('x'))), el('body', {},
    text('\n  '),
    el('header', {}, a('Logo'), text('\n    '), el('nav.menu', {}, a('Inicio'), text('\n'), a('Servicios'), a('Contacto'))),
    el('main', {},
      el('ul', {}, el('li', {}, text('uno')), el('li', {}, text('dos')), el('li', {}, text('tres'))),
      el('section.tarjeta', {}, el('h2', {}, text('A'))),
      el('section.tarjeta', {}, el('h2', {}, text('B')))),
    el('footer#pie', {}, el('p', {}, text('Hecho en '), el('b', {}, text('Madrid')), text(' con\n  barro')))))
}
const byText = (root, word) => find(root, n => n.childNodes.length === 1 && n.childNodes[0].nodeValue === word)

test('selectorFor says the element and where it is', () => {
  const root = page()
  assert.equal(selectorFor(find(root, n => n.className === 'menu')), 'header > nav.menu')
  assert.equal(selectorFor(find(root, n => n.id === 'pie')), '#pie')
  assert.equal(selectorFor(byText(root, 'Madrid').parentNode), '#pie > p')
  assert.equal(selectorFor(byText(root, 'dos')), 'ul > li:nth-of-type(2)')
  assert.equal(selectorFor(byText(root, 'B')), 'section.tarjeta:nth-of-type(2) > h2')
  assert.equal(selectorFor(root.children[1]), 'body')
})

test('selectorFor leaves out the classes and ids a selector cannot say plainly', () => {
  const card = el('div', { class: 'md:flex w-1/2 mt-[3px] tarjeta flex  grande alta', id: ':r1:' })
  const root = el('html', {}, el('body', {}, el('div', {}, card), el('p', { id: 'x' }), el('p', { id: 'x' })))
  assert.equal(selectorFor(card), 'div > div.tarjeta.flex') // two are enough to know it
  assert.equal(selectorFor(root.children[0].children[1]), 'p:nth-of-type(1)') // an id used twice names nobody
  assert.equal(selectorFor(root.children[0].children[2]), 'p:nth-of-type(2)')
})

test('selectorFor always points at one element', () => {
  // The same list twice, deep down: the path goes up until only one is meant.
  const list = () => el('div.caja', {}, el('ul', {}, el('li', {}, text('uno')), el('li', {}, text('dos'))))
  const root = el('html', {}, el('body', {}, el('main', {}, list(), list()), el('aside', {}, list())))
  const all = node => [node, ...node.children.flatMap(all)]
  for (const node of all(root)) {
    const found = node.ownerDocument.querySelectorAll(selectorFor(node))
    assert.deepEqual([found.length, found[0] === node], [1, true], selectorFor(node))
  }
})

test('visibleText reads as the page does', () => {
  const root = page()
  assert.equal(visibleText(find(root, n => n.className === 'menu')), 'Inicio · Servicios · Contacto')
  assert.equal(visibleText(find(root, n => n.id === 'pie')), 'Hecho en Madrid con barro') // one sentence, not three pieces
  assert.equal(visibleText(byText(root, 'dos')), 'dos')
  assert.equal(visibleText(el('div', {}, el('style', {}, text('a{}')), el('script', {}, text('x()')), el('div', { 'data-lvd': '' }, text('Comentar')), el('p', {}, text('sí')))), 'sí')
  assert.equal(visibleText(el('img')), '')
  assert.ok(visibleText(el('div', {}, ...Array.from({ length: 5000 }, (_, i) => el('p', {}, text(`párrafo ${i}`))))).length < 1000)
})

test('probableFile: the page itself, or what the framework wrote while developing', () => {
  const node = el('div')
  const st = path => probableFile(node, { mode: 'static', path })
  assert.deepEqual([st('/contacto.html'), st('/'), st('/cv/'), st('/dise%C3%B1o.html'), st('/%'), st('/cv')], ['contacto.html', 'index.html', 'cv/index.html', 'diseño.html', null, null])

  const dev = (props, child) => {
    const it = Object.assign(el('div', {}, ...(child ? [child] : [])), props)
    return probableFile(child ?? it, { mode: 'dev', path: '/' })
  }
  const stack = [
    'Error: react-stack-top-frame',
    '    at exports.jsxDEV (http://127.0.0.1:47123/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1:247:33)',
    '    at App (http://127.0.0.1:47123/src/App.jsx?t=17:8:25)',
    '    at Object.react_stack_bottom_frame (http://127.0.0.1:47123/node_modules/.vite/deps/react-dom_client.js?v=1:17423:20)',
  ].join('\n')
  assert.equal(dev({ __reactFiber$abc: { _debugStack: { stack } } }), 'src/App.jsx') // React 19
  assert.equal(dev({ __reactFiber$abc: { _debugStack: { stack: 'App@http://127.0.0.1:47123/src/App.jsx:8:25' } } }), 'src/App.jsx') // Safari and Firefox
  assert.equal(dev({ __reactFiber$abc: { _debugStack: { stack: '    at App (http://127.0.0.1:47123/@fs/Users/a/web/src/App.jsx:8:25)' } } }), '/Users/a/web/src/App.jsx')
  assert.equal(dev({ __reactFiber$abc: { _debugSource: { fileName: '/Users/a/web/src/App.tsx', lineNumber: 3 } } }), '/Users/a/web/src/App.tsx') // React 18
  assert.equal(dev({ __vueParentComponent: { type: { __file: '/Users/a/web/src/App.vue' } } }), '/Users/a/web/src/App.vue')
  assert.equal(dev({ __svelte_meta: { loc: { file: 'src/App.svelte', line: 1 } } }), 'src/App.svelte')
  assert.equal(dev({ __svelte_meta: { loc: { file: 'src/App.svelte' } } }, el('b')), 'src/App.svelte') // what is written as plain HTML inside says nothing of its own
  assert.equal(dev({}), null)
  assert.equal(dev({ __reactFiber$abc: null, __vueParentComponent: 5, __svelte_meta: {} }), null)
  assert.equal(dev({ __reactFiber$abc: { _debugStack: { stack: '    at x (http://127.0.0.1:47123/node_modules/a/b.js:1:1)' } } }), null)
})

test('the probable file, as Astro and Next.js really mark it', async () => {
  const recorded = async name => JSON.parse(await readFile(new URL(`./fixtures/dev/${name}.json`, import.meta.url), 'utf8'))
  // Astro: only a component with styles of its own leaves a mark, and its <style> says whose it is.
  const styles = (await recorded('astro')).stylesheets.map(s => ({ id: s.attrs['data-vite-dev-id'], css: s.head }))
  const inside = el('p', { 'data-astro-cid-va5czbpg': '' })
  const plain = el('b')
  el('main', {}, el('article', { 'data-astro-cid-va5czbpg': '' }, inside, plain))
  const astro = node => probableFile(node, { mode: 'dev', path: '/', styles })
  assert.equal(astro(inside), '/proyecto/src/components/Reparacion.astro')
  assert.equal(astro(plain), '/proyecto/src/components/Reparacion.astro')
  assert.equal(astro(el('p', { 'data-astro-cid-otro': '' })), null)

  // Next.js: its pieces are not files of the project. It is asked which one each came from.
  const { stack } = (await recorded('next')).marks.react
  const h2 = Object.assign(el('h2'), { __reactFiber$x: { _debugStack: { stack } } })
  assert.equal(probableFile(h2, { mode: 'dev', path: '/' }), null)
  const frames = nextFrames(h2, '/proyecto')
  assert.deepEqual(frames.map(f => f.methodName).slice(0, 2), ['fakeJSXCallSite', 'Reparacion'])
  assert.match(frames[0].file, /^file:\/\/\/proyecto\/\.next\/dev\/static\/chunks\/node_modules/)
  assert.deepEqual({ ...frames[1], file: '' }, { file: '', methodName: 'Reparacion', line1: 32, column1: 263, arguments: [] })
  assert.match(frames[1].file, /^about:\/\/React\/Server\/file:\/\/\/proyecto\/\.next\/dev\/server\/.*\.js\?12$/)
  const safari = Object.assign(el('h2'), { __reactFiber$x: { _debugStack: { stack: 'Contador@http://192.168.1.33:47353/_next/static/chunks/a._.js:17:30' } } })
  assert.deepEqual(nextFrames(safari, '/proyecto'), [{ file: 'file:///proyecto/.next/dev/static/chunks/a._.js', methodName: 'Contador', line1: 17, column1: 30, arguments: [] }])
  const parent = Object.assign(el('div', {}, safari), { __reactFiber$x: { _debugStack: { stack } } })
  assert.deepEqual(nextFrames(safari, '/proyecto').map(f => f.methodName).slice(0, 3), ['Contador', 'fakeJSXCallSite', 'Reparacion'], 'what holds it comes after')
  assert.ok(parent && nextFrames(el('p'), '/proyecto').length === 0)
})

test('nameOf is short, for the label on the element', () => {
  assert.equal(nameOf(el('nav', { class: 'md:flex menu grande' })), 'nav.menu')
  assert.equal(nameOf(el('h1')), 'h1')
})

test('the box goes under the element, or over it, and never out of sight', () => {
  const box = { width: 320, height: 200 }
  const view = { width: 1440, height: 900 }
  const rect = (left, top, width = 100, height = 40) => ({ left, top, width, height })
  assert.deepEqual(boxPlace(rect(200, 300), box, view), { left: 200, top: 352 })
  assert.deepEqual(boxPlace(rect(1400, 300), box, view), { left: 1112, top: 352 }) // 8 px from the edge
  assert.deepEqual(boxPlace(rect(-50, 300), box, view), { left: 8, top: 352 })
  assert.deepEqual(boxPlace(rect(200, 10), box, view), { left: 200, top: 82 }) // its name goes under it: room for both
  assert.deepEqual(boxPlace(rect(200, 800), box, view), { left: 200, top: 556 }) // over it, and over its name
  assert.deepEqual(boxPlace(rect(0, 0, 1440, 900), box, view), { left: 8, top: 692 }) // the whole page: at the bottom of what is seen
  assert.deepEqual(boxPlace(rect(200, 5000), box, view), { left: 200, top: 692 }) // scrolled away
  assert.deepEqual(boxPlace(rect(10, 100), { width: 320, height: 500 }, { width: 336, height: 300 }), { left: 8, top: 8 })
})

test('step goes to the parent, the first child and the siblings', () => {
  const root = page()
  const body = root.children[1]
  const [header, main, footer] = body.children
  assert.equal(step(main, 'ArrowUp'), body)
  assert.equal(step(body, 'ArrowUp'), body) // never out of the body
  assert.equal(step(main, 'ArrowDown'), main.children[0])
  assert.equal(step(main, 'ArrowRight'), footer)
  assert.equal(step(main, 'ArrowLeft'), header)
  assert.equal(step(header, 'ArrowLeft'), header)
  const leaf = byText(root, 'dos')
  assert.equal(step(leaf, 'ArrowDown'), leaf)
  assert.equal(step(body, 'ArrowLeft'), body)
  // Over what is not seen, and never into what Live View Design adds.
  const own = el('div', {}, el('script'), el('h1'), el('style'), el('div', { 'data-lvd': '' }), el('p'))
  const [, h1, , , p] = own.children
  assert.equal(step(own, 'ArrowDown'), h1)
  assert.equal(step(h1, 'ArrowRight'), p)
  assert.equal(step(p, 'ArrowRight'), p)
  assert.equal(step(p, 'ArrowLeft'), h1)
})

test('the box hears the console in Safari too', () => {
  const [self, parent, other] = [{}, {}, {}]
  const site = 'http://127.0.0.1:5180'
  const console = 'http://127.0.0.1:5181'
  const inConsole = { self, parent, inConsole: true, origin: console }
  const inView = { self, parent, inConsole: false, origin: site }
  assert.equal(isHolder({ source: parent, origin: console }, inConsole), true)
  assert.equal(isHolder({ source: self, origin: console }, inConsole), true) // Safari names the box itself when both are the console's
  assert.equal(isHolder({ source: self, origin: site }, inConsole), false)
  assert.equal(isHolder({ source: other, origin: console }, inConsole), false)
  assert.equal(isHolder({ source: parent, origin: site }, inView), true)
  assert.equal(isHolder({ source: self, origin: site }, inView), false)
  assert.equal(isHolder({ source: parent, origin: 'https://example.com' }, inView), false)
})

test('a finger never lets go exactly where it touched', () => {
  assert.equal(isTap({ x: 100, y: 100 }, { x: 106, y: 107 }), true)
  assert.equal(isTap({ x: 100, y: 100 }, { x: 100, y: 110 }), false)
  assert.equal(isTap({ x: 100, y: 100 }, { x: 92, y: 92 }), false)
})

test('only Safari, and every browser of the iPhone, keeps each port apart', () => {
  assert.deepEqual(['Apple Computer, Inc.', 'Google Inc.', ''].map(separatesPorts), [true, false, false])
})
