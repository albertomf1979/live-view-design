import { test } from 'node:test'
import assert from 'node:assert/strict'
import { localeFromEnv, isVisualFile, isInside, projectId, basePort, dataHome, pickLang, normalizePath, projectDir, VISUAL_EXTENSIONS, API_PREFIX, TOKEN_HEADER } from '../shared/rules.mjs'

test('which files are visual', () => {
  for (const f of ['a.html', 'a.HTM', 'a.css', 'a.scss', 'a.js', 'a.jsx', 'a.ts', 'a.tsx', 'a.vue', 'a.svelte', 'a.astro', 'a.mdx']) assert.ok(isVisualFile(f), f)
  for (const f of ['a.md', 'a.json', 'a.png', 'Makefile', 'a.html.bak']) assert.equal(isVisualFile(f), false, f)
  assert.equal(VISUAL_EXTENSIONS.length, 12)
})

test('isInside respects folder boundaries and Windows paths', () => {
  assert.equal(isInside('/a/b', '/a/b/c/x.html'), true)
  assert.equal(isInside('/a/b', '/a/bc/x.html'), false)
  assert.equal(isInside('/a/b/', '/a/b/x.html'), true)
  assert.equal(isInside('C:\\a', 'c:/a/x.html'), true)
  assert.equal(isInside('/a/b', '/a/b'), true)
})

test('projectId is stable, readable and Unicode-safe', () => {
  const id = projectId('/Users/ana/Mis Diseños/Página web')
  assert.match(id, /^pagina-web-[0-9a-f]{8}$/)
  assert.equal(projectId('/Users/ana/Mis Diseños/Página web/'), id)
  assert.equal(projectId('C:\\Users\\ana\\web'), projectId('C:/Users/ana/web'))
  assert.notEqual(projectId('/x/web'), projectId('/y/web'))
  assert.match(projectId('/'), /^project-[0-9a-f]{8}$/)
})

test('basePort stays in range', () => {
  for (const r of ['/a', '/b/c', '/Users/ana/Página']) {
    const p = basePort(projectId(r))
    assert.ok(p >= 47100 && p <= 47899, String(p))
  }
})

test('dataHome honours the override, HOME and USERPROFILE', () => {
  assert.equal(dataHome({ LIVE_VIEW_DESIGN_HOME: '/t', HOME: '/h' }), '/t')
  assert.equal(dataHome({ HOME: '/Users/ana' }), '/Users/ana/.live-view-design')
  assert.equal(dataHome({ USERPROFILE: 'C:\\Users\\ana' }), 'C:/Users/ana/.live-view-design')
  assert.equal(projectDir('/h/.live-view-design', 'web-1'), '/h/.live-view-design/projects/web-1')
})

test('pickLang prefers the Claude Code setting, then the system', () => {
  assert.equal(pickLang('spanish', 'en_US.UTF-8'), 'es')
  assert.equal(pickLang('english', 'es_ES.UTF-8'), 'en')
  assert.equal(pickLang(undefined, 'es_ES.UTF-8'), 'es')
  assert.equal(pickLang(undefined, undefined), 'en')
  assert.equal(pickLang('Español', undefined), 'es')
})

test('normalizePath and constants', () => {
  assert.equal(normalizePath('C:\\a\\\\b\\'), 'C:/a/b')
  assert.equal(normalizePath('/'), '/')
  assert.equal(API_PREFIX, '/__lvd')
  assert.equal(TOKEN_HEADER, 'x-lvd-token')
})

test('decomposed and precomposed spellings of a folder are the same place', () => {
  const nfd = '/Users/a/Mis Diseños/Página web'.normalize('NFD')
  const nfc = nfd.normalize('NFC')
  assert.notEqual(nfd, nfc)
  assert.ok(isInside(nfd, nfc + '/index.html'))
  assert.ok(isInside(nfc, nfd + '/css/site.css'))
  assert.equal(projectId(nfd), projectId(nfc))
})

test('the system locale comes from LC_ALL, LC_MESSAGES or LANG, skipping C and POSIX', () => {
  assert.equal(localeFromEnv({ LANG: 'es_ES.UTF-8' }), 'es_ES.UTF-8')
  assert.equal(localeFromEnv({ LC_ALL: 'C', LANG: 'es_ES.UTF-8' }), 'es_ES.UTF-8')
  assert.equal(localeFromEnv({ LC_MESSAGES: 'en_GB', LANG: 'es_ES' }), 'en_GB')
  assert.equal(localeFromEnv({ LANG: 'C.UTF-8' }), undefined)
  assert.equal(localeFromEnv({ LANG: 'POSIX' }), undefined)
  assert.equal(localeFromEnv({}), undefined)
})
