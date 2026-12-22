// Pause: Claude finishes the step under way and its next tool waits in a dialog of the plugin's
// own, a focused pane of Claude Code's elements, until Continue or Stop here. The dialog is the plugin's, not
// $.ui.ask's, so Continue in the panel or the console can close it from outside; where nothing places
// panes, Claude Code's own question asks instead, which only Claude Code can answer.
import type { Caught, EngineInterface, RenderInput, ToolCallInput, ToolCallResult, UiOpenResult } from 'claude-code'
import { atom, read, update } from 'claude-code'

import { elementLines } from '../shared/element.mjs'
import type { PickedElement } from '../shared/element.mjs'
import { API_PREFIX } from '../shared/rules.mjs'
import { t } from '../shared/strings.mjs'
import { IDLE, INBOX_TIMEOUT_MS, MAX_COMMENT, beingWritten, isOwnCall, noteCalled, setControl } from './control'
import { locate, postRaw } from './link'
import type { ControlState, Link } from '../types'

type Engine = EngineInterface
type Lang = 'es' | 'en'

export const PAUSE_ID = 'live-view-design-pause'

/** How the pause ended: Continue (with a comment or not) or Stop here. No value (Escape, an unload) is Continue. */
export type PauseAnswer = { answer: 'continue' | 'stop'; comment?: string; element?: PickedElement }

const langState = atom({ plugin: 'live-view-design', key: 'lang' } as const, 'en' as Lang)
const controlState = atom({ plugin: 'live-view-design', key: 'control' } as const, IDLE as ControlState)
const linkState = atom({ plugin: 'live-view-design', key: 'link' } as const, null as Link | null)
const turnIdState = atom({ plugin: 'live-view-design', key: 'turnId' } as const, null as string | null)
/** What the person is typing in the dialog's field: Continue, from the field or its button, takes it along. */
const pauseDraftState = atom({ plugin: 'live-view-design', key: 'pauseDraft' } as const, '')

/** Never held: Claude Code's own question is how the fallback asks (a pause would wait for itself). */
const NEVER_HELD = new Set(['AskUserQuestion'])

type Held = { promise: Promise<PauseAnswer>; resolve: (answer: PauseAnswer) => void; mode: 'dialog' | 'ask' }

// Every held tool waits through a $ call of its own, made in its own hook: the engine lets a hook go after 10 s of its own
// time (HookBudget), and a $.ui.open with wait or a $.ui.ask in flight stops that clock where a plain promise does not.
/** How long a dialog may wait undrawn (a terminal under 144 columns) before Claude Code's question asks instead. */
const PLACE_CHECK_MS = 1_500
/** Between two requests of a held tool to a server that did not answer. */
const HOLD_RETRY_MS = 1_000
/** The value of the close that turns a dialog nothing draws into Claude Code's question. */
const UNDRAWN = 'live-view-design:undrawn'

// Module state: one pause at a time, whatever the loop (main or subagent) that reaches it.
let held: Held | null = null
/** The tools being written when Pause was pressed: they run (a long Write finishes first). */
let exempt = new Set<string>()

export function resetPause() {
  held?.resolve({ answer: 'continue' })
  held = null
  exempt = new Set()
}

function toAnswer(value: unknown): PauseAnswer {
  const v = (typeof value === 'object' && value !== null ? value : {}) as { answer?: unknown; comment?: unknown; element?: PickedElement }
  if (v.answer === 'stop') return { answer: 'stop' }
  const comment = typeof v.comment === 'string' ? v.comment.trim().slice(0, MAX_COMMENT) : ''
  return comment ? { answer: 'continue', comment, ...(v.element ? { element: v.element } : {}) } : { answer: 'continue' }
}

/** Pause: the next tool Claude starts will wait. Only while Claude works. */
export async function requestPause($: Engine): Promise<'armed' | 'not-working'> {
  if (!(await read($, controlState)).working) {
    $.ui.toast(t(await read($, langState), 'toast.notWorking'))
    return 'not-working'
  }
  exempt = beingWritten()
  await setControl($, was => ({ ...was, pauseArmed: true }))
  return 'armed'
}

/**
 * Ends the pause from outside the dialog: the panel, the console, the person typing in the chat or Stop. Says
 * whether a held tool was answered. A pause only asked for is called off by Continue; Stop then goes on to cut the turn.
 * Claude Code's own question (the fallback) can only be answered there.
 */
export async function releasePause($: Engine, answer: PauseAnswer): Promise<boolean> {
  const current = held
  if (!current) {
    if (!(await read($, controlState)).pauseArmed) return false
    exempt = new Set()
    await setControl($, was => ({ ...was, pauseArmed: undefined }))
    return answer.answer === 'continue'
  }
  if (current.mode === 'ask') return false
  await finish($, current, answer)
  await $.ui.close({ id: PAUSE_ID, value: answer }).catch(() => {})
  return true
}

async function finish($: Engine, which: Held, answer: PauseAnswer) {
  if (held !== which) return
  held = null
  exempt = new Set()
  which.resolve(answer)
  await update($, pauseDraftState, () => '')
  if (answer.answer === 'stop') {
    // Stop here ends the turn too, once, however many tools were held.
    const turnId = await read($, turnIdState)
    if (turnId) $.clock.after(0, () => void $.turn.abort({ turnId }).catch(() => {}))
  }
  await setControl($, was => ({
    ...was,
    paused: null,
    pauseArmed: undefined,
    ...(answer.answer === 'stop' ? { stoppedAt: Date.now() } : {}),
    ...(answer.comment ? { comments: [...was.comments, { id: `p-${Date.now().toString(36)}`, text: answer.comment, at: Date.now(), state: 'inTurn' as const, ...(answer.element ? { on: answer.element.selector } : {}) }].slice(-10) } : {}),
  }))
}

/** What Claude was about to do, for the panel, the band and the console: `{tool} · {target}`. */
async function describe($: Engine, e: ToolCallInput): Promise<string> {
  const lang = await read($, langState)
  const args = e as unknown as { file_path?: unknown; command?: unknown }
  // An MCP tool by its own name (mcp__ccd_turn__update_plan → update_plan): the server's name says nothing to the person.
  const tool = e.tool.startsWith('mcp__') ? e.tool.split('__').slice(2).join('__') || e.tool : e.tool
  let target = ''
  if ((e.tool === 'Write' || e.tool === 'Edit') && typeof args.file_path === 'string') {
    const { root } = await locate($)
    target = args.file_path.startsWith(`${root}/`) ? args.file_path.slice(root.length + 1) : args.file_path
  } else if (e.tool === 'Bash' && typeof args.command === 'string') {
    target = args.command.replace(/\s+/g, ' ').trim().slice(0, 60)
  }
  return target ? t(lang, 'action.tool', { tool, target }) : tool
}

/** The first tool to reach the pause opens the dialog and waits in it; every other one waits for the same answer. */
async function hold($: Engine, e: ToolCallInput): Promise<PauseAnswer> {
  const current = held
  if (current) return join($, current)
  let resolve!: (answer: PauseAnswer) => void
  const promise = new Promise<PauseAnswer>(r => (resolve = r))
  const which: Held = { promise, resolve, mode: 'dialog' }
  held = which
  const action = await describe($, e).catch(() => e.tool)
  await setControl($, was => (held === which ? { ...was, pauseArmed: undefined, paused: { at: Date.now(), action } } : was))
  // Its own $ call in flight, until the pause is answered from wherever (the panel, the console, a cut turn).
  await Promise.race([ask($, which, action).catch(() => finish($, which, { answer: 'continue' })), promise])
  return promise
}

const dialog = (lang: Lang) => ({ id: PAUSE_ID, title: t(lang, 'pause.title'), focus: true, closeOnEscape: true, wait: true }) as const

/** A close of the dialog answers the pause for every tool held, whichever hook's wait it ends. */
function closedWith($: Engine, which: Held, closed: UiOpenResult): Promise<void> | void {
  const value = (closed as { value?: unknown }).value
  if (closed.isPlaced && value !== UNDRAWN) return finish($, which, toAnswer(value))
}

/** In the first held tool's own hook: the dialog, or where nothing draws it Claude Code's own question. */
async function ask($: Engine, which: Held, action: string) {
  const lang = await read($, langState)
  if (held !== which) return // answered already (Stop in the panel, the chat): no dialog for a pause that is over
  let closed: UiOpenResult | null = null
  try {
    $.clock.after(PLACE_CHECK_MS, () => void checkPlaced($, which).catch(() => {}))
    closed = await $.ui.open(dialog(lang))
  } catch {}
  if (closed?.isPlaced && (closed as { value?: unknown }).value !== UNDRAWN) return closedWith($, which, closed)
  if (held !== which) return
  // Nothing draws the dialog. Open but undrawn, it would show later with no pause behind it: closed first.
  which.mode = 'ask'
  await $.ui.close({ id: PAUSE_ID }).catch(() => {})
  if (held !== which) return
  await setControl($, was => (held === which && was.paused ? { ...was, paused: { ...was.paused, answerThere: true } } : was))
  const go = t(lang, 'pause.continue')
  const stop = t(lang, 'pause.stop')
  let label = ''
  try {
    label = await $.ui.ask(`${t(lang, 'pause.title')} · ${t(lang, 'panel.next', { action })}`, [go, stop])
  } catch {}
  await finish($, which, fromLabel(label, go, stop))
}

/** What the person answered in Claude Code's question; what they wrote under Other is their comment. */
function fromLabel(label: string, go: string, stop: string): PauseAnswer {
  if (label === stop) return { answer: 'stop' }
  if (label === go) return { answer: 'continue' }
  return toAnswer({ answer: 'continue', comment: label })
}

/** A dialog opened from a hook waits undrawn on a terminal under 144 columns, its wait with it: the question asks instead. */
async function checkPlaced($: Engine, which: Held) {
  if (held !== which || which.mode !== 'dialog') return
  const pane = (await $.ui.panes()).find(p => p.id === PAUSE_ID)
  if (held === which && which.mode === 'dialog' && pane && !pane.isPlaced) await $.ui.close({ id: PAUSE_ID, value: UNDRAWN })
}

/** Another tool reaching the pause (a subagent's, a call in parallel) waits on the same dialog, through a wait of its own. */
async function join($: Engine, which: Held): Promise<PauseAnswer> {
  const lang = await read($, langState)
  if (held === which && which.mode === 'dialog') {
    // The same id: one dialog, retitled in place; its close ends every wait on it.
    const waiting = $.ui.open(dialog(lang)).then(closed => closedWith($, which, closed), () => {})
    await Promise.race([waiting, which.promise])
  }
  // Claude Code's question is one, and the first tool's hook waits in it. This one waits in requests to the server, one
  // after another: on a plain promise it ran out of its own time (10 s, or 40) and was denied in the app. That gives it
  // the 20 minutes a hook's $ calls have; past them holdFailed denies it. With no server, a wait on the clock spends
  // the hook's own time, as little as it is.
  while (held === which) {
    const link = await read($, linkState)
    const waited = link ? postRaw($, link, `${API_PREFIX}/api/hold`, {}, { timeoutMs: INBOX_TIMEOUT_MS }) : Promise.resolve(null)
    const res = await Promise.race([waited, which.promise.then(() => null)])
    if (!res?.ok && held === which) await Promise.race([$.clock.sleep(HOLD_RETRY_MS), which.promise])
  }
  return which.promise
}

/**
 * The main turn ended with a tool still held (cut by the person in Claude Code, or by Stop while Claude Code's own
 * question asked): the held tools do not run, and the pause is over, so the next turn is not held.
 */
export async function endPause($: Engine) {
  const which = held
  if (!which) return
  held = null
  exempt = new Set()
  which.resolve({ answer: 'stop' })
  await setControl($, was => ({ ...was, paused: null, pauseArmed: undefined }))
  await $.ui.close({ id: PAUSE_ID }).catch(() => {}) // an id that is not open is left alone
}

/** The tool.call hook over every tool: passes it on, or holds it while a pause is asked for or under way. */
export async function holdIfPaused($: Engine, e: ToolCallInput, next: (e: ToolCallInput) => Promise<ToolCallResult>): Promise<ToolCallResult> {
  if (e.tool_use_id) noteCalled(e.tool_use_id)
  if (!held && !(await read($, controlState)).pauseArmed) return next(e)
  if (NEVER_HELD.has(e.tool) || isOwnCall(e.tool) || (e.tool_use_id && exempt.has(e.tool_use_id))) return next(e)
  const answer = await hold($, e)
  const lang = await read($, langState)
  if (answer.answer === 'stop') return { deny: t(lang, 'msg.stoppedHere') } as ToolCallResult
  if (answer.comment) {
    const about = answer.element ? `\n${elementLines(lang, answer.element)}` : ''
    return { deny: t(lang, 'msg.pausedComment', { text: answer.comment }) + about } as ToolCallResult
  }
  return next(e)
}

/**
 * The .catch of holdIfPaused: the hook failed or ran out of time. A tool it had let go replays; one it held does not run
 * on its own while the pause lasts, and Claude is told to call it again (the guard pattern of the mod reference).
 */
export async function holdFailed($: Engine, e: ToolCallInput, next: ((e: ToolCallInput) => Promise<ToolCallResult>) & Caught): Promise<ToolCallResult> {
  if (next.called || !held) return next(e)
  return { deny: t(await read($, langState), 'msg.pausedAgain') } as ToolCallResult
}

/** The dialog's drawing, for ui.render { component: 'Pane', requestId: PAUSE_ID }: Continue, Stop here, a comment. */
export async function renderPause($: Engine, e: RenderInput<'Pane'>) {
  const { Box, Text, Button, Input } = $.ui.resolve(e)
  const lang = await read($, langState)
  const control = await read($, controlState)
  const draft = await read($, pauseDraftState)
  return (
    <Box flexDirection="column">
      <Text>{t(lang, 'panel.next', { action: control.paused?.action ?? '' })}</Text>
      <Input
        key="pauseComment"
        placeholder={t(lang, 'pause.comment')}
        submitLabel={t(lang, 'pause.continue')}
        value={draft}
        onInput={async value => {
          await update($, pauseDraftState, () => value)
        }}
        onSubmit={async value => {
          await releasePause($, toAnswer({ answer: 'continue', comment: value }))
        }}
      />
      <Box flexDirection="row" gap={1}>
        <Button key="continue" onPress={async () => void (await releasePause($, toAnswer({ answer: 'continue', comment: await read($, pauseDraftState) })))}>
          {t(lang, 'pause.continue')}
        </Button>
        <Button key="stop" onPress={async () => void (await releasePause($, { answer: 'stop' }))}>
          {t(lang, 'pause.stop')}
        </Button>
      </Box>
      {/* Outside the terminal Claude Code keeps a chat message queued while a tool is held, and tells the mod nothing. */}
      {e.surface !== 'terminal' && <Text>{t(lang, 'pause.chatHint')}</Text>}
    </Box>
  )
}
