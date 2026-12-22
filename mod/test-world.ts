// The world beneath the mod in its tests: session, files, the local server's API, tools, processes and toasts.
import { mock, type MockClock } from 'claude-code/testing'
import type { On, TurnStepChunk, TurnStepInput } from 'claude-code'

import writeHtml from '../tests/fixtures/stream/write-html.mjs'
import editHtml from '../tests/fixtures/stream/edit-html.mjs'
import subagentWrite from '../tests/fixtures/stream/subagent-write.mjs'

import { TOKEN_HEADER, projectId } from '../shared/rules.mjs'

export const DIR = `/h/.live-view-design/projects/${projectId('/p')}`
export const SERVER_JSON = `${DIR}/server.json`
export const PROJECT_JSON = `${DIR}/project.json`
export const SERVER = JSON.stringify({ pid: 1, port: 47123, token: 'k', root: '/p' })
export const START = { cwd: '/p', surface: 'desktop', isInteractive: true } as const
export const STATUS = {
  project: { root: '/p', id: 'p', kind: 'vite', verified: true },
  view: { url: 'http://127.0.0.1:47123/', consoleUrl: 'http://127.0.0.1:47923/__lvd/' },
  dev: { state: 'ready', url: 'http://127.0.0.1:5173', owned: true },
  warnings: [] as { code: string; detail?: string }[],
  session: { state: 'active' },
  views: 0,
  lang: 'en',
  version: 'test',
}

export type WorldOptions = {
  surface?: 'desktop' | 'terminal' | 'mobile' | 'vscode'
  /** The clients attached at the start, in order (default: [surface]); `$.session.attach` adds one later. */
  surfaces?: ('desktop' | 'terminal' | 'mobile' | 'vscode')[]
  runtimes?: string[]
  files?: Record<string, string>
  denyWrites?: boolean
  language?: string
  onRun?: (argv: readonly string[], disk: Record<string, string>) => void
  status?: Partial<typeof STATUS>
  /** What GET /__lvd/api/checkpoints answers, and what POST /__lvd/api/checkpoint does. */
  checkpoints?: unknown
  checkpointMade?: unknown
  env?: Record<string, string>
  appleLocale?: string
  /** POST /__lvd/api/live answers only after the clock moved past the mod's stuck limit. */
  liveHang?: boolean
  /** false: ui.open answers at once that the pane is open but undrawn (nothing places panes, none attached). */
  panesPlaced?: boolean
  /** true: a pane opened from a hook waits undrawn, its wait unanswered (a terminal under 144 columns). */
  panesUndrawn?: boolean
  /** A Write or Edit that runs but errors (`isError`), as a failed save does. */
  writeError?: boolean
  /** POST /__lvd/api/live answers with this status (200 by default), or with what it returns for the request's token. */
  liveStatus?: number | ((token: string | undefined) => number)
  /** POST /__lvd/api/live answers after this many ms of the mocked clock (below the stuck limit: slow, not stuck). */
  liveDelayMs?: number
  /** POST /__lvd/api/inbox answers with this status, or with what it returns for the token (200 by default: it holds up to 25 s for an action, as the server does). */
  inboxStatus?: number | ((token: string | undefined) => number)
  /** The first this many $.prompt.submit calls are refused (`{ drop }`), as a busy engine may. */
  refuseSubmits?: number
  /** $.prompt.submit enters only when the test calls releaseSubmits(): a prompt waiting for its turn. */
  holdSubmits?: boolean
}

export type { Action } from './control'
import type { Action } from './control'

export const NO_CHECKPOINTS = { items: [], thumb: null, tooBig: false, shots: true }

/** The phone's door as the server answers it, open and with nobody in yet. */
export const PHONE_LINK = 'http://192.168.1.33:48703/m/Zk3vQ0aT8mYxR2bNwL5c1g'
export const OPEN_DOOR = { open: true, phones: 0, link: PHONE_LINK, svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 41 41"/>', text: ['█▀▀ ▄', '▀ ▄█ '] }

export function world(on: On, { surface = 'desktop', surfaces, runtimes = ['node'], files = {}, denyWrites = false, language, onRun, status: overrides, env = { LANG: 'en_US.UTF-8' }, appleLocale, liveHang = false, writeError = false, panesPlaced = true, panesUndrawn = false, liveStatus = 200, liveDelayMs = 0, inboxStatus = 200, refuseSubmits = 0, holdSubmits = false, checkpoints = NO_CHECKPOINTS, checkpointMade = { id: 'c1', at: 0, created: true } }: WorldOptions = {}) {
  const status = { ...STATUS, ...overrides }
  const clock = mock.clock(on)
  mock.env(on, { HOME: '/h', ...env })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/p' }))
  on('session.id', () => ({ value: 's1' }))
  const attached = [...(surfaces ?? [surface])]
  on('session.surface', () => ({ value: attached[0] ?? null }))
  on('session.surfaces', () => ({ value: [...attached] }))
  on('session.attach', (_, e) => {
    if (!attached.includes(e.surface as (typeof attached)[number])) attached.push(e.surface as (typeof attached)[number])
    return { clientId: e.clientId }
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('session.machine', () => ({ value: { sysname: 'Darwin', release: '24', machine: 'arm64', packageManagers: [], runtimes } }))
  on('settings.read', () => ({ value: language ? { language } : {} }))
  const commands: { name: string; argumentHint?: string }[] = []
  on('command.register', (_, e) => {
    commands.push(e)
    return { value: { command: e.name } }
  })
  const disk: Record<string, string> = { ...files }
  const reads: string[] = []
  on('fs.read', (_, e) => {
    reads.push(e.path)
    return e.path in disk ? { value: disk[e.path] } : { deny: 'ENOENT' }
  })
  on('fs.write', (_, e) => {
    disk[e.path] = e.text
    return { value: undefined }
  })
  on('fs.rename', (_, e) => {
    disk[e.to] = disk[e.from]
    delete disk[e.from]
    return { value: undefined }
  })
  const posts: { path: string; body: unknown; token?: string }[] = []
  const inbox: Action[] = []
  const controls: Record<string, unknown>[] = []
  const queueAction = (action: Action) => void inbox.push(action)
  // The engine's side of $.prompt.submit and $.turn.abort: what the mod sent Claude, and which turns it cut.
  const submits: { text: string; wait: boolean; origin?: unknown }[] = []
  let refusals = refuseSubmits
  let held: (() => void)[] = []
  const releaseSubmits = () => {
    for (const enter of held.splice(0)) enter()
  }
  on('prompt.submit', async (_, e) => {
    submits.push({ text: e.text, wait: e.wait, origin: e.origin })
    if (refusals > 0) {
      refusals--
      return { drop: 'busy' }
    }
    if (holdSubmits) await new Promise<void>(resolve => held.push(resolve))
    return { text: e.text }
  })
  const aborts: { turnId: string }[] = []
  on('turn.abort', (_, e) => {
    aborts.push({ turnId: e.turnId })
    return { value: undefined }
  })
  /** Set `net.down` to make every request to the server fail, as when it is gone. */
  const net = { down: false }
  const gets: string[] = []
  const answers = { checkpoints }
  /** The phone's door: what the server says of it now, and why it would not open (`refuses`). */
  const door = { now: { open: false, closed: null } as Record<string, unknown>, refuses: undefined as string | undefined }
  on('http.fetch', async (_, e) => {
    if (net.down) return { deny: 'ECONNREFUSED' }
    const path = new URL(e.url).pathname
    const answer = (body: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } })
    if (path === '/__lvd/api/health') return answer({ ok: true, root: '/p' })
    if (path === '/__lvd/api/status') return answer(status)
    if (path === '/__lvd/api/checkpoints') {
      gets.push(path)
      return answer(answers.checkpoints)
    }
    if (path === '/__lvd/api/mobile' && e.init?.method !== 'POST') return answer(door.now)
    const token = (e.init?.headers as Record<string, string> | undefined)?.[TOKEN_HEADER]
    posts.push({ path, body: typeof e.init?.body === 'string' ? JSON.parse(e.init.body) : null, token })
    if (path === '/__lvd/api/live') {
      if (liveHang) await clock.sleep(5_000)
      if (liveDelayMs) await clock.sleep(liveDelayMs)
      const code = typeof liveStatus === 'function' ? liveStatus(token) : liveStatus
      if (code !== 200) return { value: { status: code, ok: false, headers: {}, text: '' } }
      return answer({ resync: [] })
    }
    if (path === '/__lvd/api/inbox') {
      const code = typeof inboxStatus === 'function' ? inboxStatus(token) : inboxStatus
      if (code !== 200) return { value: { status: code, ok: false, headers: {}, text: '' } }
      for (let waited = 0; !inbox.length && waited < 25_000; waited += 250) await clock.sleep(250)
      return answer({ actions: inbox.splice(0) })
    }
    if (path === '/__lvd/api/checkpoint') return answer(checkpointMade)
    if (path === '/__lvd/api/mobile') {
      const { on } = posts.at(-1)!.body as { on: boolean }
      if (on && door.refuses) return answer({ ...door.now, reason: door.refuses })
      door.now = on ? (door.now.open ? door.now : OPEN_DOOR) : { open: false, closed: 'person' }
      return answer(door.now)
    }
    if (path === '/__lvd/api/hold') await clock.sleep(25_000) // the server answers a held tool's request after a while
    if (path === '/__lvd/api/control') controls.push(posts.at(-1)!.body as Record<string, unknown>)
    return answer({ ok: true })
  })
  const tools: Record<string, unknown>[] = []
  // $.ui.ask is a call of AskUserQuestion: it waits for answerAsk(label), as the person answering it.
  const asks: string[] = []
  let answer: ((label: string) => void) | null = null
  const answerAsk = (label: string) => answer?.(label)
  on('tool.call', async (_, e) => {
    tools.push(e as Record<string, unknown>)
    if (e.tool === 'AskUserQuestion') {
      const question = (e as unknown as { questions: { question: string }[] }).questions[0]?.question ?? ''
      asks.push(question)
      const label = await new Promise<string>(resolve => (answer = resolve))
      return { result: { questions: (e as unknown as { questions: unknown[] }).questions, answers: { [question]: label } } } as never
    }
    if (denyWrites && e.tool === 'Write') return { deny: 'no' }
    return writeError && (e.tool === 'Write' || e.tool === 'Edit') ? { result: {}, isError: true } : { result: {} }
  })
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  const opens: { id: string; title?: string; focus?: boolean; wait?: boolean }[] = []
  type Closed = { isPlaced: true; origin: { kind: 'plugin' | 'person' | 'unload' }; value?: unknown }
  // Every wait on an id ends with that pane's close (an open of an open id retitles it and waits for the same close).
  const waits = new Map<string, ((closed: Closed) => void)[]>()
  const open = new Set<string>()
  const isOpen = (id: string) => open.has(id)
  on('ui.open', async (_, e) => {
    opens.push({ id: e.id, title: e.title, ...(e.focus ? { focus: true } : {}), ...(e.wait ? { wait: true } : {}) })
    open.add(e.id) // open, drawn or not (UiOpenResult: `isPlaced: false` is a pane open but undrawn)
    if (!panesPlaced) return { value: { isPlaced: false, reason: 'no surface places panes' } }
    if (!e.wait) return { value: panesUndrawn ? { isPlaced: false, reason: 'narrow' } : { isPlaced: true } }
    const closed = await new Promise<Closed>(resolve => waits.set(e.id, [...(waits.get(e.id) ?? []), resolve]))
    return { value: closed } as never
  })
  on('ui.panes', () => ({ value: [...open].map(id => ({ id, title: id, isShown: !panesUndrawn && panesPlaced, isFocused: false, isPlaced: !panesUndrawn && panesPlaced })) }) as never)
  // A pane closed: by the plugin ($.ui.close) or, with closePane, by the person (Escape, its close button).
  const closes: { id: string; origin: string; value?: unknown }[] = []
  const closePane = (id: string, value?: unknown, kind: 'plugin' | 'person' | 'unload' = 'person') => {
    closes.push({ id, origin: kind, value })
    open.delete(id)
    const done = waits.get(id) ?? []
    waits.delete(id)
    for (const resolve of done) resolve({ isPlaced: true, origin: { kind }, ...(value === undefined ? {} : { value }) })
  }
  on('ui.close', (_, e) => {
    closePane(e.id, e.value, e.origin.kind)
    return { value: undefined }
  })
  const runs: (readonly string[])[] = []
  on('process.hookEnv', () => ({ value: { CLAUDE_PROJECT_DIR: '/p', PATH: '/usr/bin' } }))
  on('process.run', (_, e) => {
    runs.push(e.argv)
    if (e.argv[0] === 'defaults') {
      const stdout = appleLocale ? `${appleLocale}\n` : ''
      return { value: { exitCode: appleLocale ? 0 : 1, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    onRun?.(e.argv, disk)
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return { clock, disk, reads, posts, tools, toasts, runs, commands, status, opens, isOpen, controls, queueAction, submits, aborts, releaseSubmits, closes, closePane, asks, answerAsk, net, gets, answers, door }
}

// Streamed tool calls: the S4 recordings (tests/fixtures/stream), replayed as the engine streams a model's step.
const FIXTURES = { 'write-html': writeHtml, 'edit-html': editHtml, 'subagent-write': subagentWrite }
export type FixtureName = keyof typeof FIXTURES
export const fixture = (name: FixtureName) => FIXTURES[name]

/**
 * The recorded pieces, the long recording's three by three: the same text over the same time in a third of the steps. A
 * whole one took over 4 s, and on a busy computer went past the test kit's limit of 5.
 */
function pieces(chunks: readonly (readonly [number, string])[]): [number, string][] {
  const size = chunks.length > 200 ? 3 : 1
  const joined: [number, string][] = []
  for (let i = 0; i < chunks.length; i += size) {
    const some = chunks.slice(i, i + size)
    joined.push([some.at(-1)![0], some.map(c => c[1]).join('')])
  }
  return joined
}

/** A step's input as a test raises it. */
export const STEP: TurnStepInput = { turnId: 't1', index: 0, model: 'haiku', messageCount: 1 }

export type StreamSpec = { name: FixtureName; path?: string; tool?: string; id?: string }

/**
 * The engine beneath the mod: step `i` streams `specs[i]`, a recorded tool call (its `tool` chunk, then its `input`
 * chunks at their recorded times on the world's mocked clock). `path` replaces the recorded file_path, `tool` the
 * tool's name, `id` the tool_use_id. Returns the chunks each step sends. One per test: `turn.step` is hooked once.
 */
export function streamSteps(on: On, clock: MockClock, specs: StreamSpec[]): TurnStepChunk[][] {
  const steps = specs.map(({ name, path, tool, id = `toolu_${name}` }) => {
    const f = FIXTURES[name]
    const chunks = pieces(f.chunks as unknown as [number, string][])
    const recorded = chunks.map(c => c[1]).join('')
    const text = path ? recorded.replace('"file_path": "index.html"', `"file_path": ${JSON.stringify(path)}`) : recorded
    let at = 0
    const inputs: TurnStepChunk[] = chunks.map(([, json], i) => {
      const from = at
      at += json.length
      return { kind: 'input', index: 0, json: i === chunks.length - 1 ? text.slice(from) : text.slice(from, at) }
    })
    const name_ = tool ?? f.tool
    return { chunks, id, name: name_, text, sent: [{ kind: 'tool', index: 0, id, name: name_ } as TurnStepChunk, ...inputs] }
  })
  on('turn.step', async function* (_$, e, next) {
    const s = steps[e.index]
    if (!s) return yield* next(e)
    let last = 0
    for (let i = 0; i < s.sent.length; i++) {
      const ms = i === 0 ? 0 : s.chunks[i - 1]![0]
      if (ms > last) await clock.sleep(ms - last)
      last = Math.max(last, ms)
      yield s.sent[i]!
    }
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [{ id: s.id, name: s.name, input: JSON.parse(s.text) }], stopReason: 'tool_use', usage: null }
  })
  return steps.map(s => s.sent)
}

/** One streamed step (step 0): see streamSteps. */
export const streamFixture = (on: On, clock: MockClock, name: FixtureName, opts: Omit<StreamSpec, 'name'> = {}) => streamSteps(on, clock, [{ name, ...opts }])[0]

/**
 * Reads a step's stream to its end while moving the mocked clock a second at a time; the chunks it saw. The reading
 * runs on its own, asking for each chunk as soon as the last arrived, so one advance resolves every wait due within it
 * in time order (the stream's and the mod's alike).
 */
export async function drain(stream: AsyncGenerator<TurnStepChunk, unknown>, clock: MockClock): Promise<TurnStepChunk[]> {
  const seen: TurnStepChunk[] = []
  let finished = false
  let failure: unknown = null
  const reading = (async () => {
    try { for await (const chunk of stream) seen.push(chunk) } catch (err) { failure = err } finally { finished = true }
  })()
  await clock.settle()
  while (!finished) await clock.advance(1000)
  await reading
  if (failure) throw failure
  return seen
}
