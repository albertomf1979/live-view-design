// The checkpoints at work: the copy, its capture once the page can be seen, and who hears of both. The store keeps
// and restores (checkpoints.mjs), the capturer looks at the page (capture.mjs); neither knows of the other.
const sleep = ms => new Promise(r => setTimeout(r, ms))

export function createHistory({ store, capturer, url, page, ready, busy, changed, restored, log = () => {}, readyMs = 20_000 }) {
  let closed = false
  let restoring = Promise.resolve()

  /** The capture of a checkpoint, kept only if the disk is still that checkpoint: Claude may be writing already. */
  async function shoot(id) {
    if (!capturer.available) return
    const until = Date.now() + readyMs
    while (!ready()) {
      if (closed || Date.now() > until) return
      await sleep(200)
    }
    const at = page()
    if (closed || !(await store.matches(id))) return
    const shot = await capturer.capture({ url: url() + at })
    if (closed || !shot || !(await store.matches(id))) return
    await store.attachShot(id, { ...shot, page: at })
    changed()
  }

  async function restore({ id, digest, folders }) {
    if (closed) return { ok: false, reason: 'failed', path: null, safety: null }
    if (busy()) return { ok: false, reason: 'working' }
    let done
    try {
      done = await store.restore(id, { digest, folders, page: page() })
    } catch (err) {
      log(`restore of ${id}: ${err?.stack ?? err}`)
      return { ok: false, reason: 'failed', path: null, safety: null } // what is there could not be saved: nothing was written
    }
    const files = done.ok ? [...done.back, ...done.recreated].sort() : (done.written ?? [])
    if (files.length) restored({ at: done.at, files })
    if (done.ok || done.safety) changed()
    return done
  }

  return {
    /** Answers as soon as the copy is made; the capture comes after, and is told by `changed`. */
    async make({ reason, summary }) {
      const made = await store.create({ reason, summary })
      if (made.created) {
        changed()
        shoot(made.id).catch(err => log(`capture of ${made.id}: ${err?.stack ?? err}`))
      }
      return made
    },

    /** Newest first, after what was asked before it: a checkpoint being made is in the list. */
    async list() {
      await store.settled()
      return store.list()
    },

    diff: id => store.diff(id, page()),

    shot: (id, kind) => store.shot(id, kind),

    /** Never throws: `{ ok: true, … }`, or why not. Claude hears of every file that did go back, also when not all did. */
    restore: asked => (restoring = restore(asked)),

    get tooBig() { return store.tooBig },
    get shots() { return capturer.available },

    /** What is under way ends first: a restore left halfway is half a site, and nobody would know. */
    async close() {
      closed = true
      await store.settled()
      await restoring
      await capturer.close()
    },
  }
}
