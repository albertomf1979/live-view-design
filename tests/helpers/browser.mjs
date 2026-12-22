// A real browser for the tests of what is seen (pick, console): the one the captures use, spoken to through its pipe. Only
// the tests that ask for it open one (setup.mjs).
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findBrowser } from '../../server/capture.mjs'
import { launchBrowser } from '../../server/cdp.mjs'

// Over process.env, not a copy of it: on Windows only the real one finds a name written in another case (ProgramFiles).
export const REAL = findBrowser({ env: Object.create(process.env, { LVD_BROWSER: { value: process.env.LVD_BROWSER === 'none' ? '' : process.env.LVD_BROWSER } }) })
export const real = { skip: REAL ? false : 'no browser on this machine' }

const KEYS = {
  Enter: { code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }, Escape: { code: 'Escape', windowsVirtualKeyCode: 27 }, Tab: { code: 'Tab', windowsVirtualKeyCode: 9 }, ' ': { code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  ArrowUp: { code: 'ArrowUp', windowsVirtualKeyCode: 38 }, ArrowDown: { code: 'ArrowDown', windowsVirtualKeyCode: 40 }, ArrowLeft: { code: 'ArrowLeft', windowsVirtualKeyCode: 37 }, ArrowRight: { code: 'ArrowRight', windowsVirtualKeyCode: 39 },
}

export async function openBrowser() {
  const profileDir = await mkdtemp(join(tmpdir(), 'lvd-browser-'))
  const browser = await launchBrowser({ path: REAL, args: ['--headless=new', '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--hide-scrollbars', 'about:blank'], profileDir })

  /** A tab. What it is asked in a frame goes by a part of the frame's address: `page.eval('1', '/__lvd/box')`. */
  async function open(url, { width = 1440, height = 900, touch = false } = {}) {
    // What a tab keeps is its own: two tests whose servers got the same port would share the console's key.
    const { browserContextId } = await browser.send('Target.createBrowserContext')
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId })
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true })
    const send = (method, params) => browser.send(method, params, sessionId)
    const contexts = new Map() // id → frame id, of the pages' own worlds
    const errors = []
    browser.on(msg => {
      if (msg.sessionId !== sessionId) return
      const p = msg.params
      if (msg.method === 'Runtime.executionContextCreated' && p.context.auxData?.isDefault) contexts.set(p.context.id, p.context.auxData.frameId)
      else if (msg.method === 'Runtime.executionContextDestroyed') contexts.delete(p.executionContextId)
      else if (msg.method === 'Runtime.executionContextsCleared') contexts.clear()
      else if (msg.method === 'Runtime.exceptionThrown') errors.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text)
    })
    await send('Page.enable')
    await send('Runtime.enable')

    async function contextOf(part) {
      const { frameTree } = await send('Page.getFrameTree')
      const all = node => [node.frame, ...(node.childFrames ?? []).flatMap(all)]
      const frame = part ? all(frameTree).find(f => f.url.includes(part)) : frameTree.frame
      return [...contexts].findLast(([, id]) => id === frame?.id)?.[0]
    }
    const page = {
      errors,
      send,
      async eval(expression, part, tries = 20) {
        const contextId = await contextOf(part)
        if (!contextId) throw new Error(`no frame ${part ?? ''}`)
        const answer = await send('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true }).catch(err => err)
        if (/Cannot find context/.test(answer.message) && tries > 0) { // the page was loading again: nothing ran
          await new Promise(r => setTimeout(r, 25))
          return page.eval(expression, part, tries - 1)
        }
        if (answer instanceof Error) throw answer
        const { result, exceptionDetails } = answer
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
        return result.value
      },
      /** Until the expression is true, or fails saying what it was waiting for. */
      async until(expression, part, ms = 5000) {
        const end = Date.now() + ms
        let last
        while (Date.now() < end) {
          last = await page.eval(expression, part).catch(err => err)
          if (last && !(last instanceof Error)) return last
          await new Promise(r => setTimeout(r, 25))
        }
        throw new Error(`waited for ${expression}: ${last}`)
      },
      async goto(to) {
        await send('Page.navigate', { url: to })
        await page.until(`document.readyState === 'complete' && location.href !== 'about:blank'`)
      },
      size: (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: touch }),
      move: (x, y) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }),
      async click(x, y) {
        await page.move(x, y)
        for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
      },
      /** A finger that touches and lets go; `slips` is how far it moves meanwhile, as fingers do. */
      async tap(x, y, slips = 0) {
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
        if (slips) await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + slips, y }] })
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      },
      /** A finger that touches here and lets go there. */
      async drag([x, y], [toX, toY]) {
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
        for (let i = 1; i <= 8; i++) {
          await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + ((toX - x) * i) / 8, y: y + ((toY - y) * i) / 8 }] })
          await new Promise(r => setTimeout(r, 16))
        }
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      },
      /** A key, as a person presses it. Modifiers: 1 alt, 2 ctrl, 4 meta, 8 shift. */
      async key(key, modifiers = 0) {
        const { text, ...rest } = KEYS[key]
        await send('Input.dispatchKeyEvent', { type: text && !modifiers ? 'keyDown' : 'rawKeyDown', key, modifiers, ...rest, ...(text && !modifiers ? { text } : {}) })
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key, modifiers, ...rest })
      },
      type: text => send('Input.insertText', { text }),
      async shot(file) {
        const { data } = await send('Page.captureScreenshot', { format: 'png' })
        await writeFile(file, Buffer.from(data, 'base64'))
      },
      close: () => browser.send('Target.disposeBrowserContext', { browserContextId }),
    }
    if (touch) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await page.size(width, height)
    await page.goto(url)
    return page
  }

  return {
    open,
    async close() {
      await browser.close()
      await rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    },
  }
}
