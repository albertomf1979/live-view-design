// Live View Design mod: links the session to the project's local server (started by the classic hooks in hooks.json),
// opens the live view once, reports saved files and the session's state, and tells Claude where the view is (§8.6).
// Principle: it never slows Claude down; the work after a tool call runs in $.clock.after(0).
import type { EngineInterface, Register } from 'claude-code'
import { atom, read, update } from 'claude-code'

import { API_PREFIX, isInside, isVisualFile, localeFromEnv, normalizePath, pickLang } from '../shared/rules.mjs'
import { t } from '../shared/strings.mjs'
import { locate, post, readLauncherError, readLink, readProject } from '../mod/link'
import { connect, showView, tellWarnings } from '../mod/view'
import { runLive } from '../mod/commands'
import { endAll, endCall, observeChunk, resetLive } from '../mod/live'
import { noteStreaming, noteTurnEnd, noteTurnStart, resetControl } from '../mod/control'
import { turnDone } from '../mod/checkpoints'
import { PAUSE_ID, endPause, holdFailed, holdIfPaused, releasePause, renderPause, resetPause } from '../mod/pause'
import { PANE_ID, openPanel, panelClosed, renderBand, renderPane } from '../mod/panel'
import type { Link } from '../types'

type Engine = EngineInterface

// $.state values, declared in each file that reads or writes them (the loader lists them per file).
const linkState = atom({ plugin: 'live-view-design', key: 'link' } as const, null as Link | null)
const langState = atom({ plugin: 'live-view-design', key: 'lang' } as const, 'en' as 'es' | 'en')
const noNodeState = atom({ plugin: 'live-view-design', key: 'noNode' } as const, false)
const sectionPendingState = atom({ plugin: 'live-view-design', key: 'sectionPending' } as const, false)
const sectionSentState = atom({ plugin: 'live-view-design', key: 'sectionSent' } as const, false)
const warnedState = atom({ plugin: 'live-view-design', key: 'warned' } as const, false)

async function warnOnce($: Engine, key: string, vars?: Record<string, string>) {
  let first = false
  await update($, warnedState, was => {
    first = !was
    return true
  })
  if (first) $.ui.toast(t(await read($, langState), key, vars))
}

async function startup($: Engine) {
  const project = await readProject($)
  if (project?.enabled && project.autostart !== false) await connect($, { waitMs: 5000 })
}

async function beat($: Engine) {
  const link = await read($, linkState)
  if (link) await post($, link, `${API_PREFIX}/api/session`, { event: 'beat', sessionId: await $.session.id() })
}

const absolute = (root: string, file: string) => (/^([A-Za-z]:)?[\\/]/.test(file) ? normalizePath(file) : normalizePath(`${root}/${file}`))

/** Whether a Write or Edit result is a save: not refused, not an error. */
const savedWell = (result: unknown) => typeof result === 'object' && result !== null && !('deny' in result) && (result as { isError?: boolean }).isError !== true

async function afterWrite($: Engine, file: unknown, result: unknown) {
  if (typeof file !== 'string' || !file) return
  const { root } = await locate($)
  const path = absolute(root, file)
  if (!isVisualFile(path) || !isInside(root, path)) return
  let link = await read($, linkState)
  if (!link) {
    if (await read($, noNodeState)) return warnOnce($, 'toast.noNode')
    const error = await readLauncherError($)
    if (error?.code === 'node-too-old') return warnOnce($, 'toast.nodeOld', { version: error.version })
    const project = await readProject($)
    if (project?.autostart === false || (project?.pausedSession && project.pausedSession === (await $.session.id()))) return
    link = await connect($, { waitMs: 15_000 })
    if (!link) return
  }
  await post($, link, `${API_PREFIX}/api/saved`, { path: path.slice(root.length).replace(/^\//, ''), ok: savedWell(result) })
  await tellWarnings($, link) // a dev server that fails does so after the link: checked again on each visual write
}

// A shell command names no file: the classic PostToolUse hook walks the disk and starts the server if it changed a visual
// file. The mod only waits for that server, within the hook's own 5 s timeout, and links to it as it does after a write.
const SHELL_WAIT_MS = 5000

async function afterShell($: Engine) {
  if ((await read($, linkState)) || (await read($, noNodeState))) return
  const project = await readProject($)
  if (project?.autostart === false || (project?.pausedSession && project.pausedSession === (await $.session.id()))) return
  if (await readLink($, { waitMs: SHELL_WAIT_MS })) await connect($, { waitMs: 1000 })
}

// The desktop app (or a terminal) attaching after the session started: a view the session could not show yet opens now.
async function afterAttach($: Engine) {
  const link = await read($, linkState)
  if (!link) return
  await showView($, link)
  await openPanel($, { unasked: true }) // the desktop app attaches after the link more often than not
}

async function appleLocale($: Engine): Promise<string | undefined> {
  try {
    const out = await $.process.run(['defaults', 'read', '-g', 'AppleLocale'], { timeoutMs: 1000 })
    return out.exitCode === 0 ? out.stdout.trim() || undefined : undefined
  } catch {
    return undefined
  }
}

export const register: Register = on => {
  // First of the tool.call hooks: a pause holds the next tool of any loop until Continue or Stop here.
  on('tool.call', async ($, e, next) => {
    let passed = false
    const result = await holdIfPaused($, e, x => ((passed = true), next(x)))
    // The pause refused it: a Write or Edit drawn live as it streamed never lands, and ends now, before any cut.
    if (!passed && e.tool_use_id) endCall($, e.tool_use_id, 'failed')
    return result
  }).catch(async ($, e, next) => holdFailed($, e, next))

  // The person typing in the chat during a pause lifts it, and their message goes in as always.
  on('prompt.submit', async ($, e, next) => {
    if (e.origin?.kind === 'composer' || e.origin?.kind === 'bridge') $.clock.after(0, () => void releasePause($, { answer: 'continue' }).catch(() => {}))
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PAUSE_ID }, async ($, e) => renderPause($, e))

  // «En directo»: each chunk is looked at and passed on untouched, in order. observe() never throws or waits.
  on('turn.step', async function* ($, e, next) {
    const stream = next(e)
    for (;;) {
      const step = await stream.next()
      if (step.done) return step.value
      observeChunk($, e, step.value)
      noteStreaming(step.value)
      yield step.value
    }
  })

  on('session.start', async ($, e, next) => {
    // Claude Code's language setting, then the environment's locale, then (macOS, where the desktop app's processes get
    // no LANG) the system preference: Intl alone would say en-US to a person whose Mac is in Spanish.
    const setting = await $.settings.read({ key: 'language' })
    const machine = await $.session.machine()
    let locale = localeFromEnv({ LC_ALL: await $.env.get('LC_ALL'), LC_MESSAGES: await $.env.get('LC_MESSAGES'), LANG: await $.env.get('LANG') })
    if (!setting && !locale && machine.sysname === 'Darwin') locale = await appleLocale($)
    const lang = pickLang(setting, locale)
    resetLive()
    resetControl()
    resetPause()
    await update($, langState, () => lang)
    try {
      await $.command.register({ name: 'live', description: t(lang, 'live.description'), argumentHint: '[checkpoints|movil|mobile|stop|parar|off]' })
    } catch {}
    await update($, noNodeState, () => !machine.runtimes.includes('node'))
    $.clock.every(60_000, () => void beat($))
    $.clock.after(0, () => void startup($).catch(() => {})) // a session that ends mid-wait must not leave a rejection unheard
    return next(e)
  })

  // Write and Edit (and MultiEdit, in versions that still have it). The work after the call is scheduled, never awaited,
  // and if anything here fails the call goes on untouched (.catch): Live View Design never blocks a write.
  on('tool.call', { tool: /^(Write|Edit|MultiEdit)$/ }, async ($, e, next) => {
    const result = await next(e)
    const file = (e as { file_path?: unknown }).file_path
    const id = e.tool_use_id
    $.clock.after(0, () => {
      endCall($, id, savedWell(result) ? 'ok' : 'failed')
      void afterWrite($, file, result)
    })
    return result
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const result = await next(e)
    $.clock.after(0, () => void afterShell($))
    return result
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE_ID }, async ($, e) => renderPane($, e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => (await renderBand($, e)) ?? next(e))

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE_ID && e.origin?.kind === 'person') await panelClosed($)
    return next(e)
  })

  on('session.attach', async ($, e, next) => {
    const result = await next(e)
    if (e.surface === 'desktop' || e.surface === 'terminal') $.clock.after(0, () => void afterAttach($))
    return result
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'live' }, async ($, e) => runLive($, e.args))

  on('turn.start', async ($, e, next) => {
    await noteTurnStart($, e)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    const idle = await noteTurnEnd($, e)
    if (idle) $.clock.after(0, () => void turnDone($).catch(() => {})) // a turn cut short changed files as well
    // The pause ends with the work: once nobody works, or when Claude's own turn is cut.
    if (idle || (e.agentId === undefined && (e.reason === 'aborted' || e.reason === 'error'))) await endPause($)
    if (e.reason === 'aborted' || e.reason === 'error') {
      const link = await read($, linkState)
      const reason = e.reason
      const agentId = e.agentId
      $.clock.after(0, () => void endAll($, 'cut', { agentId })) // that loop's writes are kept half-written
      if (link) $.clock.after(0, () => void post($, link, `${API_PREFIX}/api/session`, { event: 'turn-cut', reason }))
    }
    return result
  })

  on('session.end', async ($, e, next) => {
    await Promise.race([endAll($, 'cut'), $.clock.sleep(800).catch(() => {})])
    const link = await read($, linkState)
    if (link) await post($, link, `${API_PREFIX}/api/session`, { event: 'end', sessionId: await $.session.id(), reason: e.reason }, { timeoutMs: 800 })
    return next(e)
  })

  on('prompt.compose', async ($, e, next) => {
    const result = await next(e)
    const link = await read($, linkState)
    if (!link) {
      await update($, sectionPendingState, () => true) // this thread's prompt may be recorded without the section
      return result
    }
    // While a prompt recorded without it stands, this answer is not sent: connect() appends the text as a row instead.
    if (!(await read($, sectionPendingState))) await update($, sectionSentState, () => true)
    const text = t(await read($, langState), 'section.text', { url: `${link.url}/` })
    return { ...result, sections: [...result.sections, { id: 'live-view-design', scope: 'session' as const, text }] }
  })
}
