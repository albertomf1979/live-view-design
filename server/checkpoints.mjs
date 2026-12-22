// Checkpoints of the project's code: each one lists every code file with the hash of its content, and each content
// is kept once. They live in Live View Design's own folder, never in the project's Git. The project is written only by
// restore(), only with the list the person confirmed, and it never deletes a file.
import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { CHECKPOINT_EXTENSIONS, SKIPPED_DIRS, isInside } from '../shared/rules.mjs'
import { replaceFile, writeJsonAtomic } from './home.mjs'
import { folderOf, markOf, projectOfPage, projectsIn } from './projects.mjs'

const MAX_FILE = 2 * 1024 * 1024
const LIMITS = { files: 5000, bytes: 100 * 1024 * 1024, entries: 50_000 }
const ID = /^\d{8}-\d{6}-[0-9a-f]{4}$/
const SHOTS = { full: 'webp', thumb: 'png' }
const MAX_CHANGED = 50 // how many changed paths a checkpoint names
const MAX_SUMMARY = 200

const sha256 = data => createHash('sha256').update(data).digest('hex')
const extension = name => name.slice(name.lastIndexOf('.')).toLowerCase()
const isCode = name => name.lastIndexOf('.') > 0 && CHECKPOINT_EXTENSIONS.includes(extension(name))
/** A path as the walk writes them: relative, no «..», nothing hidden. What a record edited by hand may not be. */
const isPlain = rel => typeof rel === 'string' && rel !== '' && !rel.includes('\\') && !rel.includes('\0') && rel.split('/').every(seg => seg && !seg.startsWith('.'))
/** A comparison as it is told outside: which folders are projects is only for the restore itself. */
const told = ({ projects, ...diff }) => diff
const sameFiles = (a, b) => a.size === b.size && [...a].every(([rel, hash]) => b.get(rel) === hash)

function idAt(ms) {
  const d = new Date(ms)
  const n = (v, width = 2) => String(v).padStart(width, '0')
  return `${n(d.getFullYear(), 4)}${n(d.getMonth() + 1)}${n(d.getDate())}-${n(d.getHours())}${n(d.getMinutes())}${n(d.getSeconds())}-${randomBytes(2).toString('hex')}`
}

export class CheckpointStore {
  #root
  #dir
  #now
  #max
  #maxBytes
  #limits
  #all = [] // oldest first: { id, at, reason, summary, changed, page, shot, files: Map(path → hash) }
  #queue = Promise.resolve()
  #left = null // the files as a restore left them: what a turn changes counts from there, until the next checkpoint
  #marks = new Map() // which folders look like a project, as the last walk saw them (projects.mjs)
  /** The last walk of the project passed the limits: no checkpoints here. */
  tooBig = false

  constructor({ root, dir, now = Date.now, max = 50, maxBytes = 500 * 1024 * 1024, limits = LIMITS }) {
    this.#root = root
    this.#dir = dir
    this.#now = now
    this.#max = Math.max(1, max)
    this.#maxBytes = maxBytes
    this.#limits = limits
  }

  /** What earlier servers left; a record that cannot be read is skipped. */
  load() {
    return this.#next(async () => {
      const found = []
      for (const name of await readdir(this.#dir).catch(() => [])) {
        const id = name.endsWith('.json') ? name.slice(0, -5) : ''
        if (!ID.test(id)) continue
        try {
          const rec = JSON.parse(await readFile(join(this.#dir, name), 'utf8'))
          if (rec.id !== id || !Number.isFinite(rec.at) || typeof rec.files !== 'object' || rec.files === null) continue
          found.push({ ...rec, changed: Array.isArray(rec.changed) ? rec.changed : [], files: new Map(Object.entries(rec.files)) })
        } catch {}
      }
      this.#all = found.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
    })
  }

  /** Resolves once everything asked so far is done. */
  settled() {
    return this.#next(() => {})
  }

  /** Newest first, without the lists of files. */
  list() {
    return this.#all.map(c => ({ id: c.id, at: c.at, reason: c.reason, summary: c.summary ?? null, files: c.files.size, changed: [...c.changed], page: c.page ?? null, shot: c.shot === true })).reverse()
  }

  create({ reason, summary = null }) {
    return this.#next(() => this.#create({ reason, summary }))
  }

  /**
   * What restoring would do, and the state of the disk it was worked out from; null when there is nothing to compare.
   * `page` is the one on screen: with several projects, `folder` is its own.
   */
  diff(id, page = '/') {
    return this.#next(async () => {
      const target = this.#find(id)
      const disk = target && (await this.#scan())
      return disk ? told(await this.#compare(target, disk, page)) : null
    })
  }

  /**
   * Writes back the files that changed and the ones that are gone; what is newer stays. `digest` is the disk the person
   * saw: if it is another now, or the folder holds several projects and none was chosen, nothing is written and the list
   * comes back to be confirmed again. What is there is saved first (`safety`).
   */
  restore(id, { digest, folders, page = '/' }) {
    return this.#next(async () => {
      const target = this.#find(id)
      const seen = target && (await this.#scan())
      if (!seen) return { ok: false, reason: 'gone' }
      const diff = await this.#compare(target, seen, page)
      if (diff.digest !== digest || (diff.folders && !Array.isArray(folders))) return { ok: false, reason: 'changed', diff: told(diff) }

      const before = await this.#create({ reason: 'before-restore', summary: null, keep: id, expect: seen })
      if (before.changed) return { ok: false, reason: 'changed', diff: told(await this.#compare(target, before.changed, page)) }
      if (!before.id) return { ok: false, reason: 'gone' } // nothing could be saved first, so nothing is written
      const safety = before.id
      const chosen = rel => !diff.folders || folders.includes(folderOf(rel, diff.projects))
      const back = diff.back.filter(chosen)
      const recreated = diff.recreated.filter(chosen)

      // Everything is checked and read before the first write: a restore that cannot finish does not begin.
      const contents = new Map()
      for (const rel of [...back, ...recreated]) {
        try {
          await this.#checkTarget(rel)
          const data = await readFile(join(this.#dir, 'objects', target.files.get(rel)))
          if (sha256(data) !== target.files.get(rel)) throw new Error('damaged content')
          contents.set(rel, data)
        } catch {
          return { ok: false, reason: 'failed', path: rel, safety }
        }
      }
      const left = new Map(seen)
      const written = []
      this.#left = left
      for (const [rel, data] of contents) {
        const file = join(this.#root, rel)
        try {
          await this.#checkTarget(rel)
          await mkdir(dirname(file), { recursive: true })
          await writeFile(file, data) // over the same file: it keeps its permissions, and who watches it sees a change
        } catch {
          return { ok: false, reason: 'failed', path: rel, safety, at: target.at, written }
        }
        left.set(rel, target.files.get(rel))
        written.push(rel)
      }
      return { ok: true, at: target.at, back, recreated, safety }
    })
  }

  /** Is the disk exactly this checkpoint? (A capture is only kept while it is.) */
  matches(id) {
    return this.#next(async () => {
      const target = this.#find(id)
      const disk = target && (await this.#scan())
      return Boolean(disk) && sameFiles(disk, target.files)
    })
  }

  attachShot(id, { full, thumb, page }) {
    return this.#next(async () => {
      const target = this.#find(id)
      if (!target) return
      const dir = join(this.#dir, 'shots')
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await writeFile(join(dir, `${id}.${SHOTS.full}`), full, { mode: 0o600 })
      await writeFile(join(dir, `${id}.${SHOTS.thumb}`), thumb, { mode: 0o600 })
      Object.assign(target, { shot: true, page })
      await this.#save(target)
    })
  }

  async shot(id, kind) {
    if (!this.#find(id)?.shot || !Object.hasOwn(SHOTS, kind)) return null
    return readFile(join(this.#dir, 'shots', `${id}.${SHOTS[kind]}`)).catch(() => null)
  }

  /** One operation at a time: a restore never meets a walk halfway. */
  #next(work) {
    const done = this.#queue.then(work)
    this.#queue = done.catch(() => {})
    return done
  }

  #find(id) {
    return (typeof id === 'string' && ID.test(id) && this.#all.find(c => c.id === id)) || null
  }

  /**
   * Every code file with its hash, or null when the folder passes the limits (it stops there). Links are never followed.
   * With `keep`, each new content goes to objects/ as it is read, so the list and what is kept cannot differ.
   */
  async #scan({ keep = false } = {}) {
    const files = new Map()
    const objects = join(this.#dir, 'objects')
    const kept = keep ? new Set(await readdir(objects).catch(() => [])) : null
    const queue = ['']
    const marks = new Map()
    let entries = 0
    let bytes = 0
    this.tooBig = false
    while (queue.length) {
      const dir = queue.shift()
      const inside = await readdir(join(this.#root, dir), { withFileTypes: true }).catch(() => [])
      marks.set(dir, markOf(inside.map(entry => entry.name)))
      for (const entry of inside) {
        if (++entries > this.#limits.entries) return (this.tooBig = true), null
        if (entry.name.startsWith('.')) continue
        const rel = dir ? `${dir}/${entry.name}` : entry.name
        if (entry.isDirectory()) {
          if (!SKIPPED_DIRS.includes(entry.name)) queue.push(rel)
          continue
        }
        if (!entry.isFile() || !isCode(entry.name)) continue
        try {
          const path = join(this.#root, rel)
          if ((await stat(path)).size > MAX_FILE) continue
          const data = await readFile(path)
          bytes += data.length
          if (files.size + 1 > this.#limits.files || bytes > this.#limits.bytes) return (this.tooBig = true), null
          const hash = sha256(data)
          if (kept && !kept.has(hash)) {
            await this.#writeObject(hash, data)
            kept.add(hash)
          }
          files.set(rel, hash)
        } catch (err) {
          // A file that went away, or that cannot be read, is not in the list; a disk that cannot keep one is an error.
          if (kept && err?.keeping) throw err
        }
      }
    }
    this.#marks = marks
    return new Map([...files].sort(([a], [b]) => (a < b ? -1 : 1)))
  }

  async #writeObject(hash, data) {
    const file = join(this.#dir, 'objects', hash)
    try {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      await writeFile(`${file}.tmp`, data, { mode: 0o600 })
      await replaceFile(`${file}.tmp`, file)
    } catch (err) {
      throw Object.assign(err, { keeping: true })
    }
  }

  async #create({ reason, summary, keep, expect }) {
    await mkdir(this.#dir, { recursive: true, mode: 0o700 })
    const files = await this.#scan({ keep: true })
    if (!files) return { tooBig: true }
    if (expect && !sameFiles(files, expect)) return { changed: files }
    const last = this.#all.at(-1)
    const from = this.#left ?? last?.files
    // After a restore the disk is not the last checkpoint, yet no turn has changed it: only the person saves it as it is,
    // and the next restore, or its undo would go back to before the first.
    const byItself = reason === 'turn' || reason === 'start'
    const same = last && (sameFiles(files, last.files) || (byItself && sameFiles(files, from)))
    if (same) return { id: last.id, at: last.at, created: false }
    const now = this.#now()
    const at = last?.at === now ? now + 1 : now
    const changed = from ? [...new Set([...files.keys(), ...from.keys()])].filter(rel => files.get(rel) !== from.get(rel)).sort().slice(0, MAX_CHANGED) : []
    const text = typeof summary === 'string' ? summary.replace(/\s+/g, ' ').trim().slice(0, MAX_SUMMARY) : ''
    const made = { id: idAt(at), at, reason, summary: text || null, changed, page: null, shot: false, files }
    await this.#save(made)
    this.#all.push(made)
    this.#left = null
    await this.#prune(keep)
    return { id: made.id, at, created: true }
  }

  #save(c) {
    return writeJsonAtomic(join(this.#dir, `${c.id}.json`), { ...c, files: Object.fromEntries(c.files) }, 0o600)
  }

  async #compare(target, disk, page) {
    const back = []
    const recreated = []
    const newer = [...disk.keys()].filter(rel => !target.files.has(rel))
    for (const [rel, hash] of target.files) {
      if (disk.has(rel)) {
        if (disk.get(rel) !== hash) back.push(rel)
      } else if (isPlain(rel) && (await this.#stands(rel))) newer.push(rel)
      else recreated.push(rel)
    }
    for (const paths of [back, recreated, newer]) paths.sort()
    const digest = sha256([...disk].map(([rel, hash]) => `${rel}\0${hash}`).join('\n'))
    const projects = this.#projects(target)
    const folders = projects && [...new Set([...back, ...recreated].map(rel => folderOf(rel, projects)))].sort()
    const seen = projects && projectOfPage(page, projects)
    return { back, recreated, newer, digest, folders, folder: folders?.includes(seen) ? seen : null, projects }
  }

  /** Something the walk leaves out is now in that place (a link, a folder, a file too large): it cannot be saved first, so it
   * stays. Reached through a link, it is not this project's, and the restore stops at it. */
  async #stands(rel) {
    try {
      await lstat(join(this.#root, rel))
      const parent = dirname(join(this.#root, rel))
      return isInside(await realpath(this.#root), await realpath(parent))
    } catch {
      return false
    }
  }

  /** Throws unless writing `rel` writes inside the project and over nothing but a plain file. */
  async #checkTarget(rel) {
    if (!isPlain(rel)) throw new Error('not a path of the project')
    const file = join(this.#root, rel)
    const now = await lstat(file).catch(() => null)
    if (now && !now.isFile()) throw new Error('not a file')
    let parent = dirname(file)
    let real = null
    while (real === null) {
      real = await realpath(parent).catch(() => null)
      // A link that leads nowhere is there too: mkdir would build the folder at its other end.
      if (real === null && (await lstat(parent).catch(() => null))) throw new Error('a broken link')
      if (real === null) parent = dirname(parent)
    }
    if (!isInside(await realpath(this.#root), real)) throw new Error('outside the project')
  }

  /** The projects of this folder when it holds several: those on the disk, and those only the checkpoint remembers. */
  #projects(target) {
    const marks = new Map(this.#marks)
    for (const rel of target.files.keys()) {
      const at = rel.lastIndexOf('/')
      const dir = at === -1 ? '' : rel.slice(0, at)
      marks.set(dir, Math.max(marks.get(dir) ?? 0, markOf([rel.slice(at + 1)])))
    }
    return projectsIn(marks)
  }

  /** The oldest go while there are too many or they take too much; never the newest, nor the one being restored. */
  async #prune(keep) {
    const objects = join(this.#dir, 'objects')
    const size = async file => (await stat(file).catch(() => null))?.size ?? 0
    const sizes = new Map()
    for (const hash of await readdir(objects).catch(() => [])) sizes.set(hash, await size(join(objects, hash)))
    const own = new Map()
    for (const c of this.#all) {
      const shots = c.shot ? await Promise.all(Object.values(SHOTS).map(ext => size(join(this.#dir, 'shots', `${c.id}.${ext}`)))) : []
      own.set(c.id, shots.reduce((a, b) => a + b, 0))
    }
    const used = () => new Set(this.#all.flatMap(c => [...c.files.values()]))
    const total = () => [...used()].reduce((sum, hash) => sum + (sizes.get(hash) ?? 0), 0) + this.#all.reduce((sum, c) => sum + own.get(c.id), 0)
    while (this.#all.length > this.#max || (this.#all.length > 1 && total() > this.#maxBytes)) {
      const oldest = this.#all.slice(0, -1).find(c => c.id !== keep)
      if (!oldest) break
      this.#all.splice(this.#all.indexOf(oldest), 1)
      await rm(join(this.#dir, `${oldest.id}.json`), { force: true })
      for (const ext of Object.values(SHOTS)) await rm(join(this.#dir, 'shots', `${oldest.id}.${ext}`), { force: true })
    }
    const still = used()
    for (const hash of sizes.keys()) if (!still.has(hash)) await rm(join(objects, hash), { force: true })
  }
}
