// Minimal Server-Sent Events client for tests.
import http from 'node:http'

export function sse(url, headers = {}) {
  const queue = []
  const waiters = []
  let buffer = ''
  let req
  const ready = new Promise((resolve, reject) => {
    req = http.get(url, { agent: false, headers }, res => {
      res.setEncoding('utf8')
      res.on('data', chunk => {
        buffer += chunk
        let i
        while ((i = buffer.indexOf('\n\n')) !== -1) {
          const block = buffer.slice(0, i)
          buffer = buffer.slice(i + 2)
          const data = block.split('\n').filter(l => l.startsWith('data: ')).map(l => l.slice(6)).join('\n')
          if (!data) continue
          const event = JSON.parse(data)
          const w = waiters.findIndex(x => !x.type || x.type === event.type)
          if (w !== -1) waiters.splice(w, 1)[0].resolve(event)
          else queue.push(event)
        }
      })
      resolve()
    })
    req.on('error', reject)
  })
  const take = type => {
    const i = queue.findIndex(e => !type || e.type === type)
    if (i !== -1) return Promise.resolve(queue.splice(i, 1)[0])
    return new Promise((resolve, reject) => {
      const w = { type, resolve }
      waiters.push(w)
      setTimeout(() => reject(new Error(`no ${type ?? ''} event in time`)), 3000).unref()
    })
  }
  return { ready, next: () => take(), nextOfType: type => take(type), close: () => req.destroy() }
}
