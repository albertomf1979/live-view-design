// /live: status and opening the view, checkpoints for the gallery, movil (or mobile) for the phone, stop (or
// parar) for this session, off for the project.
import type { EngineInterface } from 'claude-code'
import { atom, read, update } from 'claude-code'

import { API_PREFIX } from '../shared/rules.mjs'
import { checkpointName, checkpointTime, formatSize, sessionLine, t } from '../shared/strings.mjs'
import type { CheckpointsView, Link } from '../types'
import { getJson, getStatus, locate, post, readLauncherError, readLink, readProject, writeProject } from './link'
import { connect, openConsole, showView } from './view'
import { mobileNotice, openMobile } from './mobile'
import { openPanel } from './panel'

type Engine = EngineInterface
type Lang = 'es' | 'en'

// $.state values, declared in each file that reads or writes them (the loader lists them per file).
const linkState = atom({ plugin: 'live-view-design', key: 'link' } as const, null as Link | null)
const langState = atom({ plugin: 'live-view-design', key: 'lang' } as const, 'en' as Lang)
const noNodeState = atom({ plugin: 'live-view-design', key: 'noNode' } as const, false)

type Status = {
  project: { root: string; kind: string; verified: boolean }
  view: { url: string; consoleUrl: string }
  dev: { state: string; url?: string; owned?: boolean; error?: string }
  warnings: { code: string; detail?: string }[]
  session: { state: string; startedAt?: number; endedAt?: number; endReason?: string; lastFile?: { path: string; at: number }; lastCut?: { at: number; reason?: string } }
  /** What was left half-written; an old server does not send it. */
  partials?: { path: string; size: number; at: number }[]
  /** Whether there is a browser to take captures with. */
  shots?: 'ready' | 'no-browser'
}

const pad = (n: number) => String(n).padStart(2, '0')
const clock = (ms: number) => {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function devLine(lang: Lang, dev: Status['dev']) {
  if (dev.state === 'starting') return t(lang, 'status.dev.starting')
  if (dev.state === 'ready') return t(lang, dev.owned ? 'status.dev.owned' : 'status.dev.reused', { url: dev.url ?? '' })
  if (dev.state === 'failed') return t(lang, 'status.dev.failed')
  return t(lang, 'status.dev.none')
}

/**
 * The status lines /live prints, in the interface language. The console's link carries its key in the fragment, which
 * never reaches a server or a log; a server from before M3 has none, and the link is the plain one.
 */
export function statusLines(lang: Lang, status: Status, { noNode, autostart, consoleKey }: { noNode: boolean; autostart: boolean; consoleKey?: string }): string[] {
  const kind = t(lang, `status.kind.${status.project.kind}`) + (status.project.verified ? '' : ` (${t(lang, 'status.unverified')})`)
  const warnings = status.warnings.length ? status.warnings.map(w => t(lang, `warning.${w.code}`)).join(' · ') : t(lang, 'status.noWarnings')
  const lines = [
    'Live View Design',
    `${t(lang, 'status.project')}: ${status.project.root} · ${kind}`,
    `${t(lang, 'status.view')}: ${status.view.url}`,
    `${t(lang, 'status.console')}: ${status.view.consoleUrl}${consoleKey ? `#k=${consoleKey}` : ''}`,
    `${t(lang, 'status.dev')}: ${devLine(lang, status.dev)}`,
    `${t(lang, 'status.warnings')}: ${warnings}`,
  ]
  for (const w of status.warnings) if (w.code === 'dev-failed' && w.detail) lines.push(...w.detail.split('\n').map(l => `    ${l}`))
  // One line per half-written file: the first after the label, the rest indented beneath it.
  const partials = (status.partials ?? []).map(p => t(lang, 'status.partial.item', { path: p.path, size: formatSize(lang, p.size), time: clock(p.at) }))
  lines.push(`${t(lang, 'status.partial')}: ${partials[0] ?? t(lang, 'status.noPartial')}`, ...partials.slice(1).map(p => `    ${p}`))
  if (status.shots) lines.push(`${t(lang, 'status.shots')}: ${t(lang, status.shots === 'ready' ? 'status.shots.ready' : 'status.shots.none')}`)
  lines.push(
    `${t(lang, 'status.node')}: ${t(lang, noNode ? 'status.node.missing' : 'status.node.ok')}`,
    `${t(lang, 'status.autostart')}: ${t(lang, autostart ? 'status.autostart.on' : 'status.autostart.off')}`,
    `${t(lang, 'status.session')}: ${sessionLine(lang, status.session, clock)}`,
  )
  return lines
}

async function linkedStatus($: Engine): Promise<Found | null> {
  const link = await read($, linkState)
  const status = link ? await getStatus($, link) : null
  return link && status ? { link, status: status as unknown as Status } : null
}

type Found = { link: Link; status: Status }

/** The server; without one, the manual activation (path A): project.json on, then the launcher, then wait for it. Else why not. */
async function findOrStart($: Engine, lang: Lang): Promise<{ found: Found; prefix: string } | { why: string }> {
  let prefix = ''
  let found = await linkedStatus($)
  if (!found) {
    await update($, linkState, () => null)
    if (await connect($, { waitMs: 0, announce: false })) found = await linkedStatus($)
  }
  if (!found) {
    if (await read($, noNodeState)) return { why: t(lang, 'toast.noNode') }
    prefix = t(lang, 'live.starting')
    await writeProject($, { enabled: true, pausedSession: undefined })
    const { root } = await locate($)
    await $.process.run(['node', `${$.plugin.root}/bin/start.mjs`, '--activate', '--root', root, '--session', await $.session.id()], {
      env: await $.process.hookEnv(),
      timeoutMs: 5000,
    })
    const error = await readLauncherError($)
    if (error?.code === 'node-too-old') return { why: t(lang, 'toast.nodeOld', { version: error.version }) }
    if (await connect($, { waitMs: 15_000, announce: false })) found = await linkedStatus($)
    if (!found) return { why: `${prefix}\n${t(lang, 'live.notStarted')}` }
  }
  return { found, prefix }
}

async function showStatus($: Engine, lang: Lang): Promise<string> {
  const got = await findOrStart($, lang)
  if ('why' in got) return got.why
  const { found, prefix } = got
  await showView($, found.link, { again: true })
  await openPanel($, { unasked: false }) // asked: the panel opens even where it would not by itself
  const project = await readProject($)
  const lines = statusLines(lang, found.status, { noNode: await read($, noNodeState), autostart: project?.autostart !== false, consoleKey: found.link.consoleKey })
  return [prefix, ...lines].filter(Boolean).join('\n')
}

const LISTED = 5

/** /live checkpoints: the gallery, and in the chat its last ones, each with what was asked. */
async function showCheckpoints($: Engine, lang: Lang): Promise<string> {
  const got = await findOrStart($, lang)
  if ('why' in got) return got.why
  const { link } = got.found
  await openConsole($, link, 'checkpoints')
  const history = (await getJson($, link, `${API_PREFIX}/api/checkpoints`)) as CheckpointsView | null
  const items = Array.isArray(history?.items) ? history.items.slice(0, LISTED) : []
  const lines = history?.tooBig ? [t(lang, 'checkpoint.tooBig')] : !items.length ? [t(lang, 'checkpoint.empty')] : [
    t(lang, 'checkpoint.title'),
    ...items.map(c => checkpointName(lang, c, checkpointTime(lang, c.at)) + (c.summary ? ` · ${t(lang, 'checkpoint.asked', { text: c.summary })}` : '')),
  ]
  return [got.prefix, ...lines].filter(Boolean).join('\n')
}

/** /live movil: opens the phone's access. Its link gives orders to Claude: it is in the panel, not in the conversation. */
async function showMobile($: Engine, lang: Lang): Promise<string> {
  const got = await findOrStart($, lang)
  if ('why' in got) return got.why
  const mobile = await openMobile($)
  await openPanel($, { unasked: false })
  return [got.prefix, t(lang, mobileNotice(mobile) ?? 'mobile.said')].filter(Boolean).join('\n')
}

async function stop($: Engine, lang: Lang): Promise<string> {
  const link = (await read($, linkState)) ?? (await readLink($, { waitMs: 0 }))
  if (link) await post($, link, `${API_PREFIX}/api/stop`, {})
  await writeProject($, { pausedSession: await $.session.id() })
  await update($, linkState, () => null)
  return t(lang, 'live.stopped')
}

export async function runLive($: Engine, args: string): Promise<{ text: string }> {
  const lang = await read($, langState)
  const sub = (args.trim().toLowerCase().split(/\s+/)[0] ?? '').trim()
  if (sub === '') return { text: await showStatus($, lang) }
  if (sub === 'checkpoints') return { text: await showCheckpoints($, lang) }
  if (sub === 'movil' || sub === 'móvil' || sub === 'mobile') return { text: await showMobile($, lang) }
  if (sub === 'stop' || sub === 'parar') return { text: await stop($, lang) }
  if (sub === 'off') {
    await writeProject($, { autostart: false })
    return { text: t(lang, 'live.off') }
  }
  return { text: t(lang, 'live.help') }
}
