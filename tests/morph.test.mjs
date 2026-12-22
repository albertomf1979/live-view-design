import { test } from 'node:test'
import assert from 'node:assert/strict'
import { morph } from '../client/morph.mjs'
import { el, text, doc, describe } from './helpers/fake-dom.mjs'

test('removing a middle element keeps its siblings as the same nodes', () => {
  const live = el('main', {}, el('img#hero'), el('p.lead', {}, text('a')), el('video.loop'))
  const [img, , video] = live.childNodes
  morph(live, el('main', {}, el('img#hero'), el('video.loop')), doc)
  assert.equal(live.childNodes.length, 2)
  assert.equal(live.childNodes[0], img)
  assert.equal(live.childNodes[1], video)
})

test('text and attributes change in place', () => {
  const h1 = el('h1.x', { title: 'old', hidden: '' }, text('A'))
  const live = el('div', {}, h1)
  const words = h1.childNodes[0]
  morph(live, el('div', {}, el('h1.y', { title: 'new' }, text('B'))), doc)
  assert.equal(live.childNodes[0], h1)
  assert.equal(h1.childNodes[0], words)
  assert.equal(words.nodeValue, 'B')
  assert.deepEqual([h1.getAttribute('class'), h1.getAttribute('title'), h1.hasAttribute('hidden')], ['y', 'new', false])
})

test('scripts and data-lvd nodes are never touched', () => {
  const script = el('script', { src: 'app.js' })
  const note = el('div', { 'data-lvd': 'notice' }, text('Escribiendo estilos'))
  const live = el('body', {}, el('p', {}, text('a')), script, note)
  morph(live, el('body', {}, el('p', {}, text('b')), el('script', {}, text('later()'))), doc)
  assert.equal(describe(live), 'body(p("b") script div("Escribiendo estilos"))')
  assert.equal(live.childNodes[1], script)
  assert.equal(live.childNodes[2], note)
  assert.equal(note.getAttribute('data-lvd'), 'notice')
})

test('new elements are inserted at their place', () => {
  const live = el('ul', {}, el('li#a'), el('li#c'))
  const [a, c] = live.childNodes
  morph(live, el('ul', {}, el('li#a'), el('li#b', {}, text('new')), el('li#c')), doc)
  assert.equal(describe(live), 'ul(li#a li#b("new") li#c)')
  assert.equal(live.childNodes[0], a)
  assert.equal(live.childNodes[2], c)
})

test('an element the new version keeps further on is not reused for a new one before it', () => {
  const live = el('section', {}, el('p.a', {}, text('1')), el('p.b', {}, text('2')))
  const [pa, pb] = live.childNodes
  morph(live, el('section', {}, el('p.c', {}, text('0')), el('p.a', {}, text('1')), el('p.b', {}, text('2'))), doc)
  assert.equal(describe(live), 'section(p.c("0") p.a("1") p.b("2"))')
  assert.equal(live.childNodes[1], pa)
  assert.equal(live.childNodes[2], pb)
})

test('a page written from the top grows without replacing what was already there', () => {
  const live = el('body', {}, el('header', {}, el('h1', {}, text('Hola'))))
  const header = live.childNodes[0]
  morph(live, el('body', {}, el('header', {}, el('h1', {}, text('Hola'))), el('main', {}, el('p', {}, text('Primer')))), doc)
  morph(live, el('body', {}, el('header', {}, el('h1', {}, text('Hola'))), el('main', {}, el('p', {}, text('Primer párrafo')), el('p'))), doc)
  assert.equal(describe(live), 'body(header(h1("Hola")) main(p("Primer párrafo") p))')
  assert.equal(live.childNodes[0], header)
})

test('a new element comes in without the scripts inside it', () => {
  const live = el('body', {}, el('p', {}, text('a')))
  morph(live, el('body', {}, el('p', {}, text('a')), el('div.widget', {}, el('script', {}, text('init()')), el('span', {}, text('w')))), doc)
  assert.equal(describe(live), 'body(p("a") div.widget(span("w")))')
})
