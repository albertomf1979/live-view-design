// Intervening while Claude works: which turn is the main one, the console's inbox, and what the mod tells the
// server so the console can show it. Comments, Stop, Continue and Pause act through here.
import type { EngineInterface, TurnStepChunk } from 'claude-code'
import { atom, read, update } from 'claude-code'

import { elementLines, elementMessage } from '../shared/element.mjs'
import type { PickedElement } from '../shared/element.mjs'
import { API_PREFIX } from '../shared/rules.mjs'
import { t } from '../shared/strings.mjs'
import { postRaw, readLink } from './link'
import { noteRequest, refreshCheckpoints, tellRestored } from './checkpoints'
import { refreshMobile } from './mobile'
import { releasePause, requestPause } from './pause' // pause.tsx needs this file too: used only at call time
import type { CommentEntry, ControlState, Link } from '../types'

type Engine = EngineInterface

/** An action the console queued (server/control.mjs). */
export type Action = { id: string; kind: 'comment' | 'pause' | 'stop' | 'continue' | 'restored' | 'checkpoints' | 'mobile'; text?: string; element?: PickedElement; restored?: { at: number; files: string[] } }

export const IDLE: ControlState = { working: false, paused: null, comments: [] }

// $.state values, declared in each file that reads or writes them (the loader lists them per file).
const linkState = atom({ plugin: 'live-view-design', key: 'link' } as const, null as Link | null)
const langState = atom({ plugin: 'live-view-design', key: 'lang' } as const, 'en' as 'es' | 'en')
export const controlState = atom({ plugin: 'live-view-design', key: 'control' } as const, IDLE)
export const turnIdState = atom({ plugin: 'live-view-design', key: 'turnId' } as const, null as string | null)

export const INBOX_TIMEOUT_MS = 30_000 // the server holds the request up to 25 s
const INBOX_FIRST_RETRY_MS = 500
const INBOX_MAX_RETRY_MS = 5000 // as live.ts's MAX_BACKOFF_MS
export const MAX_COMMENT = 4000
const MAX_COMMENTS = 10

// Module state: what a reload may lose without harm (the next turn and the next inbox answer set it again).
let inboxGen = 0
let reporting: Promise<unknown> = Promise.resolve()
let reportScheduled = false
/** Tool calls streamed but not yet called: the ones already being written when Pause is pressed run. */
let streaming = new Set<string>()
/** Comments whose submit was refused: sent again when the main turn ends (a comment is never lost). */
let retrying = new Set<string>()
/** Comments sent with Continue after a Stop: they ask Claude to go on as well. */
let resuming = new Set<string>()
/** What each comment not delivered yet is about, when it is about an element. */
let elements = new Map<string, PickedElement>()
/** Subagents still at work. In the app they run in the background: the main turn ends while they work on. */
let subagents = new Set<string>()

export function resetControl() {
  inboxGen++
  reporting = Promise.resolve()
  reportScheduled = false
  streaming = new Set()
  retrying = new Set()
  resuming = new Set()
  elements = new Map()
  subagents = new Set()
}


const sameLink = (a: Link | null, b: Link) => !!a && a.port === b.port && a.token === b.token

/** Sends the control state to the server on the next tick, in order, never in Claude's way. */
export function reportControl($: Engine) {
  if (reportScheduled) return
  reportScheduled = true
  $.clock.after(0, () => {
    reportScheduled = false
    reporting = reporting
      .then(async () => {
        const link = await read($, linkState)
        if (link) await postRaw($, link, `${API_PREFIX}/api/control`, { ...(await read($, controlState)), sessionId: await $.session.id() })
      })
      .catch(() => {})
  })
}

export async function setControl($: Engine, change: (was: ControlState) => ControlState) {
  await update($, controlState, change)
  reportControl($)
}

/**
 * A turn started. Claude's own: Claude works, and a new turn clears a Stop. A subagent's: in the app it may work on in
 * the background after Claude's turn has ended, and Claude is working all the same (a Pause holds its tools).
 */
export async function noteTurnStart($: Engine, e: { turnId: string; text: string; agentId?: string }) {
  if (e.agentId !== undefined) {
    subagents.add(e.agentId)
    if (!(await read($, turnIdState))) await setControl($, was => ({ ...was, working: true, onlySubagents: true }))
    return
  }
  noteRequest(e.text)
  await update($, turnIdState, () => e.turnId)
  await setControl($, was => ({ ...was, working: true, onlySubagents: undefined, stoppedAt: undefined }))
}

/**
 * A turn ended, however it ended. Says whether nobody works any more: Claude's turn is over and no subagent works on.
 * Until then a pause asked for stays: the next tool to reach it may be a subagent's.
 */
export async function noteTurnEnd($: Engine, e: { turnId: string; agentId?: string }): Promise<boolean> {
  if (e.agentId !== undefined) {
    subagents.delete(e.agentId)
    if (subagents.size > 0 || (await read($, turnIdState))) return false
    await setControl($, was => ({ ...was, working: false, onlySubagents: undefined, pauseArmed: undefined }))
    return true
  }
  await update($, turnIdState, () => null)
  streaming = new Set()
  // A comment still on its way missed this turn: it waits for the next one, and says so.
  // A pause asked for and not reached yet stays while a subagent works on: its next tool is the one to hold.
  const keep = subagents.size > 0
  await setControl($, was => ({ ...was, working: keep, onlySubagents: keep || undefined, pauseArmed: keep ? was.pauseArmed : undefined, comments: was.comments.map(c => (c.state === 'sent' ? { ...c, state: 'waiting' as const } : c)) }))
  const again = retrying
  retrying = new Set()
  for (const entry of (await read($, controlState)).comments) {
    if (again.has(entry.id)) $.clock.after(0, () => void deliver($, entry).catch(() => {}))
  }
  return !keep
}

/** Reads a streamed chunk without waiting or throwing (it runs in Claude's stream): remembers the tools written. */
export function noteStreaming(chunk: TurnStepChunk) {
  if (chunk.kind === 'tool') streaming.add(chunk.id)
}

/** A tool call reached its hooks: it is no longer being written. */
export function noteCalled(id: string) {
  streaming.delete(id)
}

/** The tools being written right now. */
export const beingWritten = () => new Set(streaming)

/** The plugin's own tool calls under way (opening the view): a pause never holds them. */
const ownCalls = new Map<string, number>()

export async function ownCall<T>(tool: string, call: () => Promise<T>): Promise<T> {
  ownCalls.set(tool, (ownCalls.get(tool) ?? 0) + 1)
  try {
    return await call()
  } finally {
    const left = (ownCalls.get(tool) ?? 1) - 1
    if (left > 0) ownCalls.set(tool, left)
    else ownCalls.delete(tool)
  }
}

export const isOwnCall = (tool: string) => ownCalls.has(tool)

const newId = () => `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

async function setComment($: Engine, id: string, state: CommentEntry['state']) {
  await setControl($, was => ({ ...was, comments: was.comments.map(c => (c.id === id ? { ...c, state } : c)) }))
}

/**
 * Sends a comment to Claude: into the running turn after the tool under way, or as a new turn when Claude
 * is idle. Never from a tool hook, where the engine refuses it: always on the next tick. null for an empty text.
 */
export async function sendComment($: Engine, raw: string, id: string = newId(), { resume = false, element }: { resume?: boolean; element?: PickedElement } = {}): Promise<CommentEntry | null> {
  const text = raw.trim().slice(0, MAX_COMMENT)
  if (!text) return null
  const entry: CommentEntry = { id, text, at: Date.now(), state: 'sent', ...(element ? { on: element.selector } : {}) }
  await setControl($, was => ({ ...was, comments: [...was.comments.filter(c => c.id !== id), entry].slice(-MAX_COMMENTS) }))
  if (resume) resuming.add(id)
  if (element) elements.set(id, element)
  $.clock.after(0, () => void deliver($, entry).catch(() => {}))
  return entry
}

/** A comment as Claude reads it: on an element, as 8.6 says; after a Stop, asking it to go on. */
function messageFor(lang: 'es' | 'en', { id, text }: CommentEntry): string {
  const element = elements.get(id)
  const key = resuming.has(id) ? 'msg.continueComment' : 'msg.comment'
  if (!element) return t(lang, key, { text })
  if (!resuming.has(id)) return elementMessage(lang, element, text)
  return `${elementLines(lang, element)}\n${t(lang, key, { text }).replace('[Live View Design] ', '')}`
}

/** Submits a comment and says how far it got: the call resolves as the prompt enters. */
async function deliver($: Engine, entry: CommentEntry) {
  const lang = await read($, langState)
  const during = await read($, turnIdState)
  let entered = false
  try {
    const res = await $.prompt.submit({ text: messageFor(lang, entry), wait: false })
    entered = !(typeof res === 'object' && res !== null && 'drop' in res)
  } catch {}
  if (!entered) {
    retrying.add(entry.id)
    return setComment($, entry.id, 'retry')
  }
  resuming.delete(entry.id)
  elements.delete(entry.id)
  const now = await read($, turnIdState)
  await setComment($, entry.id, during !== null && now === during ? 'inTurn' : 'newTurn')
}

/** Stop now: cuts the main turn at once, as Esc does; what it was writing stays half-written. */
export async function stopNow($: Engine): Promise<'stopped' | 'not-working'> {
  if (await releasePause($, { answer: 'stop' })) return 'stopped' // a held tool: Stop here, which cuts the turn too
  const turnId = await read($, turnIdState)
  if (!turnId) {
    $.ui.toast(t(await read($, langState), 'toast.notWorking'))
    return 'not-working'
  }
  await $.turn.abort({ turnId })
  await setControl($, was => ({ ...was, stoppedAt: Date.now(), pauseArmed: undefined }))
  return 'stopped'
}

/** Continue: after a Stop, asks Claude to go on where it left off, the comment first when there is one. */
export async function continueWork($: Engine, comment?: string, id?: string, element?: PickedElement): Promise<'released' | 'resumed' | 'nothing'> {
  const text = comment?.trim().slice(0, MAX_COMMENT)
  if (await releasePause($, text ? { answer: 'continue', comment: text, ...(element ? { element } : {}) } : { answer: 'continue' })) return 'released'
  const control = await read($, controlState)
  if (control.stoppedAt === undefined) return 'nothing'
  await setControl($, was => ({ ...was, stoppedAt: undefined }))
  if (await sendComment($, comment ?? '', id, { resume: true, element })) return 'resumed'
  const lang = await read($, langState)
  $.clock.after(0, () => void $.prompt.submit({ text: t(lang, 'msg.continue'), wait: false }).catch(() => {}))
  return 'resumed'
}

async function act($: Engine, action: Action) {
  if (action.kind === 'comment') await sendComment($, action.text ?? '', action.id, { element: action.element })
  else if (action.kind === 'stop') await stopNow($)
  else if (action.kind === 'continue') await continueWork($, action.text, action.id, action.element)
  else if (action.kind === 'pause') await requestPause($)
  else if (action.kind === 'restored' && action.restored) await tellRestored($, action.restored)
  else if (action.kind === 'checkpoints') await refreshCheckpoints($)
  else if (action.kind === 'mobile') await refreshMobile($)
}

/**
 * Asks the server for the console's actions again and again while this link lasts. `connect` links the server
 * there is now, with an inbox of its own.
 */
export function startInbox($: Engine, link: Link, connect: () => Promise<Link | null>) {
  const gen = ++inboxGen
  let failures = 0
  const again = (ms: number) => $.clock.after(ms, () => void ask().catch(() => again(INBOX_MAX_RETRY_MS)))
  const ask = async () => {
    if (gen !== inboxGen || !sameLink(await read($, linkState), link)) return
    const res = await postRaw($, link, `${API_PREFIX}/api/inbox`, { sessionId: await $.session.id() }, { timeoutMs: INBOX_TIMEOUT_MS })
    if (gen !== inboxGen) return
    let actions: unknown = null
    try {
      if (res?.ok) actions = (JSON.parse(res.text) as { actions?: unknown }).actions
    } catch {}
    if (!Array.isArray(actions)) {
      failures++
      // Another server may have taken its place (an update, another session): this one's comments would go unheard there.
      const now = await readLink($)
      if (gen !== inboxGen) return
      if (now && !sameLink(now, link) && (await connect())) return
      return again(Math.min(INBOX_FIRST_RETRY_MS * 2 ** (failures - 1), INBOX_MAX_RETRY_MS))
    }
    failures = 0
    for (const action of actions as Action[]) await act($, action).catch(() => {})
    again(0)
  }
  again(0)
  reportControl($)
}
