import { expect, test } from 'claude-code/testing'

import { PROJECT_JSON, SERVER, SERVER_JSON, START, STEP, drain, streamFixture, world } from './test-world'

// A project already switched on: the session links to its server at start, and listens to the console's inbox.
const LINKED = { [SERVER_JSON]: SERVER, [PROJECT_JSON]: JSON.stringify({ root: '/p', enabled: true }) }
const RUN = (args: string) => ({ command: 'live', args, origin: { kind: 'composer' } as const, presentation: { isFullscreen: false, columns: 80 } })
const DONE = { turnId: 't1', answer: '', durationMs: 1, isAborted: false, reason: 'answer' as const }
const inbox = (w: ReturnType<typeof world>) => w.posts.filter(p => p.path === '/__lvd/api/inbox')

test("a main turn makes Claude working; its end makes Claude idle; a subagent's turn changes nothing", async ($, on) => {
  const w = world(on, { files: LINKED })
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'go', turnId: 't1' })
  await w.clock.settle()
  expect(w.controls.at(-1)?.working).toBe(true)
  await $.turn.start({ text: 'sub', turnId: 't2', agentId: 'a1' })
  await $.turn.complete({ ...DONE, turnId: 't2', agentId: 'a1' })
  await w.clock.settle()
  expect(w.controls.at(-1)?.working).toBe(true)
  await $.turn.complete(DONE)
  await w.clock.settle()
  expect(w.controls.at(-1)?.working).toBe(false)
})

test('all the mod tells the server says which session it is of', async ($, on) => {
  const w = world(on, { files: LINKED })
  on('session.end', () => ({ sessionId: 's1' }))
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'go', turnId: 't1' })
  await w.clock.settle()
  await $.session.end({ reason: 'other', sessionId: 's1', resume: { id: 's1' } })
  const told = w.posts.filter(p => ['control', 'inbox', 'session'].some(name => p.path === `/__lvd/api/${name}`)).map(p => (p.body as { sessionId?: string }).sessionId)
  expect(told.length >= 5).toBe(true)
  expect([...new Set(told)]).toEqual(['s1'])
})

test('the inbox is asked again after each answer and stops when the link goes', async ($, on) => {
  const w = world(on, { files: LINKED })
  await $.session.start(START)
  await w.clock.settle()
  expect(inbox(w).length).toBe(1)
  w.queueAction({ id: 'a1', kind: 'continue' })
  await w.clock.advance(300)
  expect(inbox(w).length).toBe(2)
  await w.clock.advance(25_000)
  expect(inbox(w).length).toBe(3)
  await $.command.run(RUN('stop'))
  await w.clock.advance(60_000)
  expect(inbox(w).length).toBe(3) // the request under way answers; no other follows
})

test('an inbox that fails is asked less and less often', async ($, on) => {
  const w = world(on, { files: LINKED, inboxStatus: 500 })
  await $.session.start(START)
  await w.clock.settle()
  await w.clock.advance(10_000)
  const asked = inbox(w).length
  expect(asked >= 4 && asked <= 6).toBe(true) // 0, 0.5, 1.5, 3.5 and 7.5 s
})

test('a server that took the place of ours is linked, and its inbox asked, with nobody writing', async ($, on) => {
  let isReplaced = false
  const w = world(on, { files: LINKED, inboxStatus: token => (isReplaced && token === 'k' ? 401 : 200) })
  await $.session.start(START)
  await w.clock.settle()
  expect(inbox(w).at(-1)?.token).toBe('k')
  isReplaced = true
  w.disk[SERVER_JSON] = JSON.stringify({ ...JSON.parse(SERVER), token: 'k2' })
  await w.clock.advance(30_000) // the request that ours was holding ends first
  expect(inbox(w).at(-1)?.token).toBe('k2')
  w.queueAction({ id: 'a1', kind: 'comment', text: 'bigger' })
  await w.clock.advance(1000)
  expect(w.submits.length).toBe(1)
})

// Comments: from the console's inbox here, from the pane in panel.test.tsx.
const ES = { files: LINKED, language: 'español' }
const lastComments = (w: ReturnType<typeof world>) => (w.controls.at(-1)?.comments ?? []) as { id: string; text: string; state: string }[]

test('a comment while Claude works enters the running turn', async ($, on) => {
  const w = world(on, ES)
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'go', turnId: 't1' })
  w.queueAction({ id: 'c1', kind: 'comment', text: 'más aire arriba' })
  await w.clock.advance(300)
  expect(w.submits).toEqual([{ text: '[Live View Design] Comentario: «más aire arriba»', wait: false, origin: expect.anything() }])
  expect(lastComments(w)).toEqual([{ id: 'c1', text: 'más aire arriba', at: expect.any(Number), state: 'inTurn' }])
})

test('a comment while Claude is idle starts a new turn', async ($, on) => {
  const w = world(on, ES)
  await $.session.start(START)
  await w.clock.settle()
  w.queueAction({ id: 'c1', kind: 'comment', text: 'más aire' })
  await w.clock.advance(300)
  expect(w.submits.length).toBe(1)
  expect(lastComments(w)[0]?.state).toBe('newTurn')
})

test('a comment the turn ended before is waiting for the next turn', async ($, on) => {
  const w = world(on, { ...ES, holdSubmits: true })
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'go', turnId: 't1' })
  w.queueAction({ id: 'c1', kind: 'comment', text: 'más aire' })
  await w.clock.advance(300)
  expect(lastComments(w)[0]?.state).toBe('sent')
  await $.turn.complete(DONE)
  await w.clock.settle()
  expect(lastComments(w)[0]?.state).toBe('waiting')
  w.releaseSubmits()
  await w.clock.advance(100)
  expect(lastComments(w)[0]?.state).toBe('newTurn')
})

test('a comment whose submit is refused is retried once when the turn ends, and says so', async ($, on) => {
  const w = world(on, { ...ES, refuseSubmits: 1 })
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'go', turnId: 't1' })
  w.queueAction({ id: 'c1', kind: 'comment', text: 'más aire' })
  await w.clock.advance(300)
  expect(lastComments(w)[0]?.state).toBe('retry')
  await $.turn.complete(DONE)
  await w.clock.advance(100)
  expect(w.submits.length).toBe(2)
  expect(lastComments(w)[0]?.state).toBe('newTurn')
})

test('an empty comment is ignored; a long one is cut to 4000 characters', async ($, on) => {
  const w = world(on, ES)
  await $.session.start(START)
  await w.clock.settle()
  w.queueAction({ id: 'c1', kind: 'comment', text: '   ' })
  await w.clock.advance(300)
  expect(w.submits).toEqual([])
  w.queueAction({ id: 'c2', kind: 'comment', text: 'x'.repeat(5000) })
  await w.clock.advance(300)
  expect(w.submits[0]?.text).toBe(`[Live View Design] Comentario: «${'x'.repeat(4000)}»`)
})

test('a comment from the console keeps its id, so the console finds its own', async ($, on) => {
  const w = world(on, ES)
  await $.session.start(START)
  await w.clock.settle()
  w.queueAction({ id: 'from-console', kind: 'comment', text: 'hola' })
  await w.clock.advance(300)
  expect(lastComments(w).map(c => c.id)).toEqual(['from-console'])
})

// Stop and Continue: from the console here, from the pane in panel.test.tsx.
const CUT = { turnId: 't1', answer: '', durationMs: 1, isAborted: true, reason: 'aborted' as const }

test('Stop aborts the main turn at once', async ($, on) => {
  const w = world(on, ES)
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.start({ text: 'sub', turnId: 't2', agentId: 'a1' })
  w.queueAction({ id: 's1', kind: 'stop' })
  await w.clock.advance(300)
  expect(w.aborts).toEqual([{ turnId: 't1' }])
  expect(typeof w.controls.at(-1)?.stoppedAt).toBe('number')
})

test('Stop with Claude idle aborts nothing and says so', async ($, on) => {
  const w = world(on, ES)
  await $.session.start(START)
  await w.clock.settle()
  w.queueAction({ id: 's1', kind: 'stop' })
  await w.clock.advance(300)
  expect(w.aborts).toEqual([])
  expect(w.toasts.includes('Claude no está trabajando ahora.')).toBe(true)
})

test('a stopped turn keeps its half-written files', async ($, on) => {
  const w = world(on, ES)
  streamFixture(on, w.clock, 'write-html', { path: '/p/index.html', id: 'toolu_w' })
  await $.session.start(START)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await drain($.turn.step(STEP), w.clock)
  w.queueAction({ id: 's1', kind: 'stop' })
  await w.clock.advance(300)
  expect(w.aborts).toEqual([{ turnId: 't1' }])
  await $.turn.complete(CUT) // what the engine does once the turn is aborted
  await w.clock.advance(200)
  const ends = w.posts.filter(p => p.path === '/__lvd/api/live').flatMap(p => (p.body as { ends: unknown[] }).ends)
  expect(ends).toEqual([{ id: 'toolu_w', how: 'cut' }])
  expect(w.controls.at(-1)?.working).toBe(false)
  expect(typeof w.controls.at(-1)?.stoppedAt).toBe('number')
})

test('Continue after Stop asks Claude to go on, with the comment first when there is one', async ($, on) => {
  const w = world(on, ES)
  await $.session.start(START)
  await w.clock.settle()
  for (const [i, text] of [undefined, 'el titular más corto'].entries()) {
    await $.turn.start({ text: 'go', turnId: `t${i}` })
    w.queueAction({ id: `s${i}`, kind: 'stop' })
    await w.clock.advance(300)
    await $.turn.complete({ ...CUT, turnId: `t${i}` })
    w.queueAction({ id: `c${i}`, kind: 'continue', ...(text ? { text } : {}) })
    await w.clock.advance(300)
    expect(w.controls.at(-1)?.stoppedAt).toBe(undefined)
  }
  expect(w.submits.map(s => [s.text, s.wait])).toEqual([
    ['[Live View Design] Continúa donde lo dejaste.', false],
    ['[Live View Design] Comentario: «el titular más corto». Después, continúa donde lo dejaste.', false],
  ])
  expect(lastComments(w).map(c => [c.id, c.text])).toEqual([['c1', 'el titular más corto']])
})

const ELEMENT = { url: 'http://127.0.0.1:47123/', viewport: 1440, selector: 'header > nav.menu', tag: 'nav', text: 'Inicio · Servicios', width: 1180, height: 64, x: 130, y: 0, file: 'src/Header.tsx' }
const HEAD = `[Live View Design] Comentario sobre un elemento de http://127.0.0.1:47123/ (vista de 1440 px):
- Elemento: header > nav.menu (nav, 1180 × 64 px, en x=130, y=0)
- Texto visible: «Inicio · Servicios»
- Archivo probable: src/Header.tsx`

test('a comment on an element goes out as in 8.6', async ($, on) => {
  const w = world(on, ES)
  await $.session.start(START)
  await w.clock.settle()
  w.queueAction({ id: 'c1', kind: 'comment', text: 'más discreto', element: ELEMENT })
  await w.clock.advance(300)
  expect(w.submits.map(s => s.text)).toEqual([`${HEAD}\nComentario: «más discreto»`])
  expect(lastComments(w).map(c => [c.id, c.text, (c as { on?: string }).on])).toEqual([['c1', 'más discreto', 'header > nav.menu']])
})

test('refused at first, a comment on an element keeps it for the next try', async ($, on) => {
  const w = world(on, { ...ES, refuseSubmits: 1 })
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'go', turnId: 't1' })
  w.queueAction({ id: 'c1', kind: 'comment', text: 'más discreto', element: ELEMENT })
  await w.clock.advance(300)
  await $.turn.complete(DONE)
  await w.clock.settle()
  expect(w.submits.map(s => s.text)).toEqual(Array(2).fill(`${HEAD}\nComentario: «más discreto»`))
})

test('after a Stop, Continue with a comment on an element asks to go on as well', async ($, on) => {
  const w = world(on, ES)
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'go', turnId: 't1' })
  w.queueAction({ id: 's1', kind: 'stop' })
  await w.clock.advance(300)
  await $.turn.complete({ ...DONE, isAborted: true, reason: 'aborted' })
  w.queueAction({ id: 'c1', kind: 'continue', text: 'más discreto', element: ELEMENT })
  await w.clock.advance(300)
  expect(w.submits.map(s => s.text)).toEqual([`${HEAD}\nComentario: «más discreto». Después, continúa donde lo dejaste.`])
})

test('Continue with nothing stopped or paused does nothing', async ($, on) => {
  const w = world(on, ES)
  await $.session.start(START)
  await w.clock.settle()
  w.queueAction({ id: 'c1', kind: 'continue' })
  await w.clock.advance(300)
  expect(w.submits).toEqual([])
})

test('while only subagents work Claude is still working, by subagents only; the last one ending makes Claude idle', async ($, on) => {
  const w = world(on, { files: LINKED })
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.start({ text: 'sub', turnId: 's1', agentId: 'a1' })
  await $.turn.start({ text: 'sub', turnId: 's2', agentId: 'a2' })
  await w.clock.settle()
  expect(w.controls.at(-1)?.onlySubagents).toBeUndefined()
  await $.turn.complete(DONE) // in the app Claude's own turn ends while its subagents work in the background
  await w.clock.settle()
  expect(w.controls.at(-1)?.working).toBe(true)
  expect(w.controls.at(-1)?.onlySubagents).toBe(true)
  await $.turn.start({ text: 'again', turnId: 't2' })
  await w.clock.settle()
  expect(w.controls.at(-1)?.onlySubagents).toBeUndefined()
  await $.turn.complete({ ...DONE, turnId: 't2' })
  await $.turn.complete({ ...DONE, turnId: 's1', agentId: 'a1' })
  await w.clock.settle()
  expect(w.controls.at(-1)?.working).toBe(true)
  expect(w.controls.at(-1)?.onlySubagents).toBe(true)
  await $.turn.complete({ ...DONE, turnId: 's2', agentId: 'a2' })
  await w.clock.settle()
  expect(w.controls.at(-1)?.working).toBe(false)
  expect(w.controls.at(-1)?.onlySubagents).toBeUndefined()
})
