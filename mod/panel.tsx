// The panel beside the chat: whether the session is live, the file being written, the last capture (or the code of a
// component, as it arrives), the phone's access, the comment box, the last checkpoints and the controls. Claude Code's own
// elements only, no colours of its own but the phone's code in a terminal, and nothing dimmed: Claude Code's dim grey is too dark on a dark theme.
import type { EngineInterface, RenderInput } from 'claude-code'
import { atom, read, update } from 'claude-code'

import { checkpointName, checkpointTime, formatClock, t } from '../shared/strings.mjs'
import { readProject } from './link'
import { openConsole, showView } from './view'
import { NO_CHECKPOINTS, makeCheckpoint } from './checkpoints'
import { IDLE, continueWork, sendComment, stopNow } from './control'
import { closeMobile, mobileNotice, openMobile } from './mobile'
import { requestPause } from './pause'
import type { Checkpoint, CheckpointsView, CommentEntry, ControlState, Link, LiveView, Mobile } from '../types'

type Engine = EngineInterface
type Lang = 'es' | 'en'

export const PANE_ID = 'live-view-design'

const linkState = atom({ plugin: 'live-view-design', key: 'link' } as const, null as Link | null)
const langState = atom({ plugin: 'live-view-design', key: 'lang' } as const, 'en' as Lang)
const liveViewState = atom({ plugin: 'live-view-design', key: 'liveView' } as const, { phase: 'idle', writers: 0 } as LiveView)
/** Whether the panel is placed on some surface now. */
const panelOpenState = atom({ plugin: 'live-view-design', key: 'panelOpen' } as const, false)
/** Whether the terminal docks panes beside the transcript (fullscreen), as its last drawing said. */
const terminalDocksState = atom({ plugin: 'live-view-design', key: 'terminalDocks' } as const, false)
/** The panel was opened unasked once this session: a person who closed it does not get it back unasked. */
const panelAskedState = atom({ plugin: 'live-view-design', key: 'panelAsked' } as const, false)
const controlState = atom({ plugin: 'live-view-design', key: 'control' } as const, IDLE as ControlState)
const checkpointsState = atom({ plugin: 'live-view-design', key: 'checkpoints' } as const, NO_CHECKPOINTS as CheckpointsView)
const mobileState = atom({ plugin: 'live-view-design', key: 'mobile' } as const, null as Mobile | null)
/** What the person is typing in the comment box, so sending can empty it. */
const commentDraftState = atom({ plugin: 'live-view-design', key: 'commentDraft' } as const, '')

/**
 * Opens the panel. Unasked (when a session first links), only where it is a sidebar: on any surface that is not the
 * terminal, or in a terminal that docks panes; asked (/live), always. Says whether it was placed.
 */
export async function openPanel($: Engine, { unasked }: { unasked: boolean }): Promise<boolean> {
  if (unasked) {
    if (await read($, panelAskedState)) return false
    const surfaces = await $.session.surfaces()
    const docks = await read($, terminalDocksState)
    if (!surfaces.some(surface => surface !== 'terminal') && !(surfaces.includes('terminal') && docks)) return false
    await update($, panelAskedState, () => true)
  }
  const lang = await read($, langState)
  const opened = await $.ui.open({ id: PANE_ID, title: t(lang, 'panel.title') })
  const placed = opened.isPlaced === true
  await update($, panelOpenState, () => placed)
  return placed
}

/** The person closed it: it stays closed until /live opens it again. */
export async function panelClosed($: Engine) {
  await update($, panelOpenState, () => false)
}

/** What a terminal's drawing says about docking, for the next unasked open. */
export async function noteTerminalDocks($: Engine, docks: boolean) {
  await update($, terminalDocksState, was => (was === docks ? was : docks))
}

const PHASES = {
  idle: 'panel.phase.idle',
  writing: 'panel.phase.writing',
  editing: 'panel.phase.editing',
  saved: 'panel.phase.saved',
  discarded: 'panel.phase.discarded',
  cut: 'panel.phase.cut',
} as const

/** The line that says what is being written, or how the last write ended and when. */
function phaseText(lang: Lang, live: LiveView) {
  const time = live.at !== undefined ? formatClock(live.at) : ''
  return t(lang, PHASES[live.phase], { file: live.file ?? '', time })
}

const SHOWN_COMMENTS = 1 // the console has them all
const SHOWN_CHECKPOINTS = 3
const short = (text: string, max = 60) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** A comment as the panel lists it: its text, short, and how far it got. */
const commentLine = (lang: Lang, c: CommentEntry) => `${short(c.text.replace(/\s+/g, ' '))} · ${t(lang, `comment.${c.state}`)}`

const nameOf = (lang: Lang, c: Checkpoint) => checkpointName(lang, c, checkpointTime(lang, c.at))

/** The box of a capture (1440 × 900) in cells, twice as tall as wide: the panel's width, and in a terminal no more than leaves room for the rest. */
function pictureBox(surface: string, columns: number) {
  const wide = Math.max(1, Math.min(columns, surface === 'terminal' ? 40 : 60))
  return { columns: wide, rows: Math.max(1, Math.round((wide * 0.625) / 2)) }
}

const CODE_COLUMNS = 45 // in a terminal, a panel narrower than this breaks the code
const CODE_PX = 205

/** The phone's access while it is open: its code until a phone comes in, its link, and what to know of it. */
function renderMobile(e: RenderInput<'Pane'>, $: Engine, lang: Lang, mobile: Mobile, columns: number) {
  const { Box, Text, Button } = $.ui.resolve(e)
  // The phone's own panel (Remote Control) has the link alone: nobody scans their own screen.
  const Svg = e.surface === 'desktop' || e.surface === 'vscode' ? $.ui.resolve(e).Svg : null
  const phones = mobile.phones ?? 0
  const isWaiting = phones === 0
  const drawn = isWaiting && Svg !== null && Boolean(mobile.svg)
  const written = isWaiting && e.surface === 'terminal' && columns >= CODE_COLUMNS ? mobile.text ?? [] : []
  const now = isWaiting ? t(lang, 'mobile.waiting') : phones === 1 ? t(lang, 'mobile.connected.one') : t(lang, 'mobile.connected.many', { count: phones })
  return (
    <Box key="phone" flexDirection="column">
      <Text bold>{t(lang, 'mobile.title')}</Text>
      {Svg && drawn && <Svg key="phone-code" source={mobile.svg!} alt={t(lang, 'mobile.qrAlt')} width={CODE_PX} height={CODE_PX} />}
      {written.length > 0 && (
        <Box key="phone-code" flexDirection="column" alignSelf="flex-start">
          {written.map(line => (
            <Text color="#000000" backgroundColor="#ffffff">
              {line}
            </Text>
          ))}
        </Box>
      )}
      {(drawn || written.length > 0) && <Text>{t(lang, 'mobile.scan')}</Text>}
      <Text>{mobile.link}</Text>
      {isWaiting && <Text>{t(lang, 'mobile.sameWifi')}</Text>}
      <Text>{t(lang, 'mobile.trust')}</Text>
      {isWaiting && <Text>{t(lang, 'mobile.expires')}</Text>}
      <Box flexDirection={e.surface === 'terminal' ? 'column' : 'row'} justifyContent="space-between" gap={e.surface === 'terminal' ? 0 : 1}>
        <Text>{now}</Text>
        <Button key="mobile-close" onPress={async () => void (await closeMobile($))}>
          {t(lang, 'mobile.close')}
        </Button>
      </Box>
    </Box>
  )
}

/** The panel's drawing, for ui.render { component: 'Pane', requestId: PANE_ID }. */
export async function renderPane($: Engine, e: RenderInput<'Pane'>) {
  const { Box, Text, Code, Button, Input } = $.ui.resolve(e)
  // VS Code and the phone draw only a picture's `alt`, and dimmed.
  const Image = e.surface === 'terminal' || e.surface === 'desktop' ? $.ui.resolve(e).Image : null
  const lang = await read($, langState)
  const link = await read($, linkState)
  if (!link) {
    const project = await readProject($)
    const paused = Boolean(project?.pausedSession) && project?.pausedSession === (await $.session.id())
    return (
      <Box flexDirection="column">
        <Text>{t(lang, paused ? 'panel.state.off' : 'panel.state.idle')}</Text>
        {!paused && <Text>{t(lang, 'panel.inactive')}</Text>}
      </Box>
    )
  }
  const live = await read($, liveViewState)
  const control = await read($, controlState)
  const draft = await read($, commentDraftState)
  const history = await read($, checkpointsState)
  const mobile = await read($, mobileState)
  const notice = mobileNotice(mobile)
  const comments = control.comments.slice(-SHOWN_COMMENTS)
  const last = history.items.slice(0, SHOWN_CHECKPOINTS)
  const props = (e.props ?? {}) as { bodyColumns?: number; scroll?: { bodyRows?: number } }
  const rows = props.scroll?.bodyRows ?? e.viewport?.rows ?? 24
  const room = Math.max(5, rows - 9 - comments.length - (last.length ? last.length + 1 : 0)) // the rows above and below the code
  const code = live.kind === 'code' && live.code ? live.code.split('\n').slice(-room).join('\n') : null
  // The code being written takes the capture's place: what is under it moves less, and the capture is of what was there before.
  const pictured = code === null && Image && history.thumb ? history.items.find(c => c.id === history.thumb?.id) : undefined
  const lacking = history.tooBig ? 'checkpoint.tooBig' : history.shots ? null : 'checkpoint.noBrowser'
  // What Claude is doing comes first when it differs from plain «Live»: paused or stopped by the person.
  const paused = control.paused
  const stopped = !control.working && control.stoppedAt !== undefined
  const state = paused ? t(lang, 'panel.state.paused') : stopped ? t(lang, 'panel.state.stopped', { time: formatClock(control.stoppedAt!) }) : t(lang, 'panel.state.live')
  // Pause and Stop while Claude works; Continue in a pause or after a Stop. Claude Code's own question,
  // the fallback, is answered only there. No Stop while only subagents work: there is no turn of Claude's to cut, and
  // the mod cannot cut a subagent (in a pause, Stop is the dialog's Stop here, which denies the held tools).
  const offerPause = control.working && !paused && !control.pauseArmed
  const offerStop = control.working && !paused?.answerThere && (paused !== null || !control.onlySubagents)
  const offerContinue = (paused !== null && !paused.answerThere) || stopped
  return (
    <Box flexDirection="column">
      <Text>{state}</Text>
      {paused && <Text>{t(lang, 'panel.next', { action: paused.action })}</Text>}
      {paused?.answerThere && <Text>{t(lang, 'panel.answerThere')}</Text>}
      {control.pauseArmed && !paused && <Text>{t(lang, 'panel.pauseArmed')}</Text>}
      <Text>{phaseText(lang, live)}</Text>
      {live.writers > 1 && <Text>{t(lang, 'panel.writers', { count: live.writers })}</Text>}
      {code !== null && <Text>{t(lang, 'panel.code')}</Text>}
      {code !== null && <Code source={code} path={live.file} wrap="truncate-end" />}
      {Image && pictured && <Image key="capture" source={{ png: history.thumb!.png }} alt=" " {...pictureBox(e.surface, props.bodyColumns ?? 60)} />}
      {pictured && <Text>{nameOf(lang, pictured)}</Text>}
      {lacking && <Text>{t(lang, lacking)}</Text>}
      <Box flexDirection="row" flexWrap="wrap" gap={1}>
        <Button
          key="open"
          onPress={async () => {
            const now = await read($, linkState)
            if (now) await showView($, now, { again: true })
          }}
        >
          {t(lang, 'panel.open')}
        </Button>
        <Button key="console" onPress={async () => void (await openConsole($, link))}>
          {t(lang, 'panel.openConsole')}
        </Button>
        {!history.tooBig && (
          <Button key="checkpoint" onPress={async () => void (await makeCheckpoint($))}>
            {t(lang, 'checkpoint.make')}
          </Button>
        )}
        {!mobile?.open && (
          <Button key="mobile" onPress={async () => void (await openMobile($))}>
            {t(lang, 'mobile.open')}
          </Button>
        )}
      </Box>
      {mobile?.open && renderMobile(e, $, lang, mobile, props.bodyColumns ?? 60)}
      {notice && <Text>{t(lang, notice)}</Text>}
      <Input
        key="comment"
        placeholder={t(lang, 'panel.comment')}
        submitLabel={t(lang, 'panel.send')}
        value={draft}
        onInput={async value => {
          await update($, commentDraftState, () => value)
        }}
        onSubmit={async value => {
          await update($, commentDraftState, () => '')
          await sendComment($, value)
        }}
      />
      {comments.map(c => (
        <Text>{commentLine(lang, c)}</Text>
      ))}
      {last.length > 0 && <Text bold>{t(lang, 'checkpoint.title')}</Text>}
      {last.map(c => (
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Text>{nameOf(lang, c)}</Text>
          <Button key={`restore-${c.id}`} onPress={async () => void (await openConsole($, link, c.id))}>
            {t(lang, 'restore.button')}
          </Button>
        </Box>
      ))}
      {(offerPause || offerStop || offerContinue) && (
        // Stop keeps its end of the row when it is alone: whoever presses Pause twice must not stop Claude.
        <Box key="control" flexDirection="row" justifyContent={offerStop && !offerPause && !offerContinue ? 'flex-end' : 'space-between'} gap={1}>
          {offerContinue && (
            <Button key="continue" onPress={async () => void (await continueWork($))}>
              {t(lang, 'panel.continue')}
            </Button>
          )}
          {offerPause && (
            <Button key="pause" onPress={async () => void (await requestPause($))}>
              {t(lang, 'panel.pause')}
            </Button>
          )}
          {offerStop && (
            <Button key="stop" onPress={async () => void (await stopNow($))}>
              {t(lang, 'panel.stop')}
            </Button>
          )}
        </Box>
      )}
    </Box>
  )
}

/**
 * The band above the prompt while the panel is not placed, and during a pause always: a panel that is open may still
 * be out of view. One row with the state and the phase, and in the terminal how to open a panel that is closed. null for no
 * row. A terminal's drawing also says whether it docks panes.
 */
export async function renderBand($: Engine, e: RenderInput<'AbovePrompt'>) {
  if (e.surface === 'terminal' && typeof e.viewport?.isFullscreen === 'boolean') {
    // Drawing is pure: the engine refuses a state write made while ui.render is dispatched, so it goes in a timer.
    const docks = e.viewport.isFullscreen
    if (docks !== (await read($, terminalDocksState))) $.clock.after(0, () => void noteTerminalDocks($, docks).catch(() => {}))
  }
  if (e.props.hasSurvey) return null
  const link = await read($, linkState)
  const control = await read($, controlState)
  const panelOpen = await read($, panelOpenState)
  if (!link || (panelOpen && !control.paused)) return null
  const lang = await read($, langState)
  const live = await read($, liveViewState)
  const phase = phaseText(lang, live)
  // While Claude writes, «Live» goes without saying; it is said when nothing is being written. A pause says what waits.
  const writing = live.phase === 'writing' || live.phase === 'editing'
  const summary = control.paused ? t(lang, 'band.paused', { action: control.paused.action }) : writing ? t(lang, 'band.writing', { phase }) : t(lang, 'band.text', { state: t(lang, 'panel.state.live'), phase })
  const row = summary + (e.surface === 'terminal' && !panelOpen ? ` · ${t(lang, 'band.openHint')}` : '')
  const { Box, Text } = $.ui.resolve(e)
  return (
    <Box>
      <Text maxLines={1} wrap="truncate-end">
        {row}
      </Text>
    </Box>
  )
}
