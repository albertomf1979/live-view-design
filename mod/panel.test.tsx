import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

import { formatClock } from '../shared/strings.mjs'
import { PROJECT_JSON, SERVER, SERVER_JSON, START, STEP, drain, fixture, streamSteps, world } from './test-world'
import type { StreamSpec, WorldOptions } from './test-world'

const PANE = {
  plugin: 'live-view-design',
  component: 'Pane',
  requestId: 'live-view-design',
  props: { title: 'Live View Design', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const
const SURFACES = ['terminal', 'desktop'] as const
const LINKED = { [SERVER_JSON]: SERVER, [PROJECT_JSON]: JSON.stringify({ root: '/p', enabled: true }) }
const URL = 'http://127.0.0.1:47123'
const RUN = (args: string) => ({ command: 'live', args, origin: { kind: 'composer' } as const, presentation: { isFullscreen: false, columns: 80 } })

/** A linked session in which the given writes are streaming (none of them has ended). */
async function writing($: Engine, on: On, specs: StreamSpec[], options: WorldOptions = {}) {
  const w = world(on, { files: LINKED, ...options })
  streamSteps(on, w.clock, specs)
  await $.session.start(START)
  for (let index = 0; index < specs.length; index++) await drain($.turn.step({ ...STEP, index }), w.clock)
  await w.clock.advance(500)
  return w
}

test('the pane shows the state, the file being written and the code of a component', async ($, on) => {
  await writing($, on, [{ name: 'subagent-write', path: '/p/src/App.jsx' }], { language: 'español' })
  const received = fixture('subagent-write').input.content ?? ''
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: 'En vivo' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: URL })).toBeUndefined() // «Abrir vista» goes there; /live says it
    expect((await ui.find({ type: 'Text', text: 'Escribiendo src/App.jsx' }))?.props.dimColor).toBeFalsy() // light enough on a dark theme
    expect(await ui.find({ type: 'Text', text: 'Código en curso' })).toBeDefined()
    const code = await ui.find({ type: 'Code' })
    const source = String(code?.props.source ?? '')
    expect(source.length).toBeGreaterThan(0)
    expect(received.endsWith(source)).toBe(true)
    expect(source.split('\n').length).toBeLessThanOrEqual(40)
    await ui.unmount()
  }
})

test('the pane speaks English when the session does', async ($, on) => {
  await writing($, on, [{ name: 'subagent-write', path: '/p/src/App.jsx' }], { language: 'en' })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: 'Live' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Writing src/App.jsx' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Code in progress' })).toBeDefined()
    await ui.unmount()
  }
})

test('HTML and CSS writes show the file but no code', async ($, on) => {
  await writing($, on, [{ name: 'subagent-write', path: '/p/index.html' }], { language: 'en' })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: 'Writing index.html' })).toBeDefined()
    expect(await ui.find({ type: 'Code' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: 'Code in progress' })).toBeUndefined()
    await ui.unmount()
  }
})

test('two writers at once say so', async ($, on) => {
  await writing($, on, [{ name: 'subagent-write', path: '/p/a.html', id: 'toolu_a' }, { name: 'subagent-write', path: '/p/b.html', id: 'toolu_b' }], { language: 'español' })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: '2 escrituras a la vez' }))?.props.dimColor).toBeFalsy()
    await ui.unmount()
  }
})

test('Open view opens the view again', async ($, on) => {
  const w = await writing($, on, [{ name: 'subagent-write', path: '/p/index.html' }], { language: 'en' })
  const previews = () => w.tools.filter(call => call.tool === 'mcp__Claude_Browser__preview_start')
  for (const surface of SURFACES) {
    const before = previews().length
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Button' }))?.text).toBe('Open view')
    await ui.press({ key: 'open' })
    expect(previews().length).toBe(before + 1)
    expect(previews().at(-1)).toMatchObject({ url: `${URL}/` })
    await ui.unmount()
  }
})

test('without a server the pane explains how it turns on', async ($, on) => {
  world(on, { language: 'español' })
  await $.session.start(START)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: 'Inactivo' })).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /se enciende cuando Claude escribe un archivo visual/ }))?.props.dimColor).toBeFalsy()
    expect(await ui.find({ type: 'Button' })).toBeUndefined()
    await ui.unmount()
  }
})

test('after /live stop the pane says it is off for this session', async ($, on) => {
  const w = world(on, { files: LINKED, language: 'español' })
  await $.session.start(START)
  await w.clock.advance(500)
  await $.command.run(RUN('stop'))
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: 'Apagado en esta sesión' })).toBeDefined()
    await ui.unmount()
  }
})

test('the pane opens by itself on the desktop and in a docked terminal, not in a plain one', async ($, on) => {
  const w = world(on, { surfaces: ['desktop'], files: LINKED })
  await $.session.start(START)
  await w.clock.advance(500)
  expect(w.opens).toEqual([{ id: 'live-view-design', title: 'Live View Design' }])
})

test('a docked terminal opens the pane by itself', async ($, on) => {
  on('state.get', (_, e, next) => (e.key === 'terminalDocks' ? { value: { value: true, version: 1 } } : next(e)))
  const w = world(on, { surfaces: ['terminal'], files: LINKED })
  await $.session.start(START)
  await w.clock.advance(500)
  expect(w.opens.map(o => o.id)).toEqual(['live-view-design'])
})

test('a plain terminal does not open the pane by itself', async ($, on) => {
  const w = world(on, { surfaces: ['terminal'], files: LINKED })
  await $.session.start(START)
  await w.clock.advance(500)
  expect(w.opens).toEqual([])
})

test('the desktop app attaching after the link opens the pane then', async ($, on) => {
  const w = world(on, { surfaces: [], files: LINKED })
  await $.session.start(START)
  await w.clock.advance(500)
  expect(w.opens).toEqual([])
  await $.session.attach({ surface: 'desktop', clientId: 'c1' })
  await w.clock.advance(500)
  expect(w.opens.map(o => o.id)).toEqual(['live-view-design'])
})

// The kit cannot raise the person's close; what it can check is the rule behind it: once opened unasked, never again
// unasked, so a pane the person closed stays closed until /live.
test('a pane opened unasked once is not opened again unasked', async ($, on) => {
  const w = world(on, { surfaces: ['desktop'], files: LINKED })
  await $.session.start(START)
  await w.clock.advance(500)
  await $.session.attach({ surface: 'desktop', clientId: 'c2' })
  await w.clock.advance(500)
  expect(w.opens.length).toBe(1)
})

const BAND = {
  plugin: 'live-view-design',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 10, bodyColumns: 100, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const

test('the band sums up the state while the pane is closed', async ($, on) => {
  await writing($, on, [{ name: 'subagent-write', path: '/p/index.html' }], { language: 'español', panesPlaced: false })
  const desktop = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const row = await desktop.find({ type: 'Text', text: /^Live View Design/ })
  expect(row?.text).toBe('Live View Design · Escribiendo index.html') // «En vivo» goes without saying while it writes
  expect(row?.props.dimColor).toBeFalsy()
  await desktop.unmount()
  const terminal = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await terminal.find({ type: 'Text', text: /^Live View Design/ }))?.text).toBe('Live View Design · Escribiendo index.html · /live abre el panel')
  await terminal.unmount()
})

test('no band while the pane is placed, nor without a server', async ($, on) => {
  await writing($, on, [{ name: 'subagent-write', path: '/p/index.html' }], { surfaces: ['desktop'] })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ type: 'Text', text: /^Live View Design/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('no band without a server', async ($, on) => {
  world(on)
  await $.session.start(START)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ type: 'Text', text: /^Live View Design/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('a terminal whose band says it docks panes gets the pane at the next chance', async ($, on) => {
  const w = world(on, { surfaces: ['terminal'], files: LINKED })
  await $.session.start(START)
  await w.clock.advance(500)
  expect(w.opens).toEqual([])
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal', viewport: { columns: 200, rows: 50, isFullscreen: true } })
  await ui.unmount()
  await $.session.attach({ surface: 'terminal', clientId: 't2' })
  await w.clock.advance(500)
  expect(w.opens.map(o => o.id)).toEqual(['live-view-design'])
})

test('a saved write says when it was saved; one that was not, says so', async ($, on) => {
  const w = await writing($, on, [{ name: 'subagent-write', path: '/p/index.html', id: 'toolu_ok' }], { language: 'español' })
  await $.tool.call({ tool: 'Write', tool_use_id: 'toolu_ok', file_path: '/p/index.html', content: 'x' })
  await w.clock.advance(500)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^Guardado index\.html · \d\d:\d\d$/ }))).toBeDefined()
  await ui.unmount()
})

test("a write that was not saved says so, in the person's words", async ($, on) => {
  const w = await writing($, on, [{ name: 'subagent-write', path: '/p/index.html', id: 'toolu_no' }], { language: 'en', denyWrites: true })
  await $.tool.call({ tool: 'Write', tool_use_id: 'toolu_no', file_path: '/p/index.html', content: 'x' })
  await w.clock.advance(500)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: "index.html wasn't saved" })).toBeDefined()
  await ui.unmount()
})

test('with nothing written yet the pane says it is waiting for Claude', async ($, on) => {
  const w = world(on, { files: LINKED, language: 'español' })
  await $.session.start(START)
  await w.clock.advance(500)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: 'Esperando a que Claude escriba' })).toBeDefined()
  await ui.unmount()
})

test('the pane has a comment box; sending it clears it and lists the comment with its state', async ($, on) => {
  const w = world(on, { files: LINKED, language: 'español' })
  await $.session.start(START)
  await w.clock.settle()
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const box = await ui.find({ type: 'Input' })
    expect(box?.props.placeholder).toBe('Comentario para Claude')
    expect(box?.props.submitLabel).toBe('Enviar')
    await ui.input({ key: 'comment', text: `más aire ${surface}`, kind: 'change' })
    expect((await ui.find({ type: 'Input' }))?.props.value).toBe(`más aire ${surface}`)
    await ui.input({ key: 'comment', text: `más aire ${surface}` })
    await w.clock.advance(100)
    expect((await ui.find({ type: 'Input' }))?.props.value).toBe('')
    expect(await ui.find({ type: 'Text', text: `más aire ${surface} · Abrió un turno nuevo` })).toBeDefined()
    await ui.unmount()
  }
  expect(w.submits.map(s => s.text)).toEqual(['[Live View Design] Comentario: «más aire terminal»', '[Live View Design] Comentario: «más aire desktop»'])
})

test('Stop is offered only while Claude works, Continue only after a stop; the state says when it stopped', async ($, on) => {
  const w = world(on, { files: LINKED, language: 'español' })
  await $.session.start(START)
  await w.clock.settle()
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Button', text: 'Parar' })).toBeUndefined()
    expect(await ui.find({ type: 'Button', text: 'Continuar' })).toBeUndefined()
    await $.turn.start({ text: 'go', turnId: `t-${surface}` })
    expect(await ui.find({ type: 'Button', text: 'Parar' })).toBeDefined()
    await ui.press({ key: 'stop' })
    expect(w.aborts.at(-1)).toEqual({ turnId: `t-${surface}` }) // at once
    await $.turn.complete({ turnId: `t-${surface}`, answer: '', durationMs: 1, isAborted: true, reason: 'aborted' })
    expect(await ui.find({ type: 'Text', text: /^Parado a las \d\d:\d\d$/ })).toBeDefined()
    expect(await ui.find({ type: 'Button', text: 'Parar' })).toBeUndefined()
    await ui.press({ key: 'continue' })
    await w.clock.advance(100)
    expect(w.submits.at(-1)?.text).toBe('[Live View Design] Continúa donde lo dejaste.')
    expect(await ui.find({ type: 'Button', text: 'Continuar' })).toBeUndefined()
    await ui.unmount()
  }
})

test('while paused the pane says so, what Claude was about to do, and offers Continue and Stop; a pause asked says so', async ($, on) => {
  const w = world(on, { files: LINKED, language: 'español' })
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'go', turnId: 't1' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Button', text: 'Pausar' })).toBeDefined()
  await ui.press({ key: 'pause' })
  expect(await ui.find({ type: 'Text', text: 'Pausa pedida: Claude se detendrá antes de su siguiente herramienta' })).toBeDefined()
  void $.tool.call({ tool: 'Write', tool_use_id: 'toolu_1', file_path: '/p/index.html', content: 'x' } as never)
  await w.clock.advance(100)
  expect(await ui.find({ type: 'Text', text: 'En pausa' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Iba a: Write · index.html' })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: 'Continuar' })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: 'Parar' })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: 'Pausar' })).toBeUndefined()
  await ui.press({ key: 'continue' })
  await w.clock.advance(100)
  expect(await ui.find({ type: 'Text', text: 'En pausa' })).toBeUndefined()
  await ui.unmount()
})

// Open is not the same as in view: in a split window the app showed neither the panel nor the dialog, and with the band quiet
// too a pause of over an hour looked like a hang (app test, 19/12).
test('a pause shows in the band even while the pane counts as placed', async ($, on) => {
  const w = world(on, { files: LINKED, language: 'español', surfaces: ['desktop'] })
  await $.session.start(START)
  await w.clock.settle()
  const text = async (surface: (typeof SURFACES)[number]) => {
    const ui = await $.ui.mount({ ...BAND, surface })
    const row = await ui.find({ type: 'Text', text: /^Live View Design/ })
    await ui.unmount()
    return row?.text
  }
  await $.turn.start({ text: 'go', turnId: 't1' })
  expect(await text('desktop')).toBeUndefined() // the pane is placed: no band, as ever
  w.queueAction({ id: 'p1', kind: 'pause' })
  await w.clock.advance(300)
  const held = $.tool.call({ tool: 'Write', tool_use_id: 'toolu_1', file_path: '/p/index.html', content: 'x' })
  await w.clock.advance(100)
  for (const surface of SURFACES) expect(await text(surface)).toBe('Live View Design · En pausa · Write · index.html') // no hint to open a pane that is open
  w.queueAction({ id: 'c1', kind: 'continue' })
  await w.clock.advance(300)
  await held
  expect(await text('desktop')).toBeUndefined()
})

test('the band says Claude is paused and what it was about to do', async ($, on) => {
  const w = world(on, { files: LINKED, language: 'español', panesPlaced: false })
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'go', turnId: 't1' })
  w.queueAction({ id: 'p1', kind: 'pause' })
  await w.clock.advance(300)
  void $.tool.call({ tool: 'Write', tool_use_id: 'toolu_1', file_path: '/p/index.html', content: 'x' } as never)
  await w.clock.advance(100)
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ type: 'Text', text: /^Live View Design/ }))?.text).toBe('Live View Design · En pausa · Write · index.html')
  await band.unmount()
  w.answerAsk('Continuar')
})

test('while only subagents work the pane offers Pause, not Stop: the mod cannot cut a subagent', async ($, on) => {
  const w = world(on, { files: LINKED, language: 'español' })
  await $.session.start(START)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.start({ text: 'sub', turnId: 's1', agentId: 'a1' })
  await $.turn.complete({ turnId: 't1', answer: '', durationMs: 1, isAborted: false, reason: 'answer' })
  await w.clock.settle()
  expect(await ui.find({ type: 'Button', text: 'Pausar' })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: 'Parar' })).toBeUndefined()
  await ui.unmount()
})

// ——— the last capture and the checkpoints ———

const KEY = '0123456789abcdef0123456789abcdef'
const KEYED = { ...LINKED, [SERVER_JSON]: JSON.stringify({ ...JSON.parse(SERVER), consoleKey: KEY, consolePort: 47923 }) }
const CONSOLE = `http://127.0.0.1:47923/__lvd/#k=${KEY}`
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC' // one white pixel
const today = new Date().setHours(0, 0, 0, 0)
const item = (id: string, at: number, reason: string) => ({ id, at, reason, summary: null, files: 3, changed: [], page: '/', shot: true })
const ITEMS = [item('c4', today + 4, 'turn'), item('c3', today + 3, 'manual'), item('c2', today + 2, 'turn')]
const HISTORY = { items: ITEMS, thumb: { id: 'c4', png: PNG }, tooBig: false, shots: true }
const ofTurn = `${formatClock(today)}, turno de Claude`
const opened = (w: ReturnType<typeof world>) => w.tools.filter(call => call.tool === 'mcp__Claude_Browser__preview_start').map(call => call.url)

async function linked($: Engine, on: On, options: WorldOptions = {}) {
  const w = world(on, { files: KEYED, language: 'español', checkpoints: HISTORY, ...options })
  await $.session.start(START)
  await w.clock.settle()
  return w
}

test('the panel shows the last capture, the Checkpoint button and the last three', async ($, on) => {
  await linked($, on)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const picture = await ui.find({ type: 'Image' })
    expect(picture?.props.source).toEqual({ png: PNG })
    expect(picture?.props.alt).toBe(' ') // Claude Code draws it dim: the moment is said in plain text under it
    expect(Number(picture?.props.columns)).toBeLessThanOrEqual(60)
    expect((await ui.findAll({ type: 'Button' })).map(b => b.text)).toEqual(['Abrir vista', 'Abrir consola', 'Checkpoint', 'Abrir en el móvil', 'Restaurar', 'Restaurar', 'Restaurar'])
    expect((await ui.find({ type: 'Text', text: 'Checkpoints' }))?.props.dimColor).toBeFalsy()
    expect((await ui.findAll({ type: 'Text', text: ofTurn })).length).toBe(3) // under the capture, and two of the three
    expect((await ui.findAll({ type: 'Text', text: `${formatClock(today)}, guardado por ti` })).length).toBe(1)
    await ui.unmount()
  }
})

test('while a component is being written, its code takes the place of the capture', async ($, on) => {
  await writing($, on, [{ name: 'subagent-write', path: '/p/src/App.jsx' }], { language: 'español', checkpoints: HISTORY })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Code' })).toBeDefined()
  expect(await ui.find({ type: 'Image' })).toBeUndefined()
  expect((await ui.findAll({ type: 'Text', text: ofTurn })).length).toBe(2) // the list alone
  await ui.unmount()
})

test('where no picture can be drawn, the panel draws none', async ($, on) => {
  await linked($, on)
  for (const surface of ['vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Image' })).toBeUndefined()
    expect((await ui.findAll({ type: 'Text', text: ofTurn })).length).toBe(2) // no caption of a picture that is not there
    await ui.unmount()
  }
})

test('a picture Claude Code would refuse is left out: it would take the whole panel with it', async ($, on) => {
  const w = await linked($, on)
  for (const png of ['', 'iVBORw0KGgo=', '/9j/4AAQSkZJRgABAQAAAQABAAD', PNG + 'A'.repeat(3 * 1024 * 1024), 7]) {
    w.answers.checkpoints = { ...HISTORY, thumb: { id: 'c4', png } }
    w.queueAction({ id: 'k1', kind: 'checkpoints' })
    await w.clock.advance(300)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await ui.find({ type: 'Image' })).toBeUndefined()
    expect((await ui.findAll({ type: 'Button', text: 'Restaurar' })).length).toBe(3)
    await ui.unmount()
  }
})

test('Checkpoint says what it did', async ($, on) => {
  const answer = { id: 'c5', at: today + 5, created: true }
  const w = await linked($, on, { checkpointMade: answer })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const [said, read] = [w.toasts.length, w.gets.length]
  await ui.press({ key: 'checkpoint' })
  expect(w.posts.filter(p => p.path === '/__lvd/api/checkpoint').map(p => p.body)).toEqual([{ reason: 'manual' }])
  expect(w.toasts.slice(said)).toEqual([`Checkpoint guardado a las ${formatClock(today)}`])
  expect(w.gets.length).toBe(read + 1) // the list has it now
  answer.created = false
  await ui.press({ key: 'checkpoint' })
  expect(w.toasts.at(-1)).toBe(`Ya estaba guardado: nada ha cambiado desde las ${formatClock(today)}`)
  w.net.down = true
  await ui.press({ key: 'checkpoint' })
  expect(w.toasts.at(-1)).toBe('Live View Design no responde. Escribe /live en Claude Code para encenderlo.')
  expect(await ui.find({ type: 'Image' })).toBeDefined() // what was known stays
  await ui.unmount()
})

test('a checkpoint in the panel opens the console on it, and Open console the console', async ($, on) => {
  const w = await linked($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'restore-c3' })
  expect(opened(w).at(-1)).toBe(`${CONSOLE}&go=c3`)
  await ui.press({ key: 'console' })
  expect(opened(w).at(-1)).toBe(CONSOLE)
  expect(w.posts.some(p => p.path === '/__lvd/api/open-browser')).toBe(false)
  await ui.unmount()
})

test('in a terminal the server opens the console in the browser', async ($, on) => {
  const w = await linked($, on, { surfaces: ['terminal'] })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'restore-c3' })
  await ui.press({ key: 'console' })
  expect(w.posts.filter(p => p.path === '/__lvd/api/open-browser').slice(-2).map(p => p.body)).toEqual([{ go: 'console', at: 'c3' }, { go: 'console' }])
  await ui.unmount()
})

test('too large a folder, or no browser, is said once', async ($, on) => {
  const w = await linked($, on, { checkpoints: { ...HISTORY, thumb: null, shots: false } })
  const said = async (text: RegExp) => {
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    const found = await ui.findAll({ type: 'Text', text })
    const buttons = (await ui.findAll({ type: 'Button' })).map(b => b.text)
    await ui.unmount()
    return { times: found.length, dim: found.some(f => f.props.dimColor), buttons }
  }
  expect(await said(/^Sin c/)).toEqual({ times: 1, dim: false, buttons: ['Abrir vista', 'Abrir consola', 'Checkpoint', 'Abrir en el móvil', 'Restaurar', 'Restaurar', 'Restaurar'] })
  w.answers.checkpoints = { items: [], thumb: null, tooBig: true, shots: false }
  w.queueAction({ id: 'k1', kind: 'checkpoints' })
  await w.clock.advance(300)
  expect(await said(/^Sin c/)).toEqual({ times: 1, dim: false, buttons: ['Abrir vista', 'Abrir consola', 'Abrir en el móvil'] }) // a button that can do nothing is not offered
  expect(await said(/^Sin checkpoints: esta carpeta/)).toMatchObject({ times: 1 })
})

test('with no checkpoint yet there is no list, and nothing said about it', async ($, on) => {
  await linked($, on, { checkpoints: { items: [], thumb: null, tooBig: false, shots: true } })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: 'Checkpoints' })).toBeUndefined()
  expect((await ui.findAll({ type: 'Button' })).map(b => b.text)).toEqual(['Abrir vista', 'Abrir consola', 'Checkpoint', 'Abrir en el móvil'])
  await ui.unmount()
})

test('Pause and Stop sit at opposite ends, and Stop stays at its own when Pause goes', async ($, on) => {
  const w = await linked($, on)
  await $.turn.start({ text: 'go', turnId: 't1' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const ends = async () => (await ui.findAll({ type: 'Box' })).filter(b => b.props.key === 'control').map(b => b.props.justifyContent)
  expect(await ends()).toEqual(['space-between'])
  await ui.press({ key: 'pause' }) // a second press on the same place must not be Stop
  expect(await ui.find({ type: 'Button', text: 'Pausar' })).toBeUndefined()
  expect(await ui.find({ type: 'Button', text: 'Parar' })).toBeDefined()
  expect(await ends()).toEqual(['flex-end'])
  expect((await ui.findAll({ type: 'Button' })).at(-1)?.text).toBe('Parar')
  expect(w.aborts).toEqual([])
  await ui.unmount()
})
