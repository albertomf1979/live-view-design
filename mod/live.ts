// The mod's half of «En directo»: it reads each Write and Edit as the model streams it (turn.step) and
// sends the server what is new of the text, in batches, outside Claude's way.
// Principle: the turn.step hook only looks at a chunk (synchronously, never throwing) and passes it on untouched; all
// the sending happens later on $.clock, one request at a time, and a stuck or failed request is simply dropped: the
// next batch sends the whole text again.
import type { EngineInterface, TurnStepChunk } from 'claude-code'
import { atom, read, update } from 'claude-code'

import { API_PREFIX, isInside, isVisualFile, normalizePath } from '../shared/rules.mjs'
import { createArgsReader, type ArgsReader } from '../shared/partial-json.mjs'
import { liveKind, type LiveKind } from '../shared/live-doc.mjs'
import { locate, postRaw, readLauncherError, readProject } from './link'
import { connect } from './view'
import type { Link, LiveView } from '../types'

type Engine = EngineInterface
type How = 'ok' | 'failed' | 'cut'

export const LIVE_FLUSH_MS = 50
export const STUCK_MS = 1000
/** A server that keeps failing is retried less and less often, up to this; a success starts over at LIVE_FLUSH_MS. */
export const MAX_BACKOFF_MS = 5000
/** Failures in a row after which the link is read again (the server may have been replaced). */
const RELINK_AFTER = 6
const VIEW_MS = 250
const CODE_LINES = 40

const linkState = atom({ plugin: 'live-view-design', key: 'link' } as const, null as Link | null)
const noNodeState = atom({ plugin: 'live-view-design', key: 'noNode' } as const, false)
const liveViewState = atom({ plugin: 'live-view-design', key: 'liveView' } as const, { phase: 'idle', writers: 0 } as LiveView)

type Call = {
  id: string
  agent: string // the loop that writes it: '' for the main one, a subagent's id otherwise
  tool: 'Write' | 'Edit'
  reader: ArgsReader
  field: 'content' | 'new_string'
  rel?: string | null // project-relative path once known; null when the file is not one to show live
  kind?: LiveKind
  sent: number // characters of the text the server confirmed
  oldSent: boolean
  at: number // when the newest chunk arrived (ms since the epoch: the page measures latency against it)
  ended?: How
}

const STUCK = Symbol('stuck')

// The module's state: one session's calls. resetLive() starts it over (each session.start, each test).
let calls = new Map<string, Call>()
let byBlock = new Map<string, string>() // `${turn}/${agent}/${step}/${block}` → tool_use_id
let ends: { id: string; how: How }[] = []
let flushScheduled = false
let viewScheduled = false
let inFlight = false
let current: Promise<void> = Promise.resolve() // the send in flight, for endAll to wait on
let failures = 0 // sends in a row that failed or got stuck
let last: { phase: LiveView['phase']; file: string; kind?: LiveKind; at: number } | null = null
let launched = false // the launcher was started from a stream once in this session

export function resetLive() {
  calls = new Map()
  byBlock = new Map()
  ends = []
  flushScheduled = viewScheduled = inFlight = false
  current = Promise.resolve()
  failures = 0
  last = null
  launched = false
}

const blockKey = (e: { turnId: string; index: number; agentId?: string }, block: number) => `${e.turnId}/${e.agentId ?? ''}/${e.index}/${block}`

function scheduleFlush($: Engine) {
  if (flushScheduled) return
  flushScheduled = true
  const delay = failures ? Math.min(LIVE_FLUSH_MS * 2 ** failures, MAX_BACKOFF_MS) : LIVE_FLUSH_MS
  $.clock.after(delay, () => {
    flushScheduled = false
    void flush($)
  })
}

function scheduleView($: Engine) {
  if (viewScheduled) return
  viewScheduled = true
  $.clock.after(VIEW_MS, () => {
    viewScheduled = false
    void update($, liveViewState, () => liveSnapshot()).catch(() => {})
  })
}

/** Looks at one streamed chunk. Synchronous and never throws: it must not slow the stream or break it. */
export function observeChunk($: Engine, e: { turnId: string; index: number; agentId?: string }, chunk: TurnStepChunk) {
  try {
    if (chunk.kind === 'tool') {
      if (chunk.name !== 'Write' && chunk.name !== 'Edit') return
      calls.set(chunk.id, { id: chunk.id, agent: e.agentId ?? '', tool: chunk.name, reader: createArgsReader(), field: chunk.name === 'Write' ? 'content' : 'new_string', sent: 0, oldSent: false, at: Date.now() })
      byBlock.set(blockKey(e, chunk.index), chunk.id)
    } else if (chunk.kind === 'input') {
      const id = byBlock.get(blockKey(e, chunk.index))
      const call = id === undefined ? undefined : calls.get(id)
      if (!call || call.rel === null || call.ended) return
      call.reader.push(chunk.json)
      call.at = Date.now()
      scheduleFlush($)
      scheduleView($)
    }
  } catch {}
}

/** The tool ran (ok), was refused or failed (failed), or the turn was cut (cut). Never throws. */
export function endCall($: Engine, id: string, how: How) {
  const call = calls.get(id)
  if (!call || call.ended) return
  call.ended = how
  if (call.rel === null) return forget(call) // a file not shown live: nothing to tell
  ends.push({ id, how }) // its path may still be unknown: flush resolves it first
  if (call.rel) last = { phase: how === 'ok' ? 'saved' : how === 'cut' ? 'cut' : 'discarded', file: call.rel, kind: call.kind, at: Date.now() }
  scheduleFlush($)
  scheduleView($)
}

/**
 * Open calls end the same way: those of one loop when its turn is cut (`loop`: its agentId, absent for the main loop),
 * all of them when the session ends. Resolves once the server was told, after any send already in flight.
 */
export async function endAll($: Engine, how: 'cut', loop?: { agentId?: string }) {
  for (const call of calls.values()) if (!call.ended && (!loop || call.agent === (loop.agentId ?? ''))) endCall($, call.id, how)
  if (inFlight) await current
  await flush($)
}

function forget(call: Call) {
  calls.delete(call.id)
  for (const [key, id] of byBlock) if (id === call.id) byBlock.delete(key)
}

// The project-relative path of a file to show live, or null: not visual, not inside the project, or not live.
function relative(root: string, file: unknown): { rel: string; kind: LiveKind } | null {
  if (typeof file !== 'string' || !file) return null
  const abs = /^([A-Za-z]:)?[\\/]/.test(file) ? normalizePath(file) : normalizePath(`${root}/${file}`)
  if (!isVisualFile(abs) || !isInside(root, abs)) return null
  const kind = liveKind(abs)
  const rel = abs.slice(root.length).replace(/^\//, '')
  return kind && rel ? { rel, kind } : null
}

function flush($: Engine): Promise<void> {
  if (inFlight) {
    scheduleFlush($)
    return current
  }
  inFlight = true
  current = send($)
  return current
}

async function send($: Engine): Promise<void> {
  let more = false
  try {
    const link = await read($, linkState)
    const { root } = await locate($)
    if (!link) {
      // No server yet: the first visual file starts one while it is still being written.
      // The text keeps piling up meanwhile; the first batch after the link sends it whole, from 0.
      const first = [...calls.values()].map(c => (c.reader.done.has('file_path') ? relative(root, c.reader.fields.file_path) : null)).find(Boolean)
      if (first && !launched) void startFor($, root, first.rel)
      return
    }
    const deltas: { id: string; path: string; kind: 'write' | 'edit'; from: number; append: string; old?: string; replaceAll?: boolean; at: number }[] = []
    for (const call of calls.values()) {
      if (call.rel === undefined && call.reader.done.has('file_path')) {
        const found = relative(root, call.reader.fields.file_path)
        call.rel = found?.rel ?? null
        call.kind = found?.kind
        if (!found) { if (call.ended) forget(call); continue }
      }
      if (!call.rel) continue
      const text = String(call.reader.fields[call.field] ?? '')
      const old = call.tool === 'Edit' ? (call.reader.done.has('old_string') ? String(call.reader.fields.old_string) : undefined) : undefined
      if (call.tool === 'Edit' && old === undefined) continue
      if (text.length <= call.sent && (old === undefined || call.oldSent)) continue
      deltas.push({
        id: call.id,
        path: call.rel,
        kind: call.tool === 'Edit' ? 'edit' : 'write',
        from: call.sent,
        append: text.slice(call.sent),
        ...(old !== undefined ? { old } : {}),
        ...(call.reader.fields.replace_all === true ? { replaceAll: true } : {}),
        at: call.at,
      })
    }
    // Ends of calls the server never heard of (not live, or no path yet) are dropped.
    const sending = ends.filter(end => typeof calls.get(end.id)?.rel === 'string')
    ends = []
    if (!deltas.length && !sending.length) return
    const answer = await Promise.race([
      postRaw($, link, `${API_PREFIX}/api/live`, { deltas, ends: sending }, { timeoutMs: STUCK_MS }),
      $.clock.sleep(STUCK_MS).then(() => STUCK, () => STUCK), // the loser of the race must not reject unheard
    ])
    const res = typeof answer === 'object' ? answer : null // null: unreachable or stuck
    const resync = res?.ok ? resyncOf(res.text) : null
    if (resync) {
      failures = 0
      for (const d of deltas) {
        const call = calls.get(d.id)
        if (call) { call.sent = d.from + d.append.length; call.oldSent = true }
      }
      for (const id of resync) {
        const call = calls.get(id)
        if (call) { call.sent = 0; call.oldSent = false }
      }
      for (const { id } of sending) { const call = calls.get(id); if (call) forget(call) }
    } else {
      // Stuck or failed: what was pending is dropped and the next batch sends each whole text again, later each
      // time. A server that no longer knows this token or this API (restarted, replaced, older) is looked up again.
      for (const call of calls.values()) { call.sent = 0; call.oldSent = false }
      ends = [...sending, ...ends]
      failures++
      const status = res?.status ?? 0
      if (status === 401 || status === 403 || status === 404 || failures % RELINK_AFTER === 0) await relink($)
    }
    more = ends.length > 0 || [...calls.values()].some(c => c.rel && String(c.reader.fields[c.field] ?? '').length > c.sent)
  } catch {
  } finally {
    inFlight = false
  }
  if (more) scheduleFlush($)
}

function resyncOf(text: string): string[] | null {
  try {
    const value: unknown = JSON.parse(text)
    const resync = value && typeof value === 'object' ? (value as { resync?: unknown }).resync : undefined
    return Array.isArray(resync) ? (resync as string[]) : null
  } catch {
    return null
  }
}

/** The link is read again: the server now in server.json, if one answers; none until the next write links otherwise. */
async function relink($: Engine) {
  await update($, linkState, () => null)
  await connect($, { waitMs: 0, announce: false })
}

// Starts the project's server for the file being written, with the same rules as its PostToolUse would follow, then
// links to it. Runs outside the hook; once per session.
async function startFor($: Engine, root: string, rel: string) {
  if (launched) return
  launched = true
  try {
    if (await read($, noNodeState)) return
    if (await readLauncherError($)) return
    const project = await readProject($)
    const session = await $.session.id()
    if (project?.autostart === false || (project?.pausedSession && project.pausedSession === session)) return
    await $.process.run(['node', `${$.plugin.root}/bin/start.mjs`, '--write', `${root}/${rel}`, '--root', root, '--session', session], {
      env: await $.process.hookEnv(),
      timeoutMs: 5000,
    })
    if (await connect($, { waitMs: 15_000 })) scheduleFlush($)
  } catch {}
}

/** What the panel and the band show: the newest write in progress, or how the last one ended. */
export function liveSnapshot(): LiveView {
  const open = [...calls.values()].filter(c => c.rel && !c.ended)
  const newest = open.sort((a, b) => b.at - a.at)[0]
  if (newest?.rel) {
    const code = newest.kind === 'code' ? String(newest.reader.fields[newest.field] ?? '').split('\n').slice(-CODE_LINES).join('\n') : undefined
    return { phase: newest.tool === 'Edit' ? 'editing' : 'writing', file: newest.rel, kind: newest.kind, ...(code !== undefined ? { code } : {}), writers: open.length }
  }
  return last ? { phase: last.phase, file: last.file, kind: last.kind, writers: 0, at: last.at } : { phase: 'idle', writers: 0 }
}
