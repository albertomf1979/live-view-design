// Speaks the DevTools Protocol with a browser through a pipe (--remote-debugging-pipe): no debugging port is
// opened, and no WebSocket is needed. Messages are JSON, each ended by a NUL byte.
import { spawn } from 'node:child_process'

/** Starts the browser. `send` rejects on an error answer and once the browser is gone; `close` waits until it is. */
export function launchBrowser({ path, args = [], profileDir }) {
  return new Promise((resolve, reject) => {
    const child = spawn(path, ['--remote-debugging-pipe', `--user-data-dir=${profileDir}`, ...args], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true })
    const [, , , toBrowser, fromBrowser] = child.stdio
    const pending = new Map()
    const listeners = new Set()
    let id = 0
    let buf = ''
    let gone = false

    const exited = new Promise(done => {
      const end = () => {
        gone = true
        for (const { reject: fail } of pending.values()) fail(new Error('the browser is gone'))
        pending.clear()
        done()
      }
      child.once('exit', end)
      child.once('error', err => { end(); reject(err) })
    })
    // A browser that dies breaks its pipes: that is told by `exited`, not by an unhandled error.
    toBrowser.on('error', () => {})
    fromBrowser.on('error', () => {})

    fromBrowser.setEncoding('utf8')
    fromBrowser.on('data', chunk => {
      buf += chunk
      for (let end; (end = buf.indexOf('\0')) >= 0; buf = buf.slice(end + 1)) {
        const msg = JSON.parse(buf.slice(0, end))
        const call = msg.id && pending.get(msg.id)
        if (!call) {
          for (const fn of listeners) fn(msg)
          continue
        }
        pending.delete(msg.id)
        if (msg.error) call.reject(new Error(msg.error.message))
        else call.resolve(msg.result ?? {})
      }
    })

    const send = (method, params = {}, sessionId) =>
      new Promise((ok, fail) => {
        if (gone) return fail(new Error('the browser is gone'))
        pending.set(++id, { resolve: ok, reject: fail })
        toBrowser.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0')
      })

    let closing = null
    const close = () =>
      (closing ??= (async () => {
        if (gone) return
        send('Browser.close').catch(() => {})
        const kill = setTimeout(() => child.kill('SIGKILL'), 1000)
        await exited
        clearTimeout(kill)
      })())

    child.once('spawn', () => resolve({ send, on: fn => (listeners.add(fn), () => listeners.delete(fn)), close, exited }))
  })
}
