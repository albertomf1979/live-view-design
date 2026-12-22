// Linking a session to its server and opening the live view.
import type { EngineInterface } from 'claude-code'
import { atom, read, update } from 'claude-code'

import { API_PREFIX } from '../shared/rules.mjs'
import { t } from '../shared/strings.mjs'
import { consoleLink, entryUrl, getStatus, post, readLink } from './link'
import { openPanel } from './panel'
import type { Link } from './link'
import type { Link as LinkValue } from '../types'
import { ownCall, startInbox } from './control'
import { refreshCheckpoints } from './checkpoints'
import { refreshMobile } from './mobile'

type Engine = EngineInterface

// $.state values, declared in each file that reads or writes them (the loader lists them per file).
const linkState = atom({ plugin: 'live-view-design', key: 'link' } as const, null as LinkValue | null)
const announcedState = atom({ plugin: 'live-view-design', key: 'announced' } as const, false)
const langState = atom({ plugin: 'live-view-design', key: 'lang' } as const, 'en' as 'es' | 'en')
const viewOpenState = atom({ plugin: 'live-view-design', key: 'viewOpen' } as const, false)

const failed = (r: unknown) => typeof r !== 'object' || r === null || 'deny' in r || (r as { isError?: boolean }).isError === true

/**
 * Where the view can be shown: the desktop app if it is attached at all (a phone that attached first, under Remote
 * Control, does not hide it), else the terminal; null while neither is attached. The desktop app attaches some time
 * after the session starts (session.attach), so at session start this is often null.
 */
async function viewSurface($: Engine): Promise<'desktop' | 'terminal' | null> {
  const surfaces = await $.session.surfaces()
  if (surfaces.includes('desktop')) return 'desktop'
  return surfaces.includes('terminal') ? 'terminal' : null
}

type Opened = 'pane' | 'browser' | 'none'

/** Desktop: the app's own browser pane. Terminal (or if the pane fails): the system browser, opened by the server, which is asked for `what`. */
async function open($: Engine, link: Link, url: string, what: { go: 'view' | 'console'; at?: string }): Promise<Opened> {
  const surface = await viewSurface($)
  if (surface === 'desktop') {
    const started = await ownCall('mcp__Claude_Browser__preview_start', () => $.tool.call({ tool: 'mcp__Claude_Browser__preview_start', url } as never))
    if (!failed(started)) {
      const shown = await ownCall('mcp__ccd_view__show_pane', () => $.tool.call({ tool: 'mcp__ccd_view__show_pane', pane: 'preview' } as never))
      if (!failed(shown)) return 'pane'
    }
  }
  if (surface) {
    await post($, link, `${API_PREFIX}/api/open-browser`, what)
    return 'browser'
  }
  return 'none'
}

/** The console, where the view opens; `go`, a checkpoint's id or «checkpoints», is what it shows first. */
export function openConsole($: Engine, link: Link, go?: string): Promise<Opened> {
  return open($, link, consoleLink(link, go), { go: 'console', ...(go ? { at: go } : {}) })
}

/**
 * Opens the view once per session (`again`: /live asks for it each time), and counts it as open only if something
 * showed it: with nothing attached yet it stays to open, and the next session.attach (register.tsx) tries again.
 */
export async function showView($: Engine, link: Link, { again = false }: { again?: boolean } = {}): Promise<Opened> {
  let wasOpen = false
  await update($, viewOpenState, was => {
    wasOpen = was
    return true
  })
  if (wasOpen && !again) return 'none'
  const how = await open($, link, entryUrl(link), { go: 'view' })
  if (how === 'none' && !wasOpen) await update($, viewOpenState, () => false)
  return how
}

const sectionPendingState = atom({ plugin: 'live-view-design', key: 'sectionPending' } as const, false)
const sectionSentState = atom({ plugin: 'live-view-design', key: 'sectionSent' } as const, false)
const toldState = atom({ plugin: 'live-view-design', key: 'told' } as const, [] as string[])

/**
 * §8.6 when the link appears after the thread's prompt was recorded without it: a prompt.compose answer that changes
 * is not sent while that prompt stands, so the text goes as a row at the end of the conversation, once.
 */
async function tellClaude($: Engine, link: Link, lang: 'es' | 'en') {
  if (!(await read($, sectionPendingState)) || (await read($, sectionSentState))) return
  const text = t(lang, 'section.text', { url: `${link.url}/` })
  const appended = await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
  if (!('deny' in appended)) await update($, sectionSentState, () => true)
}

const TOLD = { 'missing-deps': 'toast.missingDeps', 'dev-failed': 'toast.devFailed' } as const
type Told = keyof typeof TOLD
const isTold = (code: string): code is Told => code in TOLD

/** The warnings a person must hear about (missing dependencies, a dev server that did not start), once each. */
export async function tellWarnings($: Engine, link: Link) {
  const status = (await getStatus($, link)) as { warnings?: { code: string }[] } | null
  const codes = (status?.warnings ?? []).map(w => w.code).filter(isTold)
  let fresh: Told[] = []
  await update($, toldState, told => {
    fresh = codes.filter(code => !told.includes(code))
    return fresh.length ? [...told, ...fresh] : told
  })
  const lang = await read($, langState)
  for (const code of fresh) $.ui.toast(t(lang, TOLD[code]))
}

/**
 * Find the server, tell it a session is here, and announce once per session (toast + view). With `announce: false`
 * (/live, which opens the view itself and answers in text) it only marks the session as announced.
 */
export async function connect($: Engine, { waitMs, announce = true }: { waitMs: number; announce?: boolean }): Promise<Link | null> {
  const link = await readLink($, { waitMs })
  if (!link) return null
  const lang = await read($, langState)
  await post($, link, `${API_PREFIX}/api/session`, { event: 'start', sessionId: await $.session.id(), lang })
  await update($, linkState, () => link)
  startInbox($, link, () => connect($, { waitMs: 0, announce: false })) // the console's comments, pause, stop and continue
  $.clock.after(0, () => void refreshCheckpoints($).catch(() => {})) // the panel's last ones
  $.clock.after(0, () => void refreshMobile($).catch(() => {})) // another session may have it open
  let first = false
  await update($, announcedState, was => {
    first = !was
    return true
  })
  await tellClaude($, link, lang)
  if (first && announce) {
    $.ui.toast(t(lang, 'toast.watching', { url: link.url }))
    await showView($, link)
    await openPanel($, { unasked: true })
    await tellWarnings($, link)
  }
  return link
}
