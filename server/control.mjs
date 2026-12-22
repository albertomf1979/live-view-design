// The console's actions on their way to the mod: the console queues them, the mod takes them with a request
// the server holds for up to `waitMs`. The mod reports back what the console shows: whether Claude works, the pause, the
// comments. Kept in memory only: a restart empties it, and an action with no mod listening is refused, never kept.
import { randomUUID } from 'node:crypto'

/** What the person asks for from the console; only the server itself says the rest. */
export const CONSOLE_KINDS = new Set(['comment', 'pause', 'stop', 'continue'])
const FOR_EVERYONE = new Set(['restored', 'checkpoints', 'mobile']) // each session open on the folder hears of these
const ASK_AGAIN = new Set(['checkpoints', 'mobile'])
export const KINDS = new Set([...CONSOLE_KINDS, ...FOR_EVERYONE])
export const COMMENT_STATES = new Set(['sent', 'inTurn', 'newTurn', 'waiting', 'retry'])
export const MAX_COMMENT = 4000
const LISTENING_MS = 8_000 // after an answer the mod asks again at once, or within 5 s after a failure
const ACTION_TTL_MS = 15_000 // an action not taken by then is for a session that is gone
const MAX_COMMENTS = 10
const MAX_ACTION = 200
const MAX_SELECTOR = 300

const num = v => (Number.isFinite(v) ? v : undefined)
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : undefined)

function cleanState(s) {
  const out = { working: s?.working ? true : false, paused: null, comments: [] }
  if (s?.paused && typeof s.paused === 'object') {
    out.paused = { at: num(s.paused.at) ?? 0, action: str(s.paused.action, MAX_ACTION) ?? '' }
    if (s.paused.answerThere === true) out.paused.answerThere = true
  }
  if (num(s?.stoppedAt) !== undefined) out.stoppedAt = s.stoppedAt
  if (s?.pauseArmed === true) out.pauseArmed = true
  if (s?.onlySubagents === true) out.onlySubagents = true
  for (const c of Array.isArray(s?.comments) ? s.comments.slice(-MAX_COMMENTS) : []) {
    if (typeof c?.id !== 'string' || !COMMENT_STATES.has(c.state)) continue
    const on = str(c.on, MAX_SELECTOR) // the element it is about
    out.comments.push({ id: c.id.slice(0, 64), text: str(c.text, MAX_COMMENT) ?? '', at: num(c.at) ?? 0, state: c.state, ...(on ? { on } : {}) })
  }
  return out
}

export class ControlBox {
  #now
  #waitMs
  #queue = [] // { action, at, to }: `to` is the session it is for, undefined for any
  #waiters = [] // the mod's requests waiting, oldest first, each of its session: two on one project wait side by side
  #holds = new Set() // the requests held tools wait in, each by what ends it
  #answered = new Map() // session → when a request of it was last answered
  #states = new Map() // session → what it last said, the latest to speak at the end

  constructor({ now = Date.now, waitMs = 25_000 } = {}) {
    this.#now = now
    this.#waitMs = waitMs
  }

  /** Queues an action for the mod; null when no mod is listening (the console says so and keeps its text). */
  queue({ kind, text, element, restored }) {
    const there = this.#there()
    if (!there.length || !KINDS.has(kind)) return null
    const action = { id: randomUUID(), kind }
    if (text && (kind === 'comment' || kind === 'continue')) Object.assign(action, { text }, element && { element })
    if (kind === 'restored') action.restored = restored
    // What the person asks for is for the session the console shows them, or for the last one to ask.
    const shown = this.#shown()
    for (const to of FOR_EVERYONE.has(kind) ? there : [there.includes(shown) ? shown : there.at(-1)]) {
      // These only say «ask again»: once is enough.
      if (ASK_AGAIN.has(kind) && this.#queue.some(q => q.to === to && q.action.kind === kind)) continue
      this.#queue.push({ action, at: this.#now(), to })
      this.#deliver(this.#waiters.findLast(w => w.session === to))
    }
    return { id: action.id }
  }

  /** The mod's request: what was queued, at once or as soon as it comes; [] after waitMs or when `signal` gives up. */
  take(signal, session = '') {
    return new Promise(resolve => {
      const waiter = { resolve, signal, session, timer: null, onAbort: null }
      this.#waiters.push(waiter)
      if (this.#deliver(waiter)) return
      waiter.timer = setTimeout(() => this.#finish(waiter, []), this.#waitMs)
      waiter.timer.unref?.()
      if (signal) {
        // The mod went away (its session closed, its worker ended): nobody listens from now on.
        waiter.onAbort = () => {
          this.#answered.delete(session)
          this.#finish(waiter, [], { answered: false })
        }
        if (signal.aborted) return waiter.onAbort()
        signal.addEventListener('abort', waiter.onAbort, { once: true })
      }
    })
  }

  /**
   * A held tool's request while Claude Code's own question waits: it only lasts, waitMs at most, and the mod asks again.
   * It takes no action and is nobody listening.
   */
  hold(signal) {
    return new Promise(resolve => {
      if (signal?.aborted) return resolve()
      const end = () => {
        this.#holds.delete(end)
        clearTimeout(timer)
        signal?.removeEventListener('abort', end)
        resolve()
      }
      const timer = setTimeout(end, this.#waitMs)
      timer.unref?.()
      this.#holds.add(end)
      signal?.addEventListener('abort', end, { once: true })
    })
  }

  /** Puts back actions taken by a request whose client had gone before the answer reached it: any session may take them. */
  requeue(actions, session = '') {
    if (actions.length) this.#queue.unshift(...actions.map(action => ({ action, at: this.#now(), to: FOR_EVERYONE.has(action.kind) ? session : undefined })))
  }

  /** A session ended: what it had not taken yet would reach the next one, without its context. */
  end(session = '') {
    this.#answered.delete(session)
    for (const waiter of this.#waiters.filter(w => w.session === session)) this.#finish(waiter, [], { answered: false })
    const others = this.#there().length > 0
    this.#queue = this.#queue.filter(q => (q.to === undefined ? others : q.to !== session))
    const was = this.#states.get(session)
    if (!was) return
    this.#states.delete(session)
    // It works no more, and is the last to be shown: its comments stay in sight while nobody else speaks.
    this.#states = new Map([[session, { ...cleanState({ ...was, working: false, paused: null }), pauseArmed: undefined }], ...this.#states])
  }

  report(state, session = '') {
    this.#states.delete(session)
    this.#states.set(session, cleanState(state))
  }

  /** The sessions where Claude works, as far as each last said. */
  get working() {
    return [...this.#states].filter(([, state]) => state.working).map(([session]) => session)
  }

  snapshot() {
    const s = this.#states.get(this.#shown()) ?? cleanState({})
    return { ...s, ...(s.paused ? { paused: { ...s.paused } } : {}), comments: s.comments.map(c => ({ ...c })) }
  }

  /** A request waiting, or one answered a moment ago (the mod asks again at once; after a failure, within 5 s). */
  get listening() {
    return this.#there().length > 0
  }

  /** The sessions that listen, the last to ask at the end. */
  #there() {
    const recent = [...this.#answered].filter(([, at]) => this.#now() - at < LISTENING_MS).map(([session]) => session)
    const waiting = this.#waiters.map(w => w.session)
    return [...new Set([...recent.filter(session => !waiting.includes(session)), ...waiting])]
  }

  /** The session the console shows: one at work before one that is not, and the latest to speak; one that is gone, last. */
  #shown() {
    const there = this.#there()
    const all = [...this.#states]
    const here = all.filter(([session]) => there.includes(session))
    const from = here.length ? here : all
    return (from.findLast(([, state]) => state.working) ?? from.at(-1))?.[0]
  }

  /** Answers every waiting request empty, for the server's shutdown. */
  close() {
    for (const waiter of [...this.#waiters]) this.#finish(waiter, [])
    for (const end of [...this.#holds]) end()
  }

  /** An action nobody took within ACTION_TTL_MS would reach a later session, without its context: dropped. */
  #expire() {
    const now = this.#now()
    this.#queue = this.#queue.filter(q => now - q.at <= ACTION_TTL_MS)
  }

  /** Answers a request with what is for its session; false when there is nothing. */
  #deliver(waiter) {
    this.#expire()
    const isIts = q => q.to === undefined || q.to === waiter?.session
    const actions = waiter ? this.#queue.filter(isIts).map(q => q.action) : []
    if (!actions.length) return false
    this.#queue = this.#queue.filter(q => !isIts(q))
    this.#finish(waiter, actions)
    return true
  }

  #finish(waiter, actions, { answered = true } = {}) {
    const at = this.#waiters.indexOf(waiter)
    if (at === -1) return
    this.#waiters.splice(at, 1)
    clearTimeout(waiter.timer)
    if (waiter.onAbort) waiter.signal.removeEventListener('abort', waiter.onAbort)
    if (answered) {
      this.#answered.delete(waiter.session) // the last to be answered, at the end
      this.#answered.set(waiter.session, this.#now())
    }
    waiter.resolve(actions)
  }
}
