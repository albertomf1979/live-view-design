// What the server knows about the Claude Code session: active, cut (with reason) or lost, and the last file saved.
import { readJson, writeJsonAtomic } from './home.mjs'

const SAVED_KEPT = 12 // the last files saved, for the console's activity

export class SessionTracker {
  #file
  #now
  #lostAfterMs
  #data = { state: 'none' }
  #beats = new Map() // each session of the folder → its last beat, null once it ended: two may work at once
  #lang
  #timer = null
  #writing = Promise.resolve()

  constructor({ file, now = Date.now, lostAfterMs = 180_000, lang = 'en' }) {
    this.#file = file
    this.#now = now
    this.#lostAfterMs = lostAfterMs
    this.#lang = lang
  }

  async load() {
    const saved = await readJson(this.#file)
    if (saved && typeof saved === 'object') {
      this.#data = saved.data ?? { state: 'none' }
      if (saved.lang === 'es' || saved.lang === 'en') this.#lang = saved.lang
    }
  }

  start(sessionId, lang) {
    const now = this.#now()
    if (lang === 'es' || lang === 'en') this.#lang = lang
    this.#beats.set(sessionId, now)
    const saved = this.#data.sessionId === sessionId ? this.#data.saved : undefined // another session's are not this one's activity
    this.#data = { ...this.#data, saved, state: 'active', sessionId, startedAt: now, lastBeatAt: now, endedAt: undefined, endReason: undefined }
    this.#changed()
  }

  beat(sessionId) {
    const now = this.#now()
    this.#beats.set(sessionId ?? this.#data.sessionId, now)
    this.#data = { ...this.#data, state: 'active', sessionId: sessionId ?? this.#data.sessionId, lastBeatAt: now, endedAt: undefined, endReason: undefined }
    this.#data.startedAt ??= now
    this.#changed()
  }

  fileSaved(path, ok) {
    if (!ok) return
    const lastFile = { path, at: this.#now() }
    const before = this.#data.saved ?? []
    const saved = [...(before.at(-1)?.path === path ? before.slice(0, -1) : before), lastFile].slice(-SAVED_KEPT)
    this.#data = { ...this.#data, lastFile, saved }
    this.#changed()
  }

  turnCut(reason) {
    this.#data = { ...this.#data, lastCut: { at: this.#now(), reason } }
    this.#changed()
  }

  /** A session ended; the folder's is over only if no other is alive. */
  end(reason, sessionId = this.#data.sessionId) {
    this.#beats.set(sessionId, null)
    const other = [...this.#beats.keys()].filter(id => this.isAlive(id)).at(-1)
    if (other === undefined) this.#data = { ...this.#data, state: 'ended', endedAt: this.#now(), endReason: reason }
    else this.#data = { ...this.#data, state: 'active', sessionId: other, lastBeatAt: this.#beats.get(other) }
    this.#changed()
  }

  /** Whether this session is there. One never heard of here counts as the folder's own. */
  isAlive(sessionId) {
    const at = this.#beats.get(sessionId)
    return at === undefined ? this.isConnected : at !== null && this.#now() - at <= this.#lostAfterMs
  }

  snapshot() {
    const d = { ...this.#data }
    if (d.state === 'active' && this.#now() - (d.lastBeatAt ?? 0) > this.#lostAfterMs) {
      d.state = 'lost'
      d.endedAt = d.lastBeatAt
    }
    for (const k of Object.keys(d)) if (d[k] === undefined) delete d[k]
    return d
  }

  get isConnected() {
    return this.snapshot().state === 'active'
  }

  get lang() {
    return this.#lang
  }

  /** Waits for the pending write, if any. */
  async flush() {
    if (this.#timer) {
      clearTimeout(this.#timer)
      this.#timer = null
      this.#write()
    }
    await this.#writing
  }

  #changed() {
    if (this.#timer) return
    this.#timer = setTimeout(() => {
      this.#timer = null
      this.#write()
    }, 200)
    this.#timer.unref?.()
  }

  #write() {
    const value = { data: this.#data, lang: this.#lang }
    this.#writing = this.#writing.then(() => writeJsonAtomic(this.#file, value)).catch(() => {})
  }
}
