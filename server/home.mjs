// Layout of ~/.live-view-design and small file helpers shared by the launcher and the server.
import { mkdir, readFile, writeFile, rename, open, unlink, link, readdir, stat } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { projectDir } from '../shared/rules.mjs'

export function paths(home, id) {
  const dir = projectDir(home, id)
  return {
    dir,
    project: `${dir}/project.json`,
    server: `${dir}/server.json`,
    session: `${dir}/session.json`,
    lock: `${dir}/instance.lock`,
    log: `${home}/logs/${id}.log`,
  }
}

/** The parsed JSON, or null when the file is missing or not valid JSON. Never throws. */
export async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}

const HELD = ['EPERM', 'EACCES', 'EBUSY']

/** Puts a finished file in the place of another. Windows refuses while somebody reads the old one: it is tried again for a moment. */
export async function replaceFile(from, to, { rename: move = rename, forMs = process.platform === 'win32' ? 2000 : 0 } = {}) {
  for (const end = Date.now() + forMs; ;) {
    try {
      return await move(from, to)
    } catch (err) {
      if (!HELD.includes(err.code) || Date.now() >= end) throw err
      await new Promise(done => setTimeout(done, 5 + Math.random() * 10))
    }
  }
}

/** Write through a temporary file and rename, so readers never see half a file. */
export async function writeJsonAtomic(file, value, mode) {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', mode === undefined ? undefined : { mode })
  await replaceFile(tmp, file)
}

/** Listen on 127.0.0.1 at the preferred port, or the next free one; resolves the port taken. */
export async function listenOnStablePort(server, preferred, { address = '127.0.0.1', tries = 20 } = {}) {
  for (let port = preferred; port < preferred + tries; port++) {
    const ok = await new Promise((resolve, reject) => {
      const onError = err => {
        server.off('listening', onListening)
        if (err.code === 'EADDRINUSE') resolve(false)
        else reject(err)
      }
      const onListening = () => {
        server.off('error', onError)
        resolve(true)
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(port, address)
    })
    if (ok) return port
  }
  throw new Error(`no free port in ${preferred}-${preferred + tries - 1}`)
}

export function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM'
  }
}

/** Create `file` holding `content`, atomically: it never exists empty. False when it already exists. */
async function createExclusive(file, content) {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}`
  await writeFile(tmp, content)
  try {
    await link(tmp, file) // fails with EEXIST if the lock exists; the lock appears with its content already in it
    return true
  } catch (err) {
    if (err.code === 'EEXIST') return false
    if (!['EPERM', 'ENOTSUP', 'ENOSYS', 'EXDEV'].includes(err.code)) throw err
    // File systems without hard links: exclusive create (with a short window where the file is empty).
    try {
      const handle = await open(file, 'wx')
      await handle.writeFile(content)
      await handle.close()
      return true
    } catch (e) {
      if (e.code === 'EEXIST' || (process.platform === 'win32' && HELD.includes(e.code))) return false // there, or just going away
      throw e
    }
  } finally {
    await unlink(tmp).catch(() => {})
  }
}

async function sweepTombstones(file, olderThanMs) {
  const dir = dirname(file)
  const prefix = `${basename(file)}.dead-`
  for (const name of await readdir(dir).catch(() => [])) {
    if (!name.startsWith(prefix)) continue
    const info = await stat(join(dir, name)).catch(() => null)
    if (info && Date.now() - info.mtimeMs > olderThanMs) await unlink(join(dir, name)).catch(() => {})
  }
}

async function holdsLock(file, owner, graceMs, ownerServes) {
  const info = await stat(file).catch(() => null)
  if (!info || Date.now() - info.mtimeMs < graceMs) return true // the owner may still be starting
  return ownerServes(owner)
}

/**
 * One server per project: a lock file holding the owner's pid, created atomically.
 * A dead owner's lock may be replaced only by the process that first creates its tombstone (`<lock>.dead-<pid>`),
 * which only one process can do: a racer that read the same dead pid late finds the tombstone and steps back,
 * instead of deleting the lock the winner has just written. Tombstones are swept once they are old.
 */
export async function acquireInstanceLock(file, { tombstoneMs = 60_000, graceMs = 30_000, ownerServes = async () => true } = {}) {
  await mkdir(dirname(file), { recursive: true })
  const mine = String(process.pid)
  for (let attempt = 0; attempt < 4; attempt++) {
    if (await createExclusive(file, mine)) {
      await sweepTombstones(file, tombstoneMs)
      return true
    }
    const text = await readFile(file, 'utf8').catch(() => null)
    if (text === null) continue // removed meanwhile: try again
    const owner = Number.parseInt(text, 10)
    // A live pid is not proof: after a crash and a reboot it may belong to another program. Past a start-up grace,
    // the owner must also be serving (ownerServes); otherwise its lock is treated as a dead one.
    if (isAlive(owner) && (await holdsLock(file, owner, graceMs, ownerServes))) return false
    const tombstone = `${file}.dead-${Number.isInteger(owner) && owner > 0 ? owner : 'unknown'}`
    if (!(await createExclusive(tombstone, mine))) {
      const info = await stat(tombstone).catch(() => null)
      if (info && Date.now() - info.mtimeMs < tombstoneMs) return false // someone else is taking over
      await unlink(tombstone).catch(() => {}) // a leftover from long ago (a crash mid-takeover, or a reused pid)
      continue
    }
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}`
    await writeFile(tmp, mine)
    await replaceFile(tmp, file) // atomic replace of the dead owner's lock
    return true
  }
  return false
}
