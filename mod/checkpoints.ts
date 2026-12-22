// Checkpoints from the chat's side: one asked for at the end of each turn, what the panel shows of them, and the
// note that tells Claude its files are no longer as it left them.
import type { EngineInterface } from 'claude-code'
import { atom, read, update } from 'claude-code'

import { API_PREFIX } from '../shared/rules.mjs'
import { checkpointTime, formatClock, t } from '../shared/strings.mjs'
import { getJson, post } from './link'
import type { CheckpointsView, Link } from '../types'

type Engine = EngineInterface

export const NO_CHECKPOINTS: CheckpointsView = { items: [], thumb: null, tooBig: false, shots: true }

// $.state values, declared in each file that reads or writes them (the loader lists them per file).
const linkState = atom({ plugin: 'live-view-design', key: 'link' } as const, null as Link | null)
const langState = atom({ plugin: 'live-view-design', key: 'lang' } as const, 'en' as 'es' | 'en')
const checkpointsState = atom({ plugin: 'live-view-design', key: 'checkpoints' } as const, NO_CHECKPOINTS)

const SUMMARY = 120
const NAMED = 20 // files the note names
const COPY_TIMEOUT_MS = 10_000 // a large folder takes a while to read; nobody waits for it
/** A picture Claude Code takes: a PNG with its header, in padded base64, 2 MiB at most. For any other it refuses the whole panel. */
const PICTURE = /^iVBORw0KGgoAAAANSUhEUg[A-Za-z0-9+/]+={0,2}$/
const PICTURE_CHARS = (2 * 1024 * 1024 * 4) / 3
const isPicture = (png: unknown) => typeof png === 'string' && png.length % 4 === 0 && png.length <= PICTURE_CHARS && PICTURE.test(png)
/** What Claude Code puts before a prompt a plugin submits between turns. */
const FROM_A_PLUGIN = /^The [\w-]+ plugin sent a message:\s*/
/** What a turn can begin with that Claude Code wrote, not the person. */
const NOT_THE_PERSON = /^<(task-notification|system-reminder|command-|local-command|bash-)/

// Module state: what a reload may lose without harm (that turn's checkpoint says no request).
let request: string | null = null
let isMaking = false

/** The first line of what the person asked, without the plugin's own words around a comment; null when there is none. */
export function turnSummary(prompt: string): string | null {
  const text = prompt.replace(FROM_A_PLUGIN, '')
  const own = /^\s*\[Live View Design\]\s*/.exec(text)
  let said = own ? text.slice(own[0].length) : text
  if (own) said = /(?:Comentario|Comment): [«"]([^]+)[»"]/.exec(said)?.[1] ?? said
  const line = said.split('\n').map(l => l.replace(/\s+/g, ' ').trim()).find(Boolean) ?? ''
  if (!line || NOT_THE_PERSON.test(line)) return null
  if (line.length <= SUMMARY) return line
  const cut = line.slice(0, SUMMARY - 1)
  return `${line[SUMMARY - 1] === ' ' ? cut : cut.replace(/\s\S*$/, '')}…`
}

/** Claude's own turn began: what it was asked is what its checkpoint says. */
export function noteRequest(text: string) {
  request = turnSummary(text)
}

/** Nobody works any more: the server makes a checkpoint if the turn changed something. Never awaited by a hook. */
export async function turnDone($: Engine): Promise<void> {
  const link = await read($, linkState)
  if (!link) return
  const summary = request
  const made = await post($, link, `${API_PREFIX}/api/checkpoint`, { reason: 'turn', ...(summary ? { summary } : {}) }, { timeoutMs: COPY_TIMEOUT_MS })
  if ((made as { created?: boolean } | null)?.created !== false) await refreshCheckpoints($)
}

/** The Checkpoint button: keeps what is there now, or says that it was kept already. */
export async function makeCheckpoint($: Engine): Promise<void> {
  const link = await read($, linkState)
  if (!link || isMaking) return
  isMaking = true
  const made = (await post($, link, `${API_PREFIX}/api/checkpoint`, { reason: 'manual' }, { timeoutMs: COPY_TIMEOUT_MS })) as { at?: number; created?: boolean; tooBig?: boolean } | null
  isMaking = false
  const lang = await read($, langState)
  if (!made) return $.ui.toast(t(lang, 'console.down'))
  if (made.tooBig) $.ui.toast(t(lang, 'checkpoint.tooBig'))
  else $.ui.toast(t(lang, made.created ? 'checkpoint.saved' : 'checkpoint.same', { time: checkpointTime(lang, made.at ?? Date.now()) }))
  await refreshCheckpoints($)
}

/** The last checkpoints, as the server has them now; on any failure, what was known stays. */
export async function refreshCheckpoints($: Engine): Promise<void> {
  const link = await read($, linkState)
  if (!link) return
  const got = (await getJson($, link, `${API_PREFIX}/api/checkpoints`)) as CheckpointsView | null
  if (!got || !Array.isArray(got.items)) return
  await update($, checkpointsState, () => ({ items: got.items, thumb: got.thumb && isPicture(got.thumb.png) ? got.thumb : null, tooBig: got.tooBig === true, shots: got.shots !== false }))
}

/**
 * The person restored a checkpoint: Claude hears which files changed under it, as a row at the end of the
 * conversation, so it opens no turn and the next one, whoever starts it, has read it.
 */
export async function tellRestored($: Engine, restored: { at: number; files: string[] }): Promise<void> {
  const lang = await read($, langState)
  let files = restored.files.slice(0, NAMED).join(', ')
  const count = restored.files.length - NAMED
  if (count > 0) files = t(lang, 'msg.restored.more', { files, count })
  const text = t(lang, 'msg.restored', { time: formatClock(restored.at), files })
  await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
}
