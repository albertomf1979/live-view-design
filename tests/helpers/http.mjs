// Test helpers: raw HTTP requests (fetch would normalise "..", which the path-safety tests must send as is).
import http from 'node:http'

export function request(url, { method = 'GET', headers = {}, body } = {}) {
  const u = new URL(url)
  const rawPath = url.slice(url.indexOf('/', u.protocol.length + 2))
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, path: rawPath, method, headers: { host: `${u.hostname}:${u.port}`, ...headers }, agent: false }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => {
        const bytes = Buffer.concat(chunks)
        resolve({ status: res.statusCode, headers: res.headers, bytes, body: bytes.toString('utf8') })
      })
    })
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

export const get = (url, headers) => request(url, { headers })
export const getBytes = async url => (await request(url)).bytes
export const post = (url, body, headers = {}) => request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) })
export async function getJson(url, headers) { return JSON.parse((await get(url, headers)).body) }

export async function waitFor(check, timeoutMs = 3000, stepMs = 25) {
  const end = Date.now() + timeoutMs
  for (;;) {
    try { if (await check()) return } catch {}
    if (Date.now() > end) throw new Error('waitFor timed out')
    await new Promise(r => setTimeout(r, stepMs))
  }
}

export const PNG_BYTES = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex')
