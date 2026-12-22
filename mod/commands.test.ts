import { expect, test } from 'claude-code/testing'

import { t } from '../shared/strings.mjs'
import { PROJECT_JSON, SERVER, SERVER_JSON, START, world } from './test-world'
import { statusLines } from './commands'

const RUN = (args: string) => ({ command: 'live', args, origin: { kind: 'composer' } as const, presentation: { isFullscreen: false, columns: 80 } })
const project = (disk: Record<string, string>) => JSON.parse(disk[PROJECT_JSON] ?? '{}')

test('the /live command is registered with its subcommands', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  expect(w.commands.map(c => [c.name, c.argumentHint])).toEqual([['live', '[checkpoints|movil|mobile|stop|parar|off]']])
})

test('/live while linked shows status and opens the view', async ($, on) => {
  const w = world(on, { files: { [SERVER_JSON]: SERVER } })
  await $.session.start(START)
  const { text } = await $.command.run(RUN(''))
  expect(text).toContain('http://127.0.0.1:47123/')
  expect(text).toContain('Vite')
  expect(text).toContain('http://127.0.0.1:5173')
  expect(w.tools.filter(c => c.tool === 'mcp__Claude_Browser__preview_start').length).toBe(1)
  expect(w.runs).toEqual([])
})

test('/live while inactive activates through the launcher', async ($, on) => {
  const w = world(on, { onRun: (_, disk) => { disk[SERVER_JSON] = SERVER } })
  await $.session.start(START)
  const { text } = await $.command.run(RUN(''))
  expect(w.runs.length).toBe(1)
  const argv = w.runs[0]
  expect(argv[0]).toBe('node')
  expect(argv[1].endsWith('/bin/start.mjs')).toBe(true)
  expect(argv.slice(2)).toEqual(['--activate', '--root', '/p', '--session', 's1'])
  expect(project(w.disk).enabled).toBe(true)
  expect(text).toContain(t('en', 'live.starting'))
  expect(text).toContain('http://127.0.0.1:47123/')
  expect(w.toasts).toEqual([])
})

test('/live without node explains instead of trying', async ($, on) => {
  const w = world(on, { runtimes: [] })
  await $.session.start(START)
  const { text } = await $.command.run(RUN(''))
  expect(text).toBe(t('en', 'toast.noNode'))
  expect(w.runs).toEqual([])
})

test('/live stop and /live parar pause this session', async ($, on) => {
  const w = world(on, { files: { [SERVER_JSON]: SERVER } })
  await $.session.start(START)
  for (const word of ['stop', 'parar', ' PARAR ']) {
    const { text } = await $.command.run(RUN(word))
    expect(text).toBe(t('en', 'live.stopped'))
  }
  expect(w.posts.filter(p => p.path === '/__lvd/api/stop').length).toBe(3)
  expect(project(w.disk).pausedSession).toBe('s1')
})

test('/live off disables auto-start only', async ($, on) => {
  const w = world(on, { files: { [SERVER_JSON]: SERVER } })
  await $.session.start(START)
  const { text } = await $.command.run(RUN('off'))
  expect(text).toBe(t('en', 'live.off'))
  expect(project(w.disk).autostart).toBe(false)
  expect(w.posts.some(p => p.path === '/__lvd/api/stop')).toBe(false)
})

test('unknown subcommands show help in both languages', async ($, on) => {
  world(on, { language: 'español' })
  await $.session.start(START)
  const { text } = await $.command.run(RUN('ayuda'))
  expect(text).toContain('parar')
  expect(text).toContain('/live movil')
})

test('help in English names stop', async ($, on) => {
  world(on)
  await $.session.start(START)
  const { text } = await $.command.run(RUN('help'))
  expect(text).toBe(t('en', 'live.help'))
  expect(text).toContain('/live mobile')
})

test('with no language setting and no locale in the environment, macOS speaks the system language', async ($, on) => {
  const w = world(on, { env: {}, appleLocale: 'es_ES' })
  await $.session.start(START)
  expect((await $.command.run(RUN('nope'))).text).toBe(t('es', 'live.help'))
  expect(w.runs.some(a => a.join(' ') === 'defaults read -g AppleLocale')).toBe(true)
})

test('a locale in the environment wins and macOS is not asked', async ($, on) => {
  const w = world(on, { env: { LANG: 'en_GB.UTF-8' }, appleLocale: 'es_ES' })
  await $.session.start(START)
  expect((await $.command.run(RUN('nope'))).text).toBe(t('en', 'live.help'))
  expect(w.runs.some(a => a[0] === 'defaults')).toBe(false)
})

test('/live opens the pane, even in a plain terminal', async ($, on) => {
  const w = world(on, { surfaces: ['terminal'], files: { [SERVER_JSON]: SERVER } })
  await $.session.start(START)
  expect(w.opens).toEqual([])
  const { text } = await $.command.run(RUN(''))
  expect(text).toContain('http://127.0.0.1:47123/')
  expect(w.opens.map(o => o.id)).toEqual(['live-view-design'])
})

const STATUS = {
  project: { root: '/p', kind: 'static', verified: true },
  view: { url: 'http://127.0.0.1:47123/', consoleUrl: 'http://127.0.0.1:47923/__lvd/' },
  dev: { state: 'none' },
  warnings: [],
  session: { state: 'none' },
}
const hhmm = (ms: number) => `${String(new Date(ms).getHours()).padStart(2, '0')}:${String(new Date(ms).getMinutes()).padStart(2, '0')}`

test('statusLines lists what was left half-written', async () => {
  const at = Date.UTC(2026, 11, 13, 9, 4)
  const two = statusLines('es', { ...STATUS, partials: [{ path: 'index.html', size: 3277, at }, { path: 'css/site.css', size: 512, at }] }, { noNode: false, autostart: true })
  expect(two).toContain(`A medias: index.html · 3,2 KB · ${hhmm(at)}`)
  expect(two).toContain(`    css/site.css · 512 B · ${hhmm(at)}`)
  expect(statusLines('en', { ...STATUS, partials: [{ path: 'index.html', size: 3277, at }] }, { noNode: false, autostart: true })).toContain(`Half-written: index.html · 3.2 KB · ${hhmm(at)}`)
  expect(statusLines('es', { ...STATUS, partials: [] }, { noNode: false, autostart: true })).toContain('A medias: Nada')
  expect(statusLines('es', STATUS, { noNode: false, autostart: true })).toContain('A medias: Nada')
})

test('/live shows the console link with its key', async ($, on) => {
  const key = '0123456789abcdef0123456789abcdef'
  const server = JSON.stringify({ ...JSON.parse(SERVER), consoleKey: key })
  world(on, { files: { [SERVER_JSON]: server }, language: 'español' })
  await $.session.start(START)
  const { text } = await $.command.run(RUN(''))
  const line = (text ?? '').split('\n').find(l => l.startsWith('Consola:'))
  expect(line).toBe(`Consola: http://127.0.0.1:47923/__lvd/#k=${key}`)
  // A server from before M3 has no key: the plain link, as before.
  expect(statusLines('es', STATUS, { noNode: false, autostart: true })).toContain('Consola: http://127.0.0.1:47923/__lvd/')
})

test('/live says whether there are captures', () => {
  expect(statusLines('es', { ...STATUS, shots: 'ready' }, { noNode: false, autostart: true })).toContain('Capturas: Activadas')
  expect(statusLines('en', { ...STATUS, shots: 'no-browser' }, { noNode: false, autostart: true })).toContain("Captures: Off. Chrome, Edge and Brave weren't found.")
  expect(statusLines('es', STATUS, { noNode: false, autostart: true }).some(l => l.startsWith('Capturas'))).toBe(false) // a server that says nothing of captures
})

const today = new Date().setHours(0, 0, 0, 0)
const history = (count: number) => ({
  items: Array.from({ length: count }, (_, i) => ({ id: `c${count - i}`, at: today, reason: i ? 'turn' : 'manual', summary: i === 1 ? 'La portada, más alta' : null, files: 1, changed: [], page: '/', shot: true })),
  thumb: null, tooBig: false, shots: true,
})
const urls = (w: ReturnType<typeof world>) => w.tools.filter(c => c.tool === 'mcp__Claude_Browser__preview_start').map(c => c.url)

test('/live checkpoints opens the gallery and lists the last five', async ($, on) => {
  const w = world(on, { files: { [SERVER_JSON]: SERVER, [PROJECT_JSON]: JSON.stringify({ enabled: true }) }, language: 'español', checkpoints: history(7) })
  await $.session.start(START)
  await w.clock.settle()
  const { text } = await $.command.run(RUN('checkpoints'))
  expect((text ?? '').split('\n')).toEqual(['Checkpoints', '00:00, guardado por ti', '00:00, turno de Claude · «La portada, más alta»', '00:00, turno de Claude', '00:00, turno de Claude', '00:00, turno de Claude'])
  expect(urls(w).at(-1)).toBe('http://127.0.0.1:47123/__lvd/#go=checkpoints')
  expect(w.opens.length).toBe(1) // the panel is not asked for here
})

test('/live checkpoints with none, with too many files, and without a server', async ($, on) => {
  const w = world(on, { language: 'español', runtimes: ['node'], checkpoints: history(0), onRun: (_, disk) => { disk[SERVER_JSON] = SERVER } })
  await $.session.start(START)
  const first = await $.command.run(RUN('checkpoints')) // turned on first: the ones of other days are kept
  expect(first.text).toBe(`${t('es', 'live.starting')}\nAún no hay checkpoints. Se guarda uno al acabar cada turno que cambia la web.`)
  w.answers.checkpoints = { ...history(0), tooBig: true }
  expect((await $.command.run(RUN('checkpoints'))).text).toBe(t('es', 'checkpoint.tooBig'))
})
