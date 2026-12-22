// Type contract of the Live View Design mod: what it keeps in $.state, and the records it shares with the server.

/** Where the project's local server is, read from server.json and confirmed by GET /__lvd/api/health. */
export type Link = { url: string; port: number; token: string; root: string; consoleKey?: string; consoleUrl?: string }

/** What the panel and the band show of the writing in progress: the newest write, or how the last one ended. */
export type LiveView = {
  phase: 'idle' | 'writing' | 'editing' | 'saved' | 'discarded' | 'cut'
  file?: string
  kind?: 'html' | 'css' | 'code'
  /** The last lines of a component being written (kind 'code' only). */
  code?: string
  /** How many writes are open at once (subagents). */
  writers: number
  /** When the last write ended (saved, not saved, cut), for the panel to say. */
  at?: number
}

/** A comment sent to Claude and how far it got; `on`, the selector of the element it is about. */
export type CommentEntry = { id: string; text: string; at: number; state: 'sent' | 'inTurn' | 'newTurn' | 'waiting' | 'retry'; on?: string }

/** What the mod tells the server, and the panel and the console show: whether Claude works, the pause, the comments. */
export type ControlState = {
  working: boolean
  /** The tool held by the pause, said as `{tool} · {target}`; answerThere when only Claude Code's own dialog can answer it. */
  paused: null | { at: number; action: string; answerThere?: boolean }
  /** When Stop cut the turn, until Continue or a new turn. */
  stoppedAt?: number
  /** Pause pressed: the next tool will be held. */
  pauseArmed?: boolean
  /** Claude's own turn is over and only its subagents work, in the background: Stop has no turn to cut. */
  onlySubagents?: boolean
  comments: CommentEntry[]
}

/** One checkpoint, as the server lists it (server/checkpoints.mjs). */
export type Checkpoint = {
  id: string
  at: number
  reason: 'start' | 'turn' | 'manual' | 'before-restore'
  summary: string | null
  /** How many files it holds, and the paths that differed from the one before. */
  files: number
  changed: string[]
  page: string | null
  shot: boolean
}

/** What the panel shows of them: the last three, and the newest capture. */
export type CheckpointsView = { items: Checkpoint[]; thumb: { id: string; png: string } | null; tooBig: boolean; shots: boolean }

/**
 * The phone's access, as the server answers it: while it is open, the link, its code drawn (svg) and written
 * (text), and how many devices look. Closed, why: `closed` for one that was open, `reason` for one that could not be.
 */
export type Mobile = { open: boolean; link?: string; svg?: string; text?: string[]; phones?: number; closed?: string | null; reason?: string }

/** project.json: written by the launcher, the server (ports) and the mod (/live). */
export type ProjectRecord = { root?: string; enabled?: boolean; autostart?: boolean; pausedSession?: string; port?: number; consolePort?: number; checkpoints?: { max?: number; megabytes?: number } }

declare module 'claude-code' {
  interface PluginState {
    'live-view-design': {
      link: Link | null
      announced: boolean
      viewOpen: boolean
      warned: boolean
      lang: 'es' | 'en'
      noNode: boolean
      sectionPending: boolean
      sectionSent: boolean
      told: string[]
      liveView: LiveView
      panelOpen: boolean
      terminalDocks: boolean
      panelAsked: boolean
      control: ControlState
      commentDraft: string
      pauseDraft: string
      turnId: string | null
      checkpoints: CheckpointsView
      mobile: Mobile | null
    }
  }
}
