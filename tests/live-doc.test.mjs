import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LIVE_LIMIT, utf8Length, liveKind, closeOpenTags, trimOpenStyle, completeCss, countRules, applyEdit, buildLive } from '../shared/live-doc.mjs'

test('closeOpenTags', () => {
  assert.equal(closeOpenTags('<h1>Hola <em>mun'), '<h1>Hola <em>mun</em></h1>')
  assert.equal(closeOpenTags('<p>a<br><img src="x">b'), '<p>a<br><img src="x">b</p>')
  assert.equal(closeOpenTags('<div class="a>b">x'), '<div class="a>b">x</div>')
  assert.equal(closeOpenTags('<section><h2>T</h2><p>t'), '<section><h2>T</h2><p>t</p></section>')
  assert.equal(closeOpenTags('<a href="#">x</a><div cla'), '<a href="#">x</a>')
  assert.equal(closeOpenTags('</div>extra'), '</div>extra')
  assert.equal(closeOpenTags('a<!-- c'), 'a')
})

test('trimOpenStyle keeps only the complete rules of an open <style>', () => {
  assert.equal(trimOpenStyle('<head><style>a{b:c} d{e'), '<head><style>a{b:c}')
  assert.equal(trimOpenStyle('<style>a{b:c}</style><p>x'), '<style>a{b:c}</style><p>x')
  assert.equal(trimOpenStyle('<head><style'), '<head>')
})

test('completeCss and countRules', () => {
  assert.equal(completeCss('a{color:red} b{col'), 'a{color:red}')
  assert.equal(completeCss('@media (x){a{b:c}} d{'), '@media (x){a{b:c}}')
  assert.equal(completeCss('color: red; padd'), 'color: red;')
  assert.equal(completeCss('a{content:"}"} b'), 'a{content:"}"}')
  assert.equal(completeCss('/* } */ a{b:c}'), '/* } */ a{b:c}')
  assert.equal(completeCss('color: re'), '')
  assert.equal(countRules(':root{--a:1} * {b:c} @media (x){a{b:c} d{e:f}}'), 4)
})

test('applyEdit refuses a missing or ambiguous old text', () => {
  assert.equal(applyEdit('x A y', 'A', 'B', false), 'x B y')
  assert.equal(applyEdit('A A', 'A', 'B', false), null)
  assert.equal(applyEdit('A A', 'A', 'B', true), 'B B')
  assert.equal(applyEdit('x', 'A', 'B', false), null)
  assert.equal(applyEdit('x A', 'A', '$&$1', false), 'x $&$1')
})

test('buildLive: styles phase, then content', () => {
  const styles = buildLive({ kind: 'write', path: 'index.html', base: '', text: '<!doctype html><html><head><style>a{b:c} d{' })
  assert.equal(styles.type, 'html')
  assert.equal(styles.phase, 'styles')
  assert.equal(styles.rules, 1)
  assert.ok(styles.html.includes('a{b:c}') && !styles.html.includes('d{'))
  const content = buildLive({ kind: 'write', path: 'index.html', base: '', text: '<html><head><style>a{b:c}</style></head><body><h1>Ho' })
  assert.equal(content.phase, 'content')
})

test('buildLive: an HTML edit closes the tags of the new text in place', () => {
  const f = buildLive({ kind: 'edit', path: 'index.html', base: '<body><h1>A</h1><p>B</p></body>', old: '<h1>A</h1>', text: '<h1>Nuevo <em>tí' })
  assert.ok(f.html.includes('<h1>Nuevo <em>tí</em></h1><p>B</p>'))
  assert.equal(buildLive({ kind: 'edit', path: 'index.html', base: 'x', old: 'A', text: 'B' }), null)
  assert.equal(buildLive({ kind: 'edit', path: 'index.html', base: 'x', text: 'B' }), null) // old not known yet
})

test('buildLive: css, code, kinds and the live limit', () => {
  assert.deepEqual(buildLive({ kind: 'write', path: 'css/site.css', base: '', text: 'a{b:c} d{' }), { type: 'css', css: 'a{b:c}', size: 9 })
  assert.equal(buildLive({ kind: 'write', path: 'src/App.jsx', base: '', text: 'export' }).type, 'code')
  assert.equal(buildLive({ kind: 'write', path: 'big.html', base: '', text: 'x'.repeat(LIVE_LIMIT + 1) }), null)
  assert.deepEqual(['a.HTML', 'b.css', 'c.scss', 'd.tsx', 'e.png'].map(liveKind), ['html', 'css', 'code', 'code', null])
})

test('closeOpenTags: a new list item or paragraph closes the previous one, as the browser does', () => {
  assert.equal(closeOpenTags('<ul><li>a<li>b'), '<ul><li>a<li>b</li></ul>')
  assert.equal(closeOpenTags('<p>a<p>b'), '<p>a<p>b</p>')
})

test('utf8Length counts bytes like the server does', () => {
  for (const s of ['abc', 'tí', '😀', '€', '']) assert.equal(utf8Length(s), Buffer.byteLength(s), s)
})

test('buildLive: nothing to paint yet is the styles phase too, never a blank page', () => {
  const at = text => buildLive({ kind: 'write', path: 'index.html', text }).phase
  assert.equal(at('<!DOCTYPE html>\n<html lang="es">\n<head>\n  <meta charset="utf-8">\n  <title>Estudio'), 'styles')
  assert.equal(at('<!DOCTYPE html><html><head><title>X</title></head>\n<body class="home">\n  '), 'styles')
  assert.equal(at('<!DOCTYPE html><html><head><title>X</title></head><body>\n<!-- cabecera -->\n<script src="a.js"></script>'), 'styles')
  assert.equal(at('<!DOCTYPE html><html><head><title>X</title></head><body><header'), 'content')
  assert.equal(at('<!DOCTYPE html><html><head></head><body>Hola'), 'content')
  assert.equal(at('<h1>Un fragmento</h1>'), 'content')
  assert.equal(at('<style>h1{color:red}</style><h1>Fragmento con estilos'), 'content')
})
