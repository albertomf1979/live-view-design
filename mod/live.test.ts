import { expect, test } from 'claude-code/testing'

import { PROJECT_JSON, SERVER, SERVER_JSON, START, STEP, drain, fixture, streamFixture, streamSteps, world } from './test-world'

// A project already switched on: the session links to its server at start.
const LINKED = { [SERVER_JSON]: SERVER, [PROJECT_JSON]: JSON.stringify({ root: '/p', enabled: true }) }

type Body = { deltas: { id: string; path: string; kind: string; from: number; append: string; old?: string }[]; ends: { id: string; how: string }[] }
const live = (w: ReturnType<typeof world>) => w.posts.filter(p => p.path === '/__lvd/api/live').map(p => p.body as Body)
const ends = (w: ReturnType<typeof world>) => live(w).flatMap(b => b.ends)
const TURN_CUT = { turnId: 't1', answer: '', durationMs: 1, isAborted: true, reason: 'aborted' as const }

test('chunks pass through unchanged and in order while a Write streams', async ($, on) => {
  const w = world(on, { files: LINKED })
  const sent = streamFixture(on, w.clock, 'write-html', { path: '/p/index.html' })
  await $.session.start(START)
  const seen = await drain($.turn.step(STEP), w.clock)
  expect(seen).toEqual(sent)
})

test('a streamed Write reaches the server in batches and the text adds up', async ($, on) => {
  const w = world(on, { files: LINKED })
  streamFixture(on, w.clock, 'write-html', { path: '/p/index.html' })
  await $.session.start(START)
  await drain($.turn.step(STEP), w.clock)
  await w.clock.advance(200)
  const deltas = live(w).flatMap(b => b.deltas)
  expect(deltas.length > 10).toBe(true)
  expect(deltas.map(d => d.append).join('')).toBe(fixture('write-html').input.content)
  expect([...new Set(deltas.map(d => d.path))]).toEqual(['index.html'])
  expect(deltas[0]?.from).toBe(0)
})

test('a streamed Edit sends its old text with the new one', async ($, on) => {
  const w = world(on, { files: LINKED })
  streamFixture(on, w.clock, 'edit-html', { path: '/p/index.html' })
  await $.session.start(START)
  await drain($.turn.step(STEP), w.clock)
  await w.clock.advance(200)
  const deltas = live(w).flatMap(b => b.deltas)
  expect(deltas.map(d => d.append).join('')).toBe(fixture('edit-html').input.new_string)
  expect(deltas.every(d => d.kind === 'edit' && d.old === fixture('edit-html').input.old_string)).toBe(true)
})

test('a stuck server never delays chunks; the next batch resends the whole text', async ($, on) => {
  const w = world(on, { files: LINKED, liveHang: true })
  const sent = streamFixture(on, w.clock, 'write-html', { path: '/p/index.html' })
  await $.session.start(START)
  expect(await drain($.turn.step(STEP), w.clock)).toEqual(sent)
  await w.clock.advance(1500)
  const later = live(w).at(-1)!.deltas[0]!
  expect([later.from, later.append.length]).toEqual([0, fixture('write-html').input.content?.length])
})

test('a saved write ends its call as ok', async ($, on) => {
  const w = world(on, { files: LINKED })
  streamFixture(on, w.clock, 'write-html', { path: '/p/index.html', id: 'toolu_w' })
  await $.session.start(START)
  await drain($.turn.step(STEP), w.clock)
  await $.tool.call({ tool: 'Write', tool_use_id: 'toolu_w', file_path: '/p/index.html', content: 'x' })
  await w.clock.advance(200)
  expect(ends(w)).toEqual([{ id: 'toolu_w', how: 'ok' }])
})

test('a denied write ends its call as failed', async ($, on) => {
  const w = world(on, { files: LINKED, denyWrites: true })
  streamFixture(on, w.clock, 'write-html', { path: '/p/index.html', id: 'toolu_w' })
  await $.session.start(START)
  await drain($.turn.step(STEP), w.clock)
  await $.tool.call({ tool: 'Write', tool_use_id: 'toolu_w', file_path: '/p/index.html', content: 'x' })
  await w.clock.advance(200)
  expect(ends(w)).toEqual([{ id: 'toolu_w', how: 'failed' }])
})

test('a write that errors ends its call as failed', async ($, on) => {
  const w = world(on, { files: LINKED, writeError: true })
  streamFixture(on, w.clock, 'edit-html', { path: '/p/index.html', id: 'toolu_e' })
  await $.session.start(START)
  await drain($.turn.step(STEP), w.clock)
  await $.tool.call({ tool: 'Edit', tool_use_id: 'toolu_e', file_path: '/p/index.html', old_string: 'a', new_string: 'b' })
  await w.clock.advance(200)
  expect(ends(w)).toEqual([{ id: 'toolu_e', how: 'failed' }])
})

test('a cut turn ends open calls as cut', async ($, on) => {
  const w = world(on, { files: LINKED })
  streamFixture(on, w.clock, 'write-html', { path: '/p/index.html', id: 'toolu_w' })
  await $.session.start(START)
  await drain($.turn.step(STEP), w.clock)
  await $.turn.complete(TURN_CUT)
  await w.clock.advance(200)
  expect(ends(w)).toEqual([{ id: 'toolu_w', how: 'cut' }])
})

test('non-visual files, files outside the project and other tools send nothing', async ($, on) => {
  const w = world(on, { files: LINKED })
  streamSteps(on, w.clock, [
    { name: 'subagent-write', path: '/p/notes.txt' },
    { name: 'subagent-write', path: '/otro/x.html' },
    { name: 'subagent-write', path: '/p/index.html', tool: 'Bash' },
  ])
  await $.session.start(START)
  for (const index of [0, 1, 2]) await drain($.turn.step({ ...STEP, index }), w.clock)
  await w.clock.advance(200)
  expect(live(w)).toEqual([])
})

test("a subagent's write is read like the main one's", async ($, on) => {
  const w = world(on, { files: LINKED })
  streamFixture(on, w.clock, 'subagent-write', { path: '/p/about.html' })
  await $.session.start(START)
  await drain($.turn.step({ ...STEP, agentId: 'a1' }), w.clock)
  await w.clock.advance(200)
  const deltas = live(w).flatMap(b => b.deltas)
  expect([...new Set(deltas.map(d => d.path))]).toEqual(['about.html'])
  expect(deltas.map(d => d.append).join('')).toBe(fixture('subagent-write').input.content)
})

test('the first visual Write starts the server while it streams, once', async ($, on) => {
  const w = world(on, { onRun: (argv, disk) => { if (argv.includes('--write')) disk[SERVER_JSON] = SERVER } })
  streamSteps(on, w.clock, [{ name: 'subagent-write', path: '/p/index.html' }, { name: 'subagent-write', path: '/p/about.html' }])
  await $.session.start(START)
  await drain($.turn.step(STEP), w.clock)
  await w.clock.advance(500)
  const launches = () => w.runs.filter(r => r.includes('--write'))
  expect(launches().length).toBe(1)
  expect(launches()[0]?.slice(2)).toEqual(['--write', '/p/index.html', '--root', '/p', '--session', 's1'])
  const deltas = live(w).flatMap(b => b.deltas).filter(d => d.path === 'index.html')
  expect(deltas[0]?.from).toBe(0)
  expect(deltas.map(d => d.append).join('')).toBe(fixture('subagent-write').input.content)
  await drain($.turn.step({ ...STEP, index: 1 }), w.clock)
  await w.clock.advance(500)
  expect(launches().length).toBe(1)
  expect(live(w).flatMap(b => b.deltas).some(d => d.path === 'about.html')).toBe(true)
})

test('no server is started for a project switched off or paused in this session', async ($, on) => {
  const w = world(on, { files: { [PROJECT_JSON]: JSON.stringify({ root: '/p', enabled: true, pausedSession: 's1' }) } })
  streamFixture(on, w.clock, 'subagent-write', { path: '/p/index.html' })
  await $.session.start(START)
  await drain($.turn.step(STEP), w.clock)
  await w.clock.advance(500)
  expect(w.runs.filter(r => r.includes('--write'))).toEqual([])
})

test("a subagent's cut turn ends only that subagent's writes", async ($, on) => {
  const w = world(on, { files: LINKED })
  streamSteps(on, w.clock, [
    { name: 'subagent-write', path: '/p/index.html', id: 'toolu_main' }, // the short recording: two whole ones get near the kit's 5 s
    { name: 'subagent-write', path: '/p/about.html', id: 'toolu_sub' },
  ])
  await $.session.start(START)
  await drain($.turn.step({ ...STEP, index: 0 }), w.clock)
  await drain($.turn.step({ ...STEP, index: 1, agentId: 'a1' }), w.clock)
  await $.turn.complete({ ...TURN_CUT, agentId: 'a1' })
  await w.clock.advance(200)
  expect(ends(w)).toEqual([{ id: 'toolu_sub', how: 'cut' }])
})

test('the end of a session waits for a send in flight, so the server hears of the cut', async ($, on) => {
  const w = world(on, { files: LINKED, liveDelayMs: 300 })
  on('session.end', () => ({ sessionId: 's1' }))
  streamSteps(on, w.clock, [
    { name: 'write-html', path: '/p/index.html', id: 'toolu_a' },
    { name: 'subagent-write', path: '/p/about.html', id: 'toolu_b' },
  ])
  await $.session.start(START)
  await drain($.turn.step({ ...STEP, index: 0 }), w.clock)
  await drain($.turn.step({ ...STEP, index: 1 }), w.clock)
  await w.clock.advance(2000)
  await $.tool.call({ tool: 'Write', tool_use_id: 'toolu_a', file_path: '/p/index.html', content: 'x' })
  await w.clock.advance(60) // the send with toolu_a's end is in flight
  const ending = $.session.end({ reason: 'prompt_input_exit', sessionId: 's1', resume: { id: 's1' } })
  await w.clock.advance(1000)
  await ending
  const cutAt = w.posts.findIndex(p => p.path === '/__lvd/api/live' && (p.body as Body).ends.some(e => e.id === 'toolu_b' && e.how === 'cut'))
  const endAt = w.posts.findIndex(p => p.path === '/__lvd/api/session' && (p.body as { event?: string }).event === 'end')
  expect(cutAt >= 0 && endAt >= 0 && cutAt < endAt).toBe(true)
})

test('a server that keeps failing is retried less and less often, not hammered', async ($, on) => {
  const w = world(on, { files: LINKED, liveStatus: 500 })
  streamFixture(on, w.clock, 'write-html', { path: '/p/index.html' })
  await $.session.start(START)
  await drain($.turn.step(STEP), w.clock)
  const before = live(w).length
  await w.clock.advance(10_000)
  expect(live(w).length - before <= 8).toBe(true)
})

test('a server that no longer knows the token (restarted) is linked again, and the text is sent whole', async ($, on) => {
  const w = world(on, { files: LINKED, liveStatus: token => (token === 'k' ? 401 : 200) })
  streamFixture(on, w.clock, 'write-html', { path: '/p/index.html' })
  await $.session.start(START)
  await w.clock.advance(100) // linked to the first server, token k
  w.disk[SERVER_JSON] = JSON.stringify({ pid: 2, port: 47123, token: 'k2', root: '/p' }) // it restarted: a new token
  await drain($.turn.step(STEP), w.clock)
  await w.clock.advance(2000)
  expect(w.posts.some(p => p.path === '/__lvd/api/live' && p.token === 'k')).toBe(true)
  const relinked = w.posts.filter(p => p.path === '/__lvd/api/live' && p.token === 'k2').map(p => p.body as Body)
  expect(relinked.length > 0).toBe(true)
  expect(relinked[0]!.deltas[0]?.from).toBe(0)
  expect(relinked.flatMap(b => b.deltas).map(d => d.append).join('').startsWith(relinked[0]!.deltas[0]!.append)).toBe(true)
  const total = relinked.flatMap(b => b.deltas)
  expect(total.at(-1)!.from + total.at(-1)!.append.length).toBe(fixture('write-html').input.content?.length)
})
