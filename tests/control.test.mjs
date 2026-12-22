import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { ControlBox } from '../server/control.mjs'

// Its waits do not keep a process running, and Node 20's runner does not either.
const alive = setInterval(() => {}, 1000)
after(() => clearInterval(alive))

test('take waits for an action and resolves it', async () => {
  const box = new ControlBox({ waitMs: 5000 })
  const taking = box.take()
  const queued = box.queue({ kind: 'comment', text: 'más aire' })
  assert.match(queued.id, /^[0-9a-f-]{36}$/)
  assert.deepEqual(await taking, [{ id: queued.id, kind: 'comment', text: 'más aire' }])
})

test('take resolves empty after waitMs', async () => {
  const box = new ControlBox({ waitMs: 30 })
  const started = Date.now()
  assert.deepEqual(await box.take(), [])
  assert.ok(Date.now() - started >= 25)
})

test('queue with no taker is refused', () => {
  let t = 0
  const box = new ControlBox({ now: () => t, waitMs: 10 })
  assert.equal(box.listening, false)
  assert.equal(box.queue({ kind: 'pause' }), null)
})

test('actions queued between takes are all delivered once, in order', async () => {
  let t = 0
  const box = new ControlBox({ now: () => t, waitMs: 10 })
  await box.take() // the mod was answered a moment ago and asks again at once: it is listening
  t = 7_000
  assert.equal(box.listening, true)
  const a = box.queue({ kind: 'comment', text: 'uno' })
  const b = box.queue({ kind: 'stop' })
  assert.deepEqual(await box.take(), [{ id: a.id, kind: 'comment', text: 'uno' }, { id: b.id, kind: 'stop' }])
  assert.deepEqual(await box.take(), [])
  t = 7_000 + 8_001 // no request for 8 s after an answer: nobody listens (its backoff is 5 s at most)
  assert.equal(box.listening, false)
})

test('a take that is given up leaves its actions for the next one', async () => {
  const box = new ControlBox({ waitMs: 5000 })
  const gone = new AbortController()
  const taking = box.take(gone.signal)
  gone.abort()
  assert.deepEqual(await taking, [])
  const next = box.take() // the mod asks again
  const a = box.queue({ kind: 'continue' })
  assert.deepEqual(await next, [{ id: a.id, kind: 'continue' }])
})

test('report keeps only the known shape of the control state', () => {
  const box = new ControlBox()
  assert.deepEqual(box.snapshot(), { working: false, paused: null, comments: [] })
  box.report({
    working: 1,
    paused: { at: 5, action: 'Write · index.html', answerThere: true, extra: 'x' },
    stoppedAt: 'no',
    pauseArmed: true,
    onlySubagents: true,
    comments: [{ id: 'c1', text: 'hola', at: 3, state: 'inTurn' }, { id: 'c2', text: 'x', at: 4, state: 'bogus' }],
    secret: 'k',
  })
  assert.deepEqual(box.snapshot(), {
    working: true,
    paused: { at: 5, action: 'Write · index.html', answerThere: true },
    pauseArmed: true,
    onlySubagents: true,
    comments: [{ id: 'c1', text: 'hola', at: 3, state: 'inTurn' }],
  })
})

test('a taker that goes away stops listening at once', async () => {
  let t = 0
  const box = new ControlBox({ now: () => t, waitMs: 25_000 })
  const gone = new AbortController()
  const taking = box.take(gone.signal)
  assert.equal(box.listening, true)
  gone.abort()
  assert.deepEqual(await taking, [])
  assert.equal(box.listening, false)
  assert.equal(box.queue({ kind: 'comment', text: 'tarde' }), null)
})

test('a session end drops what was queued and stops listening', async () => {
  let t = 0
  const box = new ControlBox({ now: () => t, waitMs: 10 })
  await box.take()
  assert.ok(box.queue({ kind: 'stop' }))
  box.end()
  assert.equal(box.listening, false)
  t = 1
  const taking = box.take() // the next session in the project
  assert.deepEqual(await taking, [])
})

test('queued actions expire before the next session could get them', async () => {
  let t = 0
  const box = new ControlBox({ now: () => t, waitMs: 10 })
  await box.take()
  t = 1_000
  assert.ok(box.queue({ kind: 'comment', text: 'viejo' }))
  t = 1_000 + 15_001
  assert.deepEqual(await box.take(), [])
})

test('two takers wait side by side: an action goes to the newest, and neither is answered early', async () => {
  const box = new ControlBox({ waitMs: 60 })
  const answered = []
  const first = box.take().then(a => (answered.push('first'), a))
  const second = box.take().then(a => (answered.push('second'), a))
  await new Promise(r => setTimeout(r, 10))
  assert.deepEqual(answered, []) // the second request did not evict the first (no busy loop between two sessions)
  const queued = box.queue({ kind: 'pause' })
  assert.deepEqual(await second, [{ id: queued.id, kind: 'pause' }])
  assert.deepEqual(await first, []) // the first, at its own time
  assert.deepEqual(answered, ['second', 'first'])
})

// Two sessions on one folder: each says how it is, and the end of one is not the other's.
const SAYS = (id, working) => ({ working, comments: [{ id, text: id, at: 1, state: 'inTurn' }] })

test('with two sessions, Claude works while either does, and the console shows that one', () => {
  const box = new ControlBox({ waitMs: 60_000 })
  void box.take(undefined, 'A')
  void box.take(undefined, 'B')
  box.report(SAYS('de-a', true), 'A')
  box.report(SAYS('de-b', false), 'B')
  assert.deepEqual([box.snapshot().working, box.snapshot().comments[0].id, box.working], [true, 'de-a', ['A']])
  box.end('B')
  assert.deepEqual([box.snapshot().working, box.listening, box.working], [true, true, ['A']])
  box.end('A')
  assert.deepEqual([box.snapshot().working, box.listening, box.working], [false, false, []])
  assert.equal(box.snapshot().comments[0].id, 'de-b') // the last to leave first: what was said stays in sight
})

test('a session that went away without a word is not the one shown', () => {
  const box = new ControlBox({ waitMs: 60_000 })
  const gone = new AbortController()
  void box.take(gone.signal, 'A')
  void box.take(undefined, 'B')
  box.report(SAYS('de-a', true), 'A')
  box.report(SAYS('de-b', false), 'B')
  gone.abort()
  assert.deepEqual([box.snapshot().working, box.snapshot().comments[0].id], [false, 'de-b'])
})

test('what the person asks for goes to the session shown; a restore, to every one that listens', async () => {
  const box = new ControlBox({ waitMs: 60_000 })
  const kinds = async taking => (await taking).map(a => a.kind)
  let a = box.take(undefined, 'A')
  const b = box.take(undefined, 'B')
  box.report({ working: true }, 'A')
  box.report({ working: false }, 'B')
  box.queue({ kind: 'stop' })
  assert.deepEqual(await kinds(a), ['stop'])
  a = box.take(undefined, 'A')
  box.queue({ kind: 'restored', restored: { at: 1, files: ['a.css'] } })
  assert.deepEqual([await kinds(a), await kinds(b)], [['restored'], ['restored']])
  box.queue({ kind: 'checkpoints' }) // both were answered a moment ago and ask again at once
  box.queue({ kind: 'checkpoints' })
  box.end('B')
  assert.deepEqual(await kinds(box.take(undefined, 'A')), ['checkpoints'])
})

test("a held tool's request is answered after waitMs, takes no action and is nobody listening", async () => {
  const box = new ControlBox({ waitMs: 30 })
  const started = Date.now()
  const holding = box.hold()
  assert.equal(box.listening, false)
  assert.equal(box.queue({ kind: 'pause' }), null)
  await holding
  assert.ok(Date.now() - started >= 25)
})

test("a held tool's request ends at once when its client goes or the server closes", async () => {
  const box = new ControlBox({ waitMs: 60_000 })
  const gone = new AbortController()
  const first = box.hold(gone.signal)
  gone.abort()
  await first
  await box.hold(gone.signal)
  const second = box.hold()
  box.close()
  await second
})
