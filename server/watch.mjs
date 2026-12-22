// Watches a project for saved files (writes by Claude, by Bash or by the person), one debounced event per path.
import { watch } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

const MAX_FOLDERS = 5000 // the system gives each person a limited number of watches

const isIgnoredName = name => name === 'node_modules' || name.startsWith('.')
const ignored = rel => rel.split('/').some(isIgnoredName)

/**
 * Linux cannot watch a whole tree: Node does it with a watch for every file, node_modules included. Here, one for each
 * folder that counts. What a new folder already holds is told too: it was written before anybody was watching.
 */
function watchFolders(root, onEvent) {
  const watchers = new Map() // folder, relative to the root → its watcher
  let closed = false
  const drop = rel => {
    for (const [folder, watcher] of watchers) {
      if (folder !== rel && !folder.startsWith(`${rel}/`)) continue
      watcher.close()
      watchers.delete(folder)
    }
  }
  const add = async (rel, isNew) => {
    if (closed || watchers.has(rel) || watchers.size >= MAX_FOLDERS) return
    try {
      const watcher = watch(join(root, rel), (type, filename) => {
        if (!filename) return
        const path = rel ? `${rel}/${filename}` : String(filename)
        if (ignored(path)) return
        onEvent(path)
        if (type === 'rename') void changed(path)
      })
      watcher.on('error', () => {})
      watchers.set(rel, watcher)
    } catch { return }
    for (const entry of await readdir(join(root, rel), { withFileTypes: true }).catch(() => [])) {
      if (isIgnoredName(entry.name)) continue
      const path = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) await add(path, isNew)
      else if (isNew && !closed) onEvent(path)
    }
  }
  /** Something with this name came or went: a folder made again is another one, and its old watch hears nothing. */
  const changed = async path => {
    const info = await stat(join(root, path)).catch(() => null)
    if (closed) return
    drop(path)
    if (info?.isDirectory()) await add(path, true)
  }
  void add('', false)
  return { folders: () => [...watchers.keys()], close: () => { closed = true; for (const watcher of watchers.values()) watcher.close(); watchers.clear() } }
}

function watchTree(root, onEvent) {
  const watcher = watch(root, { recursive: true }, (_type, filename) => { if (filename) onEvent(String(filename).replace(/\\/g, '/')) })
  watcher.on('error', () => {})
  return { folders: () => [''], close: () => watcher.close() }
}

export function watchProject(root, onChange, { debounceMs = 100, byFolder = process.platform === 'linux' } = {}) {
  const timers = new Map()
  const watching = (byFolder ? watchFolders : watchTree)(root, rel => {
    if (ignored(rel)) return
    clearTimeout(timers.get(rel))
    timers.set(rel, setTimeout(async () => {
      timers.delete(rel)
      // macOS also reports folders (even the root itself) and the old name of a renamed file: only files that exist count.
      const info = await stat(join(root, rel)).catch(() => null)
      if (info?.isFile()) onChange(rel)
    }, debounceMs))
  })
  const stop = () => {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    watching.close()
  }
  stop.folders = watching.folders
  return stop
}
