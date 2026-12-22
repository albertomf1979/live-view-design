import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { PROJECT_JSON, SERVER, SERVER_JSON, START, STEP, drain, streamFixture, world } from './test-world'
import type { WorldOptions } from './test-world'

// Pause: the next tool waits in a dialog of the plugin's own that Continue closes from anywhere.
const PAUSE_ID = 'live-view-design-pause'
const LINKED = { [SERVER_JSON]: SERVER, [PROJECT_JSON]: JSON.stringify({ root: '/p', enabled: true }) }
const PANE = {
  plugin: 'live-view-design',
  component: 'Pane',
  requestId: 'live-view-design',
  props: { title: 'Live View Design', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const
const WRITE = { tool: 'Write', tool_use_id: 'toolu_1', file_path: '/p/index.html', content: '<h1>x</h1>' } as const
const STOPPED = '[Live View Design] La persona paró aquí.'

/** A linked session, Claude working on turn t1, with a pause asked from the console. */
async function paused($: Engine, on: Parameters<typeof world>[0], options: WorldOptions = {}) {
  const w = world(on, { files: LINKED, language: 'español', ...options })
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'go', turnId: 't1' })
  w.queueAction({ id: 'p1', kind: 'pause' })
  await w.clock.advance(300)
  return w
}

/** Starts a tool call and says whether it has finished, without waiting for it. */
function calling($: Engine, input: Record<string, unknown>) {
  const state = { done: false, result: undefined as unknown }
  const promise = $.tool.call(input as never).then(result => {
    state.done = true
    state.result = result
    return result
  })
  return { state, promise }
}

const reached = (w: ReturnType<typeof world>, id: string) => w.tools.some(t => t.tool_use_id === id)

// The kit's runtime has timers; the mod's own types (no DOM, no Node) do not name them. Real time, not the mocked clock.
declare const setTimeout: (run: (value?: unknown) => void, ms: number) => unknown

test('a tool started after Pause is held until Continue', async ($, on) => {
  const w = await paused($, on)
  expect(w.controls.at(-1)?.pauseArmed).toBe(true)
  const call = calling($, WRITE)
  await w.clock.advance(100)
  expect(call.state.done).toBe(false)
  expect(reached(w, 'toolu_1')).toBe(false)
  expect(w.opens.at(-1)).toEqual({ id: PAUSE_ID, title: 'En pausa', focus: true, wait: true })
  expect(w.controls.at(-1)?.paused).toEqual({ at: expect.any(Number), action: 'Write · index.html' })
  w.closePane(PAUSE_ID, { answer: 'continue' })
  await call.promise
  expect(reached(w, 'toolu_1')).toBe(true)
  await w.clock.advance(100)
  expect(w.controls.at(-1)?.paused).toBe(null)
  expect(w.controls.at(-1)?.pauseArmed).toBe(undefined)
  const next = calling($, { ...WRITE, tool_use_id: 'toolu_2' }) // the pause is over: the next tool runs
  await next.promise
  expect(reached(w, 'toolu_2')).toBe(true)
})

test('a tool already being written when Pause is pressed runs; the next one is held', async ($, on) => {
  const w = world(on, { files: LINKED, language: 'español' })
  streamFixture(on, w.clock, 'write-html', { path: '/p/index.html', id: 'toolu_w' })
  await $.session.start(START)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await drain($.turn.step(STEP), w.clock)
  w.queueAction({ id: 'p1', kind: 'pause' })
  await w.clock.advance(300)
  await $.tool.call({ ...WRITE, tool_use_id: 'toolu_w' } as never)
  expect(reached(w, 'toolu_w')).toBe(true)
  const held = calling($, { ...WRITE, tool_use_id: 'toolu_next' })
  await w.clock.advance(100)
  expect(held.state.done).toBe(false)
  w.closePane(PAUSE_ID, { answer: 'continue' })
  await held.promise
})

test('Stop here denies the held tool with msg.stoppedHere and aborts the turn', async ($, on) => {
  const w = await paused($, on)
  const call = calling($, WRITE)
  await w.clock.advance(100)
  w.closePane(PAUSE_ID, { answer: 'stop' })
  expect(JSON.stringify(await call.promise)).toContain(STOPPED)
  await w.clock.advance(100)
  expect(reached(w, 'toolu_1')).toBe(false)
  expect(w.aborts).toEqual([{ turnId: 't1' }])
  expect(typeof w.controls.at(-1)?.stoppedAt).toBe('number')
})

test('Continue with a comment denies the held tool with msg.pausedComment', async ($, on) => {
  const w = await paused($, on)
  const call = calling($, WRITE)
  await w.clock.advance(100)
  w.closePane(PAUSE_ID, { answer: 'continue', comment: '  usa el azul  ' })
  expect(JSON.stringify(await call.promise)).toContain('[Live View Design] La persona te pausó antes de esta herramienta y comenta: «usa el azul». No se ejecutó: tenlo en cuenta y sigue.')
  expect(reached(w, 'toolu_1')).toBe(false)
  expect(w.aborts).toEqual([])
})

test('in a pause, the element goes with the comment', async ($, on) => {
  const w = await paused($, on)
  const call = calling($, WRITE)
  await w.clock.advance(100)
  const element = { url: 'http://127.0.0.1:47123/', viewport: 390, selector: '#pie', tag: 'footer', text: '', width: 390, height: 80, x: 0, y: 1200 }
  w.queueAction({ id: 'c1', kind: 'continue', text: 'más aire', element })
  await w.clock.advance(300)
  const { deny } = (await call.promise) as { deny: string }
  expect(deny).toBe(`[Live View Design] La persona te pausó antes de esta herramienta y comenta: «más aire». No se ejecutó: tenlo en cuenta y sigue.
[Live View Design] Comentario sobre un elemento de http://127.0.0.1:47123/ (vista de 390 px):
- Elemento: #pie (footer, 390 × 80 px, en x=0, y=1200)`)
  expect((w.controls.at(-1)?.comments as { on?: string }[]).at(-1)?.on).toBe('#pie')
  expect(w.submits).toEqual([])
})

test('Escape closes the dialog as Continue', async ($, on) => {
  const w = await paused($, on)
  const call = calling($, WRITE)
  await w.clock.advance(100)
  w.closePane(PAUSE_ID) // the person's close carries no value
  await call.promise
  expect(reached(w, 'toolu_1')).toBe(true)
})

test("the console's Continue closes the dialog from outside", async ($, on) => {
  const w = await paused($, on)
  const call = calling($, WRITE)
  await w.clock.advance(100)
  w.queueAction({ id: 'c1', kind: 'continue' })
  await w.clock.advance(300)
  await call.promise
  expect(reached(w, 'toolu_1')).toBe(true)
  expect(w.closes).toEqual([{ id: PAUSE_ID, origin: 'plugin', value: { answer: 'continue' } }])
})

test("the console's Stop during a pause stops there", async ($, on) => {
  const w = await paused($, on)
  const call = calling($, WRITE)
  await w.clock.advance(100)
  w.queueAction({ id: 's1', kind: 'stop' })
  await w.clock.advance(300)
  expect(JSON.stringify(await call.promise)).toContain(STOPPED)
  expect(w.aborts).toEqual([{ turnId: 't1' }])
})

test('typing in the chat during a pause lifts it', async ($, on) => {
  const w = await paused($, on)
  const call = calling($, WRITE)
  await w.clock.advance(100)
  w.queueAction({ id: 'c1', kind: 'comment', text: 'un comentario no la levanta' }) // the plugin's own prompt
  await w.clock.advance(300)
  expect(call.state.done).toBe(false)
  await $.prompt.submit({ text: 'mejor en rojo', origin: { kind: 'composer' }, wait: false } as never)
  await w.clock.advance(100)
  await call.promise
  expect(reached(w, 'toolu_1')).toBe(true)
  expect(w.submits.at(-1)?.text).toBe('mejor en rojo')
})

for (const kind of ['composer', 'bridge']) {
  test(`a message the person types lifts the pause wherever they type it: ${kind}`, async ($, on) => {
    const w = await paused($, on)
    const call = calling($, WRITE)
    await w.clock.advance(100)
    await $.prompt.submit({ text: 'sigue con las secciones', origin: { kind }, wait: false } as never)
    await w.clock.advance(100)
    expect(call.state.done).toBe(true)
    expect(reached(w, 'toolu_1')).toBe(true)
  })
}

// sdk is a message the desktop app sends by itself; what the person types there comes as composer (app test, 19/12).
for (const kind of ['sdk', 'task-notification', 'scheduled-trigger', 'peer', 'peer-send-message', 'unclassified']) {
  test(`a message nobody typed leaves the pause on: ${kind}`, async ($, on) => {
    const w = await paused($, on)
    const call = calling($, WRITE)
    await w.clock.advance(100)
    await $.prompt.submit({ text: 'un aviso', origin: { kind }, wait: false } as never)
    await w.clock.advance(300)
    expect(call.state.done).toBe(false)
    w.closePane(PAUSE_ID, { answer: 'continue' })
    await call.promise
  })
}

test('several tools held at once share one dialog and one answer', async ($, on) => {
  const w = await paused($, on)
  const main = calling($, WRITE)
  const sub = calling($, { tool: 'Bash', tool_use_id: 'toolu_b', command: 'ls', agentId: 'a1' })
  await w.clock.advance(100)
  expect(w.opens.filter(o => o.focus).every(o => o.id === PAUSE_ID)).toBe(true) // one dialog: every hold waits on the same pane
  w.closePane(PAUSE_ID, { answer: 'stop' })
  expect(JSON.stringify(await main.promise)).toContain(STOPPED)
  expect(JSON.stringify(await sub.promise)).toContain(STOPPED)
  expect(reached(w, 'toolu_1') || reached(w, 'toolu_b')).toBe(false)
})

test("the plugin's own tool calls and the fallback question are never held", async ($, on) => {
  const w = await paused($, on)
  const question = calling($, { tool: 'AskUserQuestion', tool_use_id: 'toolu_q', questions: [{ question: '¿Azul?', header: 'Color', options: [{ label: 'Sí' }, { label: 'No' }], multiSelect: false }] })
  await w.clock.advance(100)
  expect(reached(w, 'toolu_q')).toBe(true)
  w.answerAsk('Sí')
  await question.promise
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'open' }) // opens the view: the plugin's own browser call
  await w.clock.advance(100)
  expect(w.tools.some(t => t.tool === 'mcp__Claude_Browser__preview_start')).toBe(true)
  expect(w.opens.some(o => o.id === PAUSE_ID)).toBe(false)
  await ui.unmount()
})

test('with no surface to place the dialog, the pause asks with $.ui.ask', async ($, on) => {
  const w = await paused($, on, { panesPlaced: false })
  const call = calling($, WRITE)
  await w.clock.advance(100)
  expect(w.asks.length).toBe(1)
  expect(w.controls.at(-1)?.paused).toEqual({ at: expect.any(Number), action: 'Write · index.html', answerThere: true })
  w.queueAction({ id: 'c1', kind: 'continue' }) // only Claude Code's own question can answer it
  await w.clock.advance(300)
  expect(call.state.done).toBe(false)
  w.answerAsk('Continuar')
  await call.promise
  expect(reached(w, 'toolu_1')).toBe(true)
})

test('a pause is released from the panel with the server gone', async ($, on) => {
  const w = world(on, { files: LINKED, language: 'español' })
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'go', turnId: 't1' })
  w.net.down = true
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'pause' })
  const call = calling($, WRITE)
  await w.clock.advance(100)
  expect(call.state.done).toBe(false)
  await ui.press({ key: 'continue' })
  await call.promise
  expect(reached(w, 'toolu_1')).toBe(true)
  await ui.unmount()
})

test('a pause asked for and never reached ends with the turn', async ($, on) => {
  const w = await paused($, on)
  await $.turn.complete({ turnId: 't1', answer: '', durationMs: 1, isAborted: false, reason: 'answer' })
  await w.clock.advance(100)
  expect(w.controls.at(-1)?.pauseArmed).toBe(undefined)
  await $.turn.start({ text: 'next', turnId: 't2' })
  await $.tool.call(WRITE as never)
  expect(reached(w, 'toolu_1')).toBe(true)
})

test('Stop here with several tools held cuts the turn once', async ($, on) => {
  const w = await paused($, on)
  const main = calling($, WRITE)
  const sub = calling($, { tool: 'Bash', tool_use_id: 'toolu_b', command: 'ls', agentId: 'a1' })
  await w.clock.advance(100)
  w.closePane(PAUSE_ID, { answer: 'stop' })
  await main.promise
  await sub.promise
  await w.clock.advance(100)
  expect(w.aborts).toEqual([{ turnId: 't1' }])
})

test('a turn cut while a tool is held ends the pause, and the next turn is not held', async ($, on) => {
  const w = await paused($, on, { panesPlaced: false }) // Claude Code's question: nothing from outside answers it
  const call = calling($, WRITE)
  await w.clock.advance(100)
  await $.turn.complete({ turnId: 't1', answer: '', durationMs: 1, isAborted: true, reason: 'aborted' })
  await w.clock.advance(100)
  expect(JSON.stringify(await call.promise)).toContain('deny')
  expect(reached(w, 'toolu_1')).toBe(false)
  expect(w.controls.at(-1)?.paused).toBe(null)
  await $.turn.start({ text: 'next', turnId: 't2' })
  await $.tool.call({ ...WRITE, tool_use_id: 'toolu_2' } as never)
  expect(reached(w, 'toolu_2')).toBe(true)
})

const DIALOG = { ...PANE, requestId: PAUSE_ID, props: { ...PANE.props, title: 'En pausa', isFocused: true } } as const

test('Continue in the dialog carries what was typed in its field', async ($, on) => {
  const w = await paused($, on)
  const call = calling($, WRITE)
  await w.clock.advance(100)
  const ui = await $.ui.mount({ ...DIALOG, surface: 'desktop' })
  await ui.input({ key: 'pauseComment', text: 'usa el azul', kind: 'change' })
  await ui.press({ key: 'continue' })
  expect(JSON.stringify(await call.promise)).toContain('«usa el azul»')
  expect(reached(w, 'toolu_1')).toBe(false)
  await ui.unmount()
  // The next pause starts with an empty field.
  w.queueAction({ id: 'p2', kind: 'pause' })
  await w.clock.advance(300)
  const next = calling($, { ...WRITE, tool_use_id: 'toolu_2' })
  await w.clock.advance(100)
  const again = await $.ui.mount({ ...DIALOG, surface: 'desktop' })
  expect((await again.find({ type: 'Input' }))?.props.value).toBe('')
  await again.press({ key: 'continue' })
  await next.promise
  expect(reached(w, 'toolu_2')).toBe(true)
  await again.unmount()
})

// In the app a message waits in Claude Code's queue until the pause is over: nothing tells the mod before that (app test, 19/12).
const CHAT_HINT = 'Lo que escribas en el chat entrará cuando continúes'
for (const [surface, shown] of [['desktop', true], ['mobile', true], ['terminal', false]] as const) {
  test(`the dialog says when a chat message goes in, only where the pause keeps it waiting: ${surface}`, async ($, on) => {
    const w = await paused($, on)
    const call = calling($, WRITE)
    await w.clock.advance(100)
    const ui = await $.ui.mount({ ...DIALOG, surface })
    expect((await ui.find({ type: 'Text', text: CHAT_HINT })) !== undefined).toBe(shown)
    await ui.press({ key: 'continue' })
    await call.promise
    await ui.unmount()
  })
}

test('an MCP tool is named by its own name in what Claude was about to do', async ($, on) => {
  const w = await paused($, on)
  const call = calling($, { tool: 'mcp__ccd_turn__update_plan', tool_use_id: 'toolu_m', advance: true })
  await w.clock.advance(100)
  expect(w.controls.at(-1)?.paused).toEqual({ at: expect.any(Number), action: 'update_plan' })
  w.closePane(PAUSE_ID, { answer: 'continue' })
  await call.promise
})

const READ = { tool: 'Read', tool_use_id: 'toolu_r', file_path: '/p/a.css' } as const

// The engine lets a hook go after HookBudget.ms (10 s) of its own time, and a $.ui.open with wait or a $.ui.ask in flight
// stops that clock; a plain promise does not. The test kit does not hold a hook to it (a plain promise held 11 s was never
// let go), so these pin the mechanism instead: every held tool waits through a $ call of its own, made in its own hook.
test('every held tool waits on the one dialog through a call of its own', async ($, on) => {
  const w = await paused($, on)
  const main = calling($, WRITE)
  const other = calling($, READ)
  await w.clock.advance(100)
  expect(w.opens.filter(o => o.id === PAUSE_ID && o.wait && o.focus).length).toBe(2)
  w.closePane(PAUSE_ID, { answer: 'continue' })
  await Promise.all([main.promise, other.promise])
  expect(reached(w, 'toolu_1') && reached(w, 'toolu_r')).toBe(true)
})

test('the first held tool opens the dialog from its own hook, not from a timer', async ($, on) => {
  const w = await paused($, on)
  const call = calling($, WRITE)
  await new Promise(r => setTimeout(r, 50)) // the mocked clock does not move, so no timer fires
  expect(w.opens.filter(o => o.id === PAUSE_ID && o.wait).length).toBe(1)
  w.closePane(PAUSE_ID, { answer: 'continue' })
  await call.promise
})

test("with nothing to place the dialog, the first held tool asks Claude Code's question from its own hook", async ($, on) => {
  const w = await paused($, on, { panesPlaced: false })
  const call = calling($, WRITE)
  await new Promise(r => setTimeout(r, 50))
  expect(w.asks.length).toBe(1)
  w.answerAsk('Continuar')
  await call.promise
})

test('a held Write the pause denies ends its live overlay', async ($, on) => {
  const w = world(on, { files: LINKED, language: 'español' })
  streamFixture(on, w.clock, 'write-html', { path: '/p/index.html', id: 'toolu_w' })
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'go', turnId: 't1' })
  w.queueAction({ id: 'p1', kind: 'pause' })
  await w.clock.advance(300)
  await drain($.turn.step(STEP), w.clock)
  const call = calling($, { tool: 'Write', tool_use_id: 'toolu_w', file_path: '/p/index.html', content: '<h1>x</h1>' })
  await w.clock.advance(100)
  w.closePane(PAUSE_ID, { answer: 'continue', comment: 'azul' })
  expect(JSON.stringify(await call.promise)).toContain('deny')
  await $.turn.complete({ turnId: 't1', answer: '', durationMs: 1, isAborted: false, reason: 'answer' })
  await w.clock.advance(3000)
  const ends = w.posts.filter(p => p.path === '/__lvd/api/live').flatMap(p => (p.body as { ends?: unknown[] }).ends ?? [])
  expect(ends).toEqual([{ id: 'toolu_w', how: 'failed' }])
})

test('a dialog nothing placed is closed before Claude Code asks, so it never shows later', async ($, on) => {
  const w = await paused($, on, { panesPlaced: false })
  const call = calling($, WRITE)
  await w.clock.advance(100)
  expect(w.asks.length).toBe(1)
  expect(w.isOpen(PAUSE_ID)).toBe(false)
  w.answerAsk('Continuar')
  await call.promise
})

test("a dialog left undrawn on a narrow terminal turns into Claude Code's question", async ($, on) => {
  const w = await paused($, on, { panesUndrawn: true })
  const call = calling($, WRITE)
  await w.clock.advance(2000)
  expect(w.asks.length).toBe(1)
  expect(w.isOpen(PAUSE_ID)).toBe(false)
  expect(w.controls.at(-1)?.paused).toEqual({ at: expect.any(Number), action: 'Write · index.html', answerThere: true })
  w.answerAsk('Parar aquí')
  expect(JSON.stringify(await call.promise)).toContain(STOPPED)
})

test('a pause released before its dialog opens leaves no dialog behind', async ($, on) => {
  const w = world(on, { files: LINKED, language: 'español' })
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'go', turnId: 't1' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'pause' })
  const call = calling($, WRITE)
  await new Promise(r => setTimeout(r, 50)) // the hook reaches the pause without the mocked clock moving
  await ui.press({ key: 'stop' })
  expect(JSON.stringify(await call.promise)).toContain('deny')
  await w.clock.advance(100)
  expect(w.isOpen(PAUSE_ID)).toBe(false)
  await ui.unmount()
})

test("what the person writes under Other in Claude Code's question is their comment", async ($, on) => {
  const w = await paused($, on, { panesPlaced: false })
  const call = calling($, WRITE)
  await w.clock.advance(100)
  w.answerAsk('más aire arriba')
  expect(JSON.stringify(await call.promise)).toContain('«más aire arriba»')
  expect(reached(w, 'toolu_1')).toBe(false)
})

// In the app, Claude runs its subagents in the background: its own turn ends («launched, waiting») while they work on.
const ANSWERED = { turnId: 't1', answer: 'lanzados', durationMs: 1, isAborted: false, reason: 'answer' } as const
const SUB_WRITE = { tool: 'Write', tool_use_id: 'toolu_s', file_path: '/p/sub-a-2.html', content: '<h1>A2</h1>', agentId: 'a1' } as const

test("a subagent's held tool stays held when the main turn ends while it works on", async ($, on) => {
  const w = await paused($, on)
  await $.turn.start({ text: 'sub', turnId: 's1', agentId: 'a1' })
  const sub = calling($, SUB_WRITE)
  await w.clock.advance(100)
  await $.turn.complete(ANSWERED)
  await w.clock.advance(100)
  expect(sub.state.done).toBe(false)
  expect(w.controls.at(-1)?.paused).toEqual({ at: expect.any(Number), action: 'Write · sub-a-2.html' })
  w.closePane(PAUSE_ID, { answer: 'continue' })
  await sub.promise
  expect(reached(w, 'toolu_s')).toBe(true)
})

test('a pause asked for outlasts the main turn while a subagent works on, and holds its next tool', async ($, on) => {
  const w = await paused($, on)
  await $.turn.start({ text: 'sub', turnId: 's1', agentId: 'a1' })
  await $.turn.complete(ANSWERED)
  await w.clock.advance(100)
  expect(w.controls.at(-1)?.pauseArmed).toBe(true)
  const sub = calling($, SUB_WRITE)
  await w.clock.advance(100)
  expect(sub.state.done).toBe(false)
  w.closePane(PAUSE_ID, { answer: 'continue' })
  await sub.promise
  expect(reached(w, 'toolu_s')).toBe(true)
})

/** Claude's own turn ended while its subagent a1 works on in the background, as in the app. */
async function onlySubagents($: Engine, on: Parameters<typeof world>[0]) {
  const w = world(on, { files: LINKED, language: 'español' })
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.start({ text: 'sub', turnId: 's1', agentId: 'a1' })
  await $.turn.complete(ANSWERED)
  await w.clock.advance(100)
  return w
}

test('a pause asked for while only subagents work holds their next tool', async ($, on) => {
  const w = await onlySubagents($, on)
  w.queueAction({ id: 'p1', kind: 'pause' })
  await w.clock.advance(300)
  expect(w.toasts.filter(text => text.includes('no está trabajando'))).toEqual([]) // not refused as if Claude were idle
  expect(w.controls.at(-1)?.pauseArmed).toBe(true)
  const sub = calling($, SUB_WRITE)
  await w.clock.advance(100)
  expect(sub.state.done).toBe(false)
  expect(w.controls.at(-1)?.paused).toEqual({ at: expect.any(Number), action: 'Write · sub-a-2.html' })
  w.closePane(PAUSE_ID, { answer: 'continue' })
  await sub.promise
  expect(reached(w, 'toolu_s')).toBe(true)
})

test('a pause still asked for when the last subagent ends is called off', async ($, on) => {
  const w = await onlySubagents($, on)
  w.queueAction({ id: 'p1', kind: 'pause' })
  await w.clock.advance(300)
  expect(w.controls.at(-1)?.pauseArmed).toBe(true)
  await $.turn.complete({ ...ANSWERED, turnId: 's1', agentId: 'a1' })
  await w.clock.advance(100)
  expect(w.controls.at(-1)?.working).toBe(false)
  expect(w.controls.at(-1)?.pauseArmed).toBeUndefined()
})

// With nowhere to draw the dialog, only the first held tool waits in Claude Code's question. In the app the next one, on a
// plain promise, ran out of its hook's own time after 40 s and was denied: it waits in requests to the server instead.
const holds = (w: ReturnType<typeof world>) => w.posts.filter(p => p.path === '/__lvd/api/hold').length

test("while Claude Code's question waits, the other held tools wait in the server, request after request", async ($, on) => {
  const w = await paused($, on, { panesPlaced: false })
  const first = calling($, WRITE)
  const second = calling($, READ)
  await w.clock.advance(100)
  expect(w.asks.length).toBe(1) // one question, whatever is held
  expect(holds(w)).toBe(1)
  await w.clock.advance(60_000)
  expect(holds(w)).toBe(3)
  expect(second.state.done).toBe(false)
  w.answerAsk('Continuar')
  await Promise.all([first.promise, second.promise])
  expect(reached(w, 'toolu_1') && reached(w, 'toolu_r')).toBe(true)
  await w.clock.advance(60_000)
  expect(holds(w)).toBe(3) // the pause over, nobody asks again
})

test('a held tool goes on waiting through a server that fails for a moment', async ($, on) => {
  const w = await paused($, on, { panesPlaced: false })
  const first = calling($, WRITE)
  await w.clock.advance(100)
  w.net.down = true
  const second = calling($, READ)
  await w.clock.advance(2_500)
  expect(holds(w)).toBe(0)
  w.net.down = false
  await w.clock.advance(2_000)
  expect(holds(w)).toBe(1)
  expect(second.state.done).toBe(false)
  w.answerAsk('Parar aquí')
  await Promise.all([first.promise, second.promise])
  expect(reached(w, 'toolu_r')).toBe(false)
})
