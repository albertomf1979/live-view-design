import { expect, mock, test } from 'claude-code/testing'

import { formatClock } from '../shared/strings.mjs'
import { turnSummary } from './checkpoints'
import { PROJECT_JSON, SERVER, SERVER_JSON, START, world } from './test-world'

const LINKED = { [SERVER_JSON]: SERVER, [PROJECT_JSON]: JSON.stringify({ root: '/p', enabled: true }) }
const ES = { files: LINKED, language: 'español' }
const DONE = { turnId: 't1', answer: '', durationMs: 1, isAborted: false, reason: 'answer' as const }
const asked = (w: ReturnType<typeof world>) => w.posts.filter(p => p.path === '/__lvd/api/checkpoint').map(p => p.body)
const rows = (session: { appended: () => readonly { message: unknown }[] }) => session.appended().map(r => r.message as { type: string; content: { text: string }[] })

test("a turn's end asks for a checkpoint with the first line of the request", async ($, on) => {
  const w = world(on, ES)
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: `  ${'Haz la portada más alta. '.repeat(10)}\nY el pie más bajo.`, turnId: 't1' })
  await $.turn.complete(DONE)
  await w.clock.settle()
  expect(asked(w)).toEqual([{ reason: 'turn', summary: `${'Haz la portada más alta. '.repeat(4)}Haz la portada más…` }]) // cut between words
  // Cut by the person or by an error, it may have changed files as well.
  await $.turn.start({ text: 'otra', turnId: 't2' })
  await $.turn.complete({ ...DONE, turnId: 't2', isAborted: true, reason: 'aborted' })
  await w.clock.settle()
  expect(asked(w).at(-1)).toEqual({ reason: 'turn', summary: 'otra' })
})

test('with a subagent still at work, the last end asks for it', async ($, on) => {
  const w = world(on, ES)
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'dos páginas', turnId: 't1' })
  await $.turn.start({ text: 'haz la página de contacto', turnId: 't2', agentId: 'a1' })
  await $.turn.complete(DONE)
  await w.clock.settle()
  expect(asked(w)).toEqual([])
  await $.turn.complete({ ...DONE, turnId: 't2', agentId: 'a1' })
  await w.clock.settle()
  expect(asked(w)).toEqual([{ reason: 'turn', summary: 'dos páginas' }])
})

test('turn.complete never waits for the server', async ($, on) => {
  const w = world(on, ES)
  await $.session.start(START)
  await w.clock.settle()
  w.net.down = true
  await $.turn.start({ text: 'x', turnId: 't1' })
  expect(await $.turn.complete({ ...DONE, answer: 'hecho' })).toEqual({ text: 'hecho' }) // the mocked clock has not moved
  await w.clock.settle()
})

test('without a server there is nothing to ask', async ($, on) => {
  const w = world(on, {})
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'x', turnId: 't1' })
  await $.turn.complete(DONE)
  await w.clock.settle()
  expect(w.posts).toEqual([])
})

test("the summary says the person's words, not the plugin's", () => {
  expect(turnSummary('[Live View Design] Comentario: «Más aire»')).toBe('Más aire')
  expect(turnSummary('[Live View Design] Comment: "More "air" here"')).toBe('More "air" here')
  expect(turnSummary('[Live View Design] Comentario: «Más aire». Después, continúa donde lo dejaste.')).toBe('Más aire')
  expect(turnSummary('[Live View Design] Comentario: «Más aire\ny menos texto»')).toBe('Más aire')
  expect(turnSummary('[Live View Design] Comentario sobre un elemento de http://127.0.0.1:47123/ (vista de 1440 px):\n- Elemento: h1 (h1, 10 × 10 px, en x=0, y=0)\n- Texto visible: «Hola»\nComentario: «Más grande»')).toBe('Más grande')
  expect(turnSummary('[Live View Design] Continúa donde lo dejaste.')).toBe('Continúa donde lo dejaste.')
  // A comment that begins a turn: Claude Code puts words of its own around it.
  const between = (text: string) => `The live-view-design plugin sent a message:\n${text}\n\nThis is how Claude Code surfaces a prompt a plugin submits between turns — it starts this turn in the user's place. Address the message above.`
  expect(turnSummary(between('[Live View Design] Comentario: «Más aire»'))).toBe('Más aire')
  expect(turnSummary(between('[Live View Design] Comentario sobre un elemento de http://127.0.0.1:47189/ (vista de 1024 px):\n- Elemento: main > a.boton (a, 111 × 22 px, en x=184, y=271)\n- Texto visible: «Ver proyectos»\nComentario: «Dale aire por dentro»'))).toBe('Dale aire por dentro')
  expect(turnSummary('una-palabra-sin-espacios'.repeat(10))).toBe(`${'una-palabra-sin-espacios'.repeat(10).slice(0, 119)}…`)
  expect(turnSummary('\n\n  Una web  de cerámica \n')).toBe('Una web de cerámica')
  expect(turnSummary('')).toBe(null)
  // What Claude Code writes by itself names nothing of the person's.
  expect(turnSummary('<task-notification>\n<task-id>x</task-id>')).toBe(null)
  expect(turnSummary('<h1> es muy grande')).toBe('<h1> es muy grande')
})

test('a restore reaches Claude as a note and starts no turn', async ($, on) => {
  const w = world(on, ES)
  const session = mock.session(on)
  await $.session.start(START)
  await w.clock.settle()
  const at = Date.UTC(2026, 11, 19, 14, 32)
  w.queueAction({ id: 'r1', kind: 'restored', restored: { at, files: ['index.html', 'css/estilos.css'] } })
  await w.clock.advance(300)
  expect(rows(session).map(r => [r.type, r.content])).toEqual([['user', [{ type: 'text', text: `[Live View Design] Restaurado el checkpoint de las ${formatClock(at)}; estos archivos han vuelto a como estaban entonces: index.html, css/estilos.css. Vuelve a leerlos antes de editarlos.` }]]])
  expect(w.submits).toEqual([])
})

test('with more than 20 files, the note names 20 and counts the rest', async ($, on) => {
  const w = world(on, { files: LINKED })
  const session = mock.session(on)
  await $.session.start(START)
  await w.clock.settle()
  const files = Array.from({ length: 23 }, (_, i) => `p${i}.html`)
  w.queueAction({ id: 'r1', kind: 'restored', restored: { at: 0, files } })
  await w.clock.advance(300)
  const text = rows(session)[0]!.content[0]!.text
  expect(text.includes('p19.html and 3 more.')).toBe(true)
  expect(text.includes('p20.html')).toBe(false)
})

test('the last checkpoints are asked for with the link, after a turn, and when the server says there are others', async ($, on) => {
  const w = world(on, ES)
  await $.session.start(START)
  await w.clock.settle()
  expect(w.gets.length).toBe(1)
  w.queueAction({ id: 'k1', kind: 'checkpoints' })
  await w.clock.advance(300)
  expect(w.gets.length).toBe(2)
  await $.turn.start({ text: 'x', turnId: 't1' })
  await $.turn.complete(DONE)
  await w.clock.settle()
  expect(w.gets.length).toBe(3)
})

test('a turn that changed nothing asks for nothing else', async ($, on) => {
  const w = world(on, { ...ES, checkpointMade: { id: 'c1', at: 1, created: false } })
  await $.session.start(START)
  await w.clock.settle()
  await $.turn.start({ text: 'x', turnId: 't1' })
  await $.turn.complete(DONE)
  await w.clock.settle()
  expect([asked(w).length, w.gets.length]).toEqual([1, 1])
})
