#!/usr/bin/env node
// A browser that only speaks the DevTools pipe (fd 3 in, fd 4 out), for capture.test.mjs. FAKE_BROWSER says how it behaves:
// ok | hang (never answers) | die (goes away at the first message) | mute (opens the page and never says it loaded).
import { appendFileSync, createReadStream, createWriteStream } from 'node:fs'

const mode = process.env.FAKE_BROWSER ?? 'ok'
appendFileSync(process.env.FAKE_BROWSER_LOG, `${process.pid}\n`)
const out = createWriteStream(null, { fd: 4 })
const say = msg => out.write(JSON.stringify(msg) + '\0')
const answers = {
  'Browser.getVersion': () => ({ userAgent: 'Fake/1' }),
  'Target.createTarget': () => ({ targetId: 't1' }),
  'Target.attachToTarget': () => ({ sessionId: 's1' }),
  'Page.captureScreenshot': ({ format }) => ({ data: Buffer.from(format).toString('base64') }),
  'Page.getLayoutMetrics': () => ({ cssContentSize: { width: 1440, height: 1200 } }),
  'Runtime.evaluate': () => ({ result: { value: 200 } }),
}
let buf = ''
createReadStream(null, { fd: 3, encoding: 'utf8' }).on('data', chunk => {
  buf += chunk
  for (let end; (end = buf.indexOf('\0')) >= 0; buf = buf.slice(end + 1)) {
    const msg = JSON.parse(buf.slice(0, end))
    if (mode === 'die') process.exit(1)
    if (mode === 'hang') continue
    say({ id: msg.id, result: answers[msg.method]?.(msg.params) ?? {} })
    if (msg.method === 'Page.navigate' && mode === 'ok') say({ method: 'Page.loadEventFired', sessionId: 's1' })
    if (msg.method === 'Browser.close') setTimeout(() => process.exit(0), 10)
  }
}).on('end', () => process.exit(0))
