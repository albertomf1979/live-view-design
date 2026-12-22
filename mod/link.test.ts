import { expect, mock, test } from 'claude-code/testing'

import { t } from '../shared/strings.mjs'
import { consoleLink, entryUrl } from './link'
import { DIR, PROJECT_JSON, SERVER, SERVER_JSON, START, world } from './test-world'

const COMPOSE = { model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] }

const saved = (w: ReturnType<typeof world>) => w.posts.filter(p => p.path === '/__lvd/api/saved').map(p => p.body)

test('a visual write links once and announces once (desktop)', async ($, on) => {
  const w = world(on, { files: { [SERVER_JSON]: SERVER } })
  await $.session.start(START)
  await $.tool.call({ tool: 'Write', file_path: '/p/index.html', content: '<h1>a</h1>' })
  await w.clock.settle()
  await $.tool.call({ tool: 'Write', file_path: '/p/index.html', content: '<h1>b</h1>' })
  await w.clock.settle()
  expect(w.toasts).toEqual(['Live view ready · http://127.0.0.1:47123'])
  expect(w.tools.filter(c => c.tool === 'mcp__Claude_Browser__preview_start').map(c => ({ tool: c.tool, url: c.url }))).toEqual([
    { tool: 'mcp__Claude_Browser__preview_start', url: 'http://127.0.0.1:47123/' },
  ])
  expect(w.tools.filter(c => c.tool === 'mcp__ccd_view__show_pane').length).toBe(1)
  expect(saved(w)).toEqual([{ path: 'index.html', ok: true }, { path: 'index.html', ok: true }])
  expect(w.posts.find(p => p.path === '/__lvd/api/session')?.body).toEqual({ event: 'start', sessionId: 's1', lang: 'en' })
})

test('the view opens through the console, which keeps the key', async ($, on) => {
  const server = JSON.stringify({ ...JSON.parse(SERVER), consolePort: 47923, consoleKey: 'a1' })
  const w = world(on, { files: { [SERVER_JSON]: server } })
  await $.session.start(START)
  await $.tool.call({ tool: 'Write', file_path: '/p/index.html', content: '<h1>a</h1>' })
  await w.clock.settle()
  expect(previewStarts(w)).toEqual(['http://127.0.0.1:47923/__lvd/open#k=a1'])
  expect(w.toasts).toEqual(['Live view ready · http://127.0.0.1:47123']) // what is told is the page's address
})

test('entryUrl and consoleLink, with a key and without', async () => {
  const link = { url: 'http://127.0.0.1:1', port: 1, token: 't', root: '/p' }
  const full = { ...link, consoleUrl: 'http://127.0.0.1:2/__lvd/', consoleKey: 'a1' }
  expect(entryUrl(full)).toBe('http://127.0.0.1:2/__lvd/open#k=a1')
  expect(entryUrl(link)).toBe('http://127.0.0.1:1/')
  expect(consoleLink(full)).toBe('http://127.0.0.1:2/__lvd/#k=a1')
  expect(consoleLink(full, '20261219-154200')).toBe('http://127.0.0.1:2/__lvd/#k=a1&go=20261219-154200')
  expect(consoleLink(link)).toBe('http://127.0.0.1:1/__lvd/')
})

test('non-visual or outside writes do nothing', async ($, on) => {
  const w = world(on, { files: { [SERVER_JSON]: SERVER } })
  await $.session.start(START)
  await $.tool.call({ tool: 'Write', file_path: '/p/README.md', content: 'x' })
  await $.tool.call({ tool: 'Write', file_path: '/tmp/x.html', content: 'x' })
  await w.clock.settle()
  expect(w.reads.includes(SERVER_JSON)).toBe(false)
  expect(w.toasts).toEqual([])
  expect(w.posts).toEqual([])
})

test('terminal opens the system browser through the server', async ($, on) => {
  const w = world(on, { surface: 'terminal', files: { [SERVER_JSON]: SERVER } })
  await $.session.start({ ...START, surface: 'terminal' })
  await $.tool.call({ tool: 'Edit', file_path: '/p/style.css', old_string: 'a', new_string: 'b' })
  await w.clock.settle()
  expect(w.posts.some(p => p.path === '/__lvd/api/open-browser')).toBe(true)
  expect(w.tools.some(c => c.tool === 'mcp__Claude_Browser__preview_start')).toBe(false)
})

test('a denied write reports ok:false', async ($, on) => {
  const w = world(on, { denyWrites: true, files: { [SERVER_JSON]: SERVER } })
  await $.session.start(START)
  await $.tool.call({ tool: 'Write', file_path: '/p/index.html', content: 'x' })
  await w.clock.settle()
  expect(saved(w)).toEqual([{ path: 'index.html', ok: false }])
})

test('no node: explains once and does not poll', async ($, on) => {
  const w = world(on, { runtimes: [] })
  await $.session.start(START)
  await $.tool.call({ tool: 'Write', file_path: '/p/index.html', content: 'a' })
  await w.clock.settle()
  await $.tool.call({ tool: 'Write', file_path: '/p/index.html', content: 'b' })
  await w.clock.settle()
  expect(w.toasts).toEqual(["Live View Design needs Node 20 or later and can't find it. The rest of Claude Code works as usual."])
  expect(w.reads.includes(SERVER_JSON)).toBe(false)
})

test('an old node, reported by the launcher, is explained once', async ($, on) => {
  const w = world(on, { files: { '/h/.live-view-design/launcher-error.json': JSON.stringify({ code: 'node-too-old', version: '18', at: 1 }) } })
  await $.session.start(START)
  await $.tool.call({ tool: 'Write', file_path: '/p/index.html', content: 'a' })
  await w.clock.settle()
  await $.tool.call({ tool: 'Write', file_path: '/p/a.css', content: 'b' })
  await w.clock.settle()
  expect(w.toasts).toEqual(['Live View Design needs Node 20 or later; you have 18.'])
})

test('the section is added only while linked', async ($, on) => {
  const w = world(on, { files: { [SERVER_JSON]: SERVER } })
  on('prompt.compose', () => ({ sections: [{ id: 'base', text: 'x', scope: 'shared' }] }))
  await $.session.start(START)
  expect((await $.prompt.compose(COMPOSE)).sections.map(s => s.id)).toEqual(['base'])
  await $.tool.call({ tool: 'Write', file_path: '/p/index.html', content: 'a' })
  await w.clock.settle()
  const sections = (await $.prompt.compose(COMPOSE)).sections
  expect(sections.map(s => s.id)).toEqual(['base', 'live-view-design'])
  expect(sections[1].scope).toBe('session')
  expect(sections[1].text).toContain('http://127.0.0.1:47123/')
})

test('a project already on links at session start, without a write', async ($, on) => {
  const w = world(on, { files: { [SERVER_JSON]: SERVER, [`${DIR}/project.json`]: JSON.stringify({ root: '/p', enabled: true, autostart: true }) } })
  await $.session.start(START)
  await w.clock.settle()
  expect(w.toasts.length).toBe(1)
  expect(w.posts.some(p => p.path === '/__lvd/api/session')).toBe(true)
})

test('session end reports the reason', async ($, on) => {
  const w = world(on, { files: { [SERVER_JSON]: SERVER } })
  on('session.end', () => ({ sessionId: 's1' }))
  await $.session.start(START)
  await $.tool.call({ tool: 'Write', file_path: '/p/index.html', content: 'a' })
  await w.clock.settle()
  await $.session.end({ reason: 'prompt_input_exit' })
  expect(w.posts.filter(p => p.path === '/__lvd/api/session').map(p => p.body).at(-1)).toEqual({ event: 'end', sessionId: 's1', reason: 'prompt_input_exit' })
})

test('a link that appears after the thread started reaches Claude once, as a row', async ($, on) => {
  const w = world(on)
  const session = mock.session(on)
  on('prompt.compose', () => ({ sections: [] }))
  await $.session.start(START)
  await w.clock.settle()
  const first = await $.prompt.compose(COMPOSE)
  expect(first.sections.some(s => s.id === 'live-view-design')).toBe(false)
  w.disk[SERVER_JSON] = SERVER
  for (const content of ['<h1>a</h1>', '<h1>b</h1>']) {
    await $.tool.call({ tool: 'Write', file_path: '/p/index.html', content })
    await w.clock.settle()
  }
  const rows = session.appended().map(r => JSON.stringify(r.message))
  expect(rows.filter(r => r.includes('http://127.0.0.1:47123/')).length).toBe(1)
})

test('a thread that starts linked carries the section and gets no extra row', async ($, on) => {
  const w = world(on, { files: { [SERVER_JSON]: SERVER, [PROJECT_JSON]: JSON.stringify({ enabled: true }) } })
  const session = mock.session(on)
  on('prompt.compose', () => ({ sections: [] }))
  await $.session.start(START)
  await w.clock.settle()
  const composed = await $.prompt.compose(COMPOSE)
  expect(composed.sections.some(s => s.id === 'live-view-design')).toBe(true)
  await $.tool.call({ tool: 'Write', file_path: '/p/index.html', content: '<h1>a</h1>' })
  await w.clock.settle()
  expect(session.appended().length).toBe(0)
})

test('missing dependencies and a failed dev server are told once each', async ($, on) => {
  const w = world(on, { files: { [SERVER_JSON]: SERVER }, status: { warnings: [{ code: 'missing-deps' }, { code: 'kind-unverified' }] } })
  await $.session.start(START)
  for (const content of ['a', 'b']) {
    await $.tool.call({ tool: 'Write', file_path: '/p/index.html', content })
    await w.clock.settle()
  }
  w.status.warnings = [{ code: 'missing-deps' }, { code: 'dev-failed', detail: 'boom' }]
  await $.tool.call({ tool: 'Write', file_path: '/p/index.html', content: 'c' })
  await w.clock.settle()
  expect(w.toasts.filter(x => x === t('en', 'toast.missingDeps')).length).toBe(1)
  expect(w.toasts.filter(x => x === t('en', 'toast.devFailed')).length).toBe(1)
  expect(w.toasts.length).toBe(3)
})

test('a shell command that started a server links once, like a write (Bash)', async ($, on) => {
  const w = world(on, { files: { [SERVER_JSON]: SERVER } })
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: "sed -i '' 's/a/b/' index.html" })
  await w.clock.settle()
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await w.clock.settle()
  expect(w.toasts).toEqual(['Live view ready · http://127.0.0.1:47123'])
  expect(w.tools.filter(c => c.tool === 'mcp__Claude_Browser__preview_start').length).toBe(1)
  expect(w.posts.filter(p => p.path === '/__lvd/api/session').map(p => (p.body as { event: string }).event)).toEqual(['start'])
  expect(saved(w)).toEqual([])
})

test('a shell command that started nothing links nothing and stops looking after the hook timeout (Bash)', async ($, on) => {
  const w = world(on, {})
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await w.clock.advance(6000) // the hook's 5 s timeout: a server started by it shows up by then or never
  const looks = w.reads.filter(r => r === SERVER_JSON).length
  await w.clock.advance(10_000)
  expect(looks).toBeGreaterThan(0)
  expect(w.reads.filter(r => r === SERVER_JSON).length).toBe(looks)
  expect(w.toasts).toEqual([])
  expect(w.posts).toEqual([])
})

test('a shell command in a project switched off is not even looked at (Bash)', async ($, on) => {
  const w = world(on, { files: { [PROJECT_JSON]: JSON.stringify({ root: '/p', enabled: true, autostart: false }), [SERVER_JSON]: SERVER } })
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await w.clock.settle()
  expect(w.reads.includes(SERVER_JSON)).toBe(false)
  expect(w.toasts).toEqual([])
})

const previewStarts = (w: ReturnType<typeof world>) => w.tools.filter(c => c.tool === 'mcp__Claude_Browser__preview_start').map(c => c.url)
const ON = JSON.stringify({ root: '/p', enabled: true, autostart: true })

test('a project already on links at start and opens the view once the desktop app attaches, not before', async ($, on) => {
  const w = world(on, { surfaces: [], files: { [PROJECT_JSON]: ON, [SERVER_JSON]: SERVER } })
  await $.session.start(START)
  await w.clock.settle()
  expect(w.posts.some(p => p.path === '/__lvd/api/session')).toBe(true)
  expect(previewStarts(w)).toEqual([])
  expect(w.posts.some(p => p.path === '/__lvd/api/open-browser')).toBe(false)
  await $.session.attach({ surface: 'mobile', clientId: 'phone' })
  await w.clock.settle()
  expect(previewStarts(w)).toEqual([])
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' })
  await w.clock.settle()
  expect(previewStarts(w)).toEqual(['http://127.0.0.1:47123/'])
  expect(w.tools.filter(c => c.tool === 'mcp__ccd_view__show_pane').length).toBe(1)
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:2' })
  await w.clock.settle()
  expect(previewStarts(w).length).toBe(1)
})

test('a phone attached before the desktop app does not hide it (Remote Control)', async ($, on) => {
  const w = world(on, { surfaces: ['mobile', 'desktop'], files: { [SERVER_JSON]: SERVER } })
  await $.session.start(START)
  await $.tool.call({ tool: 'Write', file_path: '/p/index.html', content: '<h1>a</h1>' })
  await w.clock.settle()
  expect(previewStarts(w)).toEqual(['http://127.0.0.1:47123/'])
  expect(w.posts.some(p => p.path === '/__lvd/api/open-browser')).toBe(false)
})
