// Captures of the page for the checkpoints: a browser the person already has (Chrome, Edge, Brave or Chromium), with no
// window, opened when a capture is due and closed after a while without one. Never throws: no browser, no capture.
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, posix, win32 } from 'node:path'
import { SHOT_AGENT } from '../shared/rules.mjs'
import { launchBrowser } from './cdp.mjs'

const ARGS = [
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--mute-audio', '--disable-extensions', '--disable-sync',
  '--disable-background-networking', '--disable-component-update',
  '--password-store=basic', '--use-mock-keychain', // a new profile never asks for the person's keychain
  'about:blank',
]
const VIEWPORT = 900 // the window's height, and each step down the page
const MAX_HEIGHT = 6000
const THUMB_WIDTH = 360
const sleep = ms => new Promise(r => setTimeout(r, ms))

const MAC = ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium']
const LINUX = ['google-chrome-stable', 'google-chrome', 'microsoft-edge-stable', 'microsoft-edge', 'brave-browser', 'brave', 'chromium', 'chromium-browser']
const WINDOWS = [['Google', 'Chrome', 'chrome.exe'], ['Microsoft', 'Edge', 'msedge.exe'], ['BraveSoftware', 'Brave-Browser', 'brave.exe'], ['Chromium', '', 'chrome.exe']]

/** The browser that will make the captures: LVD_BROWSER if it is set (one that is not there means none), else the first found. */
export function findBrowser({ platform = process.platform, env = process.env, exists = existsSync } = {}) {
  if (env.LVD_BROWSER) return exists(env.LVD_BROWSER) ? env.LVD_BROWSER : null
  let places
  if (platform === 'darwin') {
    places = MAC.flatMap(name => ['/Applications', env.HOME && posix.join(env.HOME, 'Applications')].filter(Boolean).map(dir => `${dir}/${name}.app/Contents/MacOS/${name}`))
  } else if (platform === 'win32') {
    const dirs = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean)
    places = WINDOWS.flatMap(([maker, name, file]) => dirs.map(dir => win32.join(dir, maker, name, 'Application', file)))
  } else {
    const dirs = (env.PATH ?? '').split(':').filter(Boolean)
    places = LINUX.flatMap(name => dirs.map(dir => posix.join(dir, name)))
  }
  return places.find(path => exists(path)) ?? null
}

export function createCapturer({ browser, profileDir, idleMs = 30_000, timeoutMs = 15_000, settleMs = 300, log = () => {} }) {
  let running = null // Promise<{ chrome, profile }>
  let idle = null
  let queue = Promise.resolve()
  let closed = false

  async function start() {
    await rm(profileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {}) // what a killed server left
    await mkdir(profileDir, { recursive: true, mode: 0o700 })
    const profile = await mkdtemp(join(profileDir, 'p-'))
    const chrome = await launchBrowser({ path: browser, args: ARGS, profileDir: profile })
    return { chrome, profile }
  }

  async function stop() {
    clearTimeout(idle)
    const was = running
    running = null
    const it = await was?.catch(() => null)
    if (!it) return
    await it.chrome.close()
    // Its helpers may still be writing as they go.
    await rm(it.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
  }

  async function shoot({ url, width }) {
    running ??= start()
    const { chrome } = await running
    const { userAgent } = await chrome.send('Browser.getVersion')
    const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true })
    const send = (method, params) => chrome.send(method, params, sessionId)
    const run = async expression => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value
    let off = () => {}
    try {
      const loaded = new Promise(resolve => {
        off = chrome.on(msg => {
          if (msg.sessionId !== sessionId) return
          if (msg.method === 'Page.loadEventFired') resolve()
          if (msg.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {})
        })
      })
      await send('Page.enable')
      await send('Emulation.setUserAgentOverride', { userAgent: `${userAgent} ${SHOT_AGENT}` }) // the server tells it from a view
      await send('Emulation.setDeviceMetricsOverride', { width, height: VIEWPORT, deviceScaleFactor: 1, mobile: false })
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
      const { errorText } = await send('Page.navigate', { url })
      if (errorText) throw new Error(errorText)
      await loaded
      const status = await run("performance.getEntriesByType('navigation')[0]?.responseStatus ?? 0")
      if (status >= 400) throw new Error(`the page answered ${status}`)
      await run('document.fonts.ready.then(() => 0)')
      await sleep(settleMs)
      const thumb = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height: width * 0.625, scale: THUMB_WIDTH / width } })
      // Down the page and back up, so what appears on scroll, or loads then, is there.
      await run(`(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms))
        const height = () => Math.min(${MAX_HEIGHT}, document.documentElement.scrollHeight)
        for (let y = ${VIEWPORT}; y < height(); y += ${VIEWPORT}) { scrollTo({ top: y, behavior: 'instant' }); await wait(60) }
        scrollTo({ top: height(), behavior: 'instant' }); await wait(60)
        await Promise.race([wait(1500), Promise.all([...document.images].filter(i => !i.complete).map(i => new Promise(r => { i.onload = i.onerror = r })))])
        scrollTo({ top: 0, behavior: 'instant' }); await wait(${settleMs})
      })()`)
      const { cssContentSize } = await send('Page.getLayoutMetrics')
      const height = Math.min(MAX_HEIGHT, Math.max(VIEWPORT, Math.ceil(cssContentSize.height)))
      const full = await send('Page.captureScreenshot', { format: 'webp', quality: 85, captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } })
      return { full: Buffer.from(full.data, 'base64'), thumb: Buffer.from(thumb.data, 'base64') }
    } finally {
      off()
      chrome.send('Target.closeTarget', { targetId }).catch(() => {})
    }
  }

  /** One capture, in time or not at all. One that does not finish takes its browser with it: the next starts another. */
  async function one(wanted) {
    if (closed) return null
    clearTimeout(idle)
    let timer
    const shot = shoot(wanted)
    shot.catch(() => {})
    try {
      return await Promise.race([shot, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no capture in ${timeoutMs} ms`)), timeoutMs) })])
    } catch (err) {
      log(`capture of ${wanted.url} failed: ${err?.message ?? err}`)
      if (!/the page answered|^net::/.test(String(err?.message))) await stop()
      return null
    } finally {
      clearTimeout(timer)
      if (running) {
        idle = setTimeout(stop, idleMs)
        idle.unref()
      }
    }
  }

  return {
    available: Boolean(browser),
    capture({ url, width = 1440 }) {
      if (!browser) return Promise.resolve(null)
      const done = queue.then(() => one({ url, width }))
      queue = done.catch(() => {})
      return done
    },
    async close() {
      closed = true
      await stop()
    },
  }
}
