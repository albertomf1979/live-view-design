// What Claude is writing right now, laid over what is saved.
// The mod sends each streamed write's new text; this keeps one call per tool use, builds what a view can paint for
// the newest call on each file, sends it to the views at most once per `throttleMs`, and keeps half-written text on
// disk so a cut write is not lost.
import { readFileSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { buildLive, liveKind, applyEdit, utf8Length } from '../shared/live-doc.mjs'
import { isInside } from '../shared/rules.mjs'
import { replaceFile } from './home.mjs'

const timer = (fn, ms) => {
  const t = setTimeout(fn, ms)
  t?.unref?.()
  return t
}

export class Overlay {
  #root; #dir; #hub; #lang; #throttleMs; #persistMs; #onChange
  #calls = new Map()     // tool use id → { id, path, kind, text, base, old, replaceAll, at, seq }
  #owners = new Map()    // path → id of the newest call on it: the one the views see
  #windows = new Map()   // path → { timer, dirty }
  #partials = new Map()  // path → what was left half-written: { path, kind, text, old, replaceAll, at }
  #fileOps = new Map()   // path → the last disk operation on its partial file, so they never cross
  #persistTimer = null
  #seq = 0

  constructor({ root, dir, hub, lang = () => 'en', throttleMs = 100, persistMs = 1000, onChange = () => {} }) {
    this.#root = resolve(root)
    this.#dir = join(dir, 'partial')
    this.#hub = hub
    this.#lang = lang
    this.#throttleMs = throttleMs
    this.#persistMs = persistMs
    this.#onChange = onChange
  }

  /** Half-written files kept on disk by an earlier run, a cut or a crash. */
  async load() {
    let names = []
    try { names = await readdir(this.#dir) } catch { return }
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      try {
        const entry = JSON.parse(await readFile(join(this.#dir, name), 'utf8'))
        const path = this.#safePath(entry?.path)
        if (path && typeof entry.text === 'string') this.#partials.set(path, this.#entry({ ...entry, path }))
      } catch {}
    }
  }

  /** Applies the mod's deltas. A delta whose `from` does not match what is held asks for the whole text again. */
  update(deltas) {
    const resync = []
    for (const d of Array.isArray(deltas) ? deltas : []) {
      if (!d || typeof d.id !== 'string' || typeof d.append !== 'string' || !Number.isInteger(d.from)) continue
      let call = this.#calls.get(d.id)
      if (!call) {
        const path = this.#safePath(d.path)
        if (!path) continue
        if (d.from !== 0) { resync.push(d.id); continue }
        const kind = d.kind === 'edit' ? 'edit' : 'write'
        call = { id: d.id, path, kind, text: '', base: kind === 'edit' ? this.#readSaved(path) : '', at: 0, seq: ++this.#seq }
        this.#calls.set(d.id, call)
        this.#owners.set(path, d.id)
        this.#onChange()
      }
      if (d.from === 0) call.text = d.append
      else if (d.from === call.text.length) call.text += d.append
      else { resync.push(d.id); continue }
      if (typeof d.old === 'string') call.old = d.old
      if (typeof d.replaceAll === 'boolean') call.replaceAll = d.replaceAll
      call.at = Number.isFinite(d.at) ? d.at : Date.now()
      if (this.#owners.get(call.path) === call.id) this.#schedule(call.path)
      this.#persistSoon()
    }
    return { resync }
  }

  /** A call is over: saved (ok), refused or failed (failed), or cut with the text half-written (cut). */
  async end(id, how) {
    const call = this.#calls.get(id)
    if (!call) return
    this.#calls.delete(id)
    const { path } = call
    const owned = this.#owners.get(path) === id
    if (owned) {
      clearTimeout(this.#windows.get(path)?.timer)
      this.#windows.delete(path)
      const next = [...this.#calls.values()].filter(c => c.path === path).sort((a, b) => b.seq - a.seq)[0]
      if (next) this.#owners.set(path, next.id)
      else this.#owners.delete(path)
    }
    if (how === 'cut') {
      const entry = this.#entry(call)
      this.#partials.set(path, entry)
      await this.#fileOp(path, () => this.#writeFile(entry))
    } else if (how === 'ok') {
      this.#partials.delete(path)
      await this.#fileOp(path, () => rm(this.#file(path), { force: true }))
    } else {
      // A refused write leaves nothing of its own; an older cut of the same file stays as it was.
      const older = this.#partials.get(path)
      await this.#fileOp(path, () => (older ? this.#writeFile(older) : rm(this.#file(path), { force: true })))
    }
    if (owned) this.#hub.broadcast({ type: 'live-end', path, ok: how === 'ok' }, { viewsOnly: true })
    this.#onChange()
  }

  /** Nobody writes any more (a Claude that was closed or killed says nothing): each call is left as it was, cut. */
  async cutAll() {
    await Promise.all([...this.#calls.keys()].map(id => this.end(id, 'cut')))
  }

  /** The file was saved well: what was left half-written of it no longer matters. */
  async clearPartial(path) {
    const safe = this.#safePath(path)
    if (!safe) return
    const had = this.#partials.delete(safe)
    if (![...this.#calls.values()].some(c => c.path === safe)) await this.#fileOp(safe, () => rm(this.#file(safe), { force: true }))
    if (had) this.#onChange()
  }

  partials() {
    return [...this.#partials.values()].map(e => ({ path: e.path, size: utf8Length(e.text), at: e.at }))
  }

  active() {
    return [...this.#calls.values()].map(c => ({ path: c.path, kind: c.kind }))
  }

  /** The half-written text of a file; an edit is shown applied to the saved file when it still applies. */
  async readPartial(path) {
    const entry = this.#partials.get(this.#safePath(path) ?? '')
    if (!entry) return null
    if (entry.kind !== 'edit') return entry.text
    let saved = ''
    try { saved = await readFile(join(this.#root, entry.path), 'utf8') } catch {}
    return applyEdit(saved, entry.old ?? '', entry.text, entry.replaceAll === true) ?? entry.text
  }

  /** Stops the timers and writes what is still being written, so a server that stops mid-write loses nothing. */
  async close() {
    clearTimeout(this.#persistTimer)
    for (const w of this.#windows.values()) clearTimeout(w.timer)
    this.#windows.clear()
    await this.#persistActive()
  }

  // Leading and trailing edge per file: a frame at once, then at most one per window while it changes.
  #schedule(path) {
    const w = this.#windows.get(path)
    if (w) { w.dirty = true; return }
    this.#emit(path)
    const tick = () => {
      const now = this.#windows.get(path)
      if (!now) return
      if (!now.dirty) { this.#windows.delete(path); return }
      now.dirty = false
      this.#emit(path)
      now.timer = timer(tick, this.#throttleMs)
    }
    this.#windows.set(path, { dirty: false, timer: timer(tick, this.#throttleMs) })
  }

  #emit(path) {
    const call = this.#calls.get(this.#owners.get(path))
    if (!call) return
    const frame = buildLive({ kind: call.kind, path, text: call.text, base: call.base, old: call.old, replaceAll: call.replaceAll === true })
    if (!frame || frame.type === 'code') return // code has nothing to paint in a page: the panel shows it
    this.#hub.broadcast({ ...frame, type: 'live', kind: frame.type, path, at: call.at, lang: this.#lang() }, { viewsOnly: true })
  }

  #persistSoon() {
    if (this.#persistTimer) return
    this.#persistTimer = timer(() => {
      this.#persistTimer = null
      this.#persistActive()
    }, this.#persistMs)
  }

  async #persistActive() {
    const jobs = []
    for (const [path, id] of this.#owners) {
      const call = this.#calls.get(id)
      if (call) jobs.push(this.#fileOp(path, () => this.#writeFile(this.#entry(call))))
    }
    await Promise.all(jobs)
  }

  #entry({ path, kind, text, old, replaceAll, at }) {
    return { path, kind: kind === 'edit' ? 'edit' : 'write', text, ...(typeof old === 'string' ? { old } : {}), ...(replaceAll === true ? { replaceAll } : {}), at: Number(at) || Date.now() }
  }

  #file(path) {
    return join(this.#dir, `${encodeURIComponent(path)}.json`)
  }

  async #writeFile(entry) {
    await mkdir(this.#dir, { recursive: true })
    const file = this.#file(entry.path)
    const tmp = `${file}.${process.pid}.tmp`
    await writeFile(tmp, JSON.stringify(entry))
    await replaceFile(tmp, file)
  }

  // Disk operations on one file run one after another; a failure never breaks the chain.
  #fileOp(path, op) {
    const run = (this.#fileOps.get(path) ?? Promise.resolve()).then(op).catch(() => {})
    this.#fileOps.set(path, run)
    return run
  }

  #readSaved(path) {
    try { return readFileSync(join(this.#root, path), 'utf8') } catch { return '' }
  }

  // A project-relative path to a live file inside the root, written with '/'; anything else is null.
  #safePath(path) {
    if (typeof path !== 'string' || !path || path.includes('\0') || /^([/\\]|[a-zA-Z]:)/.test(path)) return null
    const abs = resolve(this.#root, path)
    if (abs === this.#root || !isInside(this.#root, abs)) return null
    const rel = abs.slice(this.#root.length + 1).split(sep).join('/')
    return liveKind(rel) ? rel : null
  }
}
