// Pointing at an element of the page and commenting on it. While it lasts the page
// hears nothing: its links, menus and shortcuts stay as they were. What is drawn here lives in a node of its own, with its
// own styles, over everything the page has; the comment itself is written in the console's box, which the page cannot read.
import { openBox } from '/__lvd/box-frame.mjs'
import { isTap, nameOf, nextFrames, pickHint, probableFile, selectorFor, step, visibleText } from '/__lvd/pick-logic.mjs'
import { t } from '/__lvd/shared/strings.mjs'

const HELD = [
  ...['down', 'up', 'move', 'over', 'out', 'enter', 'leave'].flatMap(what => [`pointer${what}`, `mouse${what}`]),
  'pointercancel', 'click', 'dblclick', 'auxclick', 'contextmenu', 'dragstart', 'keydown', 'keypress', 'keyup', 'submit',
]
const TOUCHES = ['touchstart', 'touchmove', 'touchend', 'touchcancel'] // kept from the page, never cancelled: with them the browser moves it
const STILL_MS = 100 // a page that a finger threw is still going if it moved this long ago
const HIDDEN = 'lvd-corner' // the button stays hidden as long as the tab
const COMMENTING = 'lvd-commenting' // the element being commented on, to go on after a reload
const REFOCUS = 'lvd-refocus' // a reload that waited for the comment: the keyboard goes on from the button
const AFTER_ESC_MS = 1000
const NEXT_ANSWERS_MS = 800

// Not a <style>, which a page's policy may forbid. `!important` on the host: a page may style every div it has.
const LOOK = `
  :host { all: initial !important; position: fixed !important; inset: 0 !important; width: auto !important; height: auto !important; margin: 0 !important; padding: 0 !important; border: 0 !important;
          background: none !important; overflow: visible !important; pointer-events: none !important; z-index: 2147483647 !important; display: block !important; color-scheme: light !important; }
  * { box-sizing: border-box; font: 600 15px/1.45 "Avenir Next", "Segoe UI Variable Text", "Segoe UI", "Noto Sans", system-ui, sans-serif; color: #16202a; }
  [hidden] { display: none !important; }
  .mark { position: fixed; outline: calc(3px * var(--u)) solid #b3123b; box-shadow: 0 0 0 calc(5px * var(--u)) #fff; }
  .mark.cover { pointer-events: auto; } /* over a frame of the page, which would keep the mouse */
  .name { position: fixed; padding: calc(2px * var(--u)) calc(8px * var(--u)); background: #b3123b; color: #fff; font-size: calc(13px * var(--u)); line-height: 1.4; white-space: pre; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
  .corner { position: fixed; right: 16px; bottom: 16px; display: inline-flex; background: #fff; border: 1px solid #697783; border-radius: 8px; box-shadow: 0 2px 10px rgb(22 32 42 / .2); pointer-events: auto; }
  button { display: inline-flex; align-items: center; gap: 8px; min-height: 40px; padding: 8px 14px; border: 0; border-radius: 7px; background: #fff; cursor: pointer; }
  .hide { padding: 8px 12px; border-left: 1px solid #c2ccd4; border-radius: 0 7px 7px 0; }
  .go { border-radius: 7px 0 0 7px; }
  button:hover { background: #e3e9ed; }
  button:focus-visible { outline: 3px solid #1b3a57; outline-offset: -4px; }
  .bar { position: fixed; right: 16px; bottom: 16px; display: flex; align-items: center; gap: 12px; max-width: calc(100vw - 32px); padding: 6px 6px 6px 14px; border-radius: 8px; background: #1b3a57; }
  .hint { margin: 0; color: #fff; line-height: 1.3; }
  .leave { flex: none; pointer-events: auto; }
  .leave:focus-visible { outline-color: #fff; outline-offset: 2px; }
  .box, .notice { position: fixed; background: #fff; border: 1px solid #697783; border-radius: 8px; box-shadow: 0 8px 28px rgb(22 32 42 / .28); pointer-events: auto; }
  .notice { right: 16px; bottom: 16px; width: min(320px, calc(100vw - 32px)); padding: 14px; }
  .notice p { margin: 0 0 10px; font-weight: 400; }
  .notice button { border: 1px solid #697783; border-radius: 6px; min-height: 36px; }
  @media (max-width: 520px) { .corner, .bar, .notice { right: 8px; bottom: 8px; } .bar { max-width: calc(100vw - 16px); } }
  @media (pointer: coarse) { button, .notice button { min-width: 44px; min-height: 44px; justify-content: center; } }
  @media print { :host { display: none !important; } }
`
const MARKUP = `
  <div class="mark" hidden></div><div class="name" role="status" hidden></div>
  <div class="bar" hidden><p class="hint" role="status"></p><button type="button" class="leave"><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M2 2l8 8M10 2l-8 8"/></svg><span></span></button></div>
  <div class="corner" hidden>
    <button type="button" class="go"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M1 5V1h4M11 1h4v4M1 11v4h4"/><path d="M8 7l7 3-3 1.2L10.7 14z" fill="currentColor" stroke-linejoin="round"/></svg><span></span></button>
    <button type="button" class="hide"><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M2 2l8 8M10 2l-8 8"/></svg></button>
  </div>`

const session = {
  get(key) { try { return sessionStorage.getItem(key) } catch { return null } },
  set(key, value) { try { value === null ? sessionStorage.removeItem(key) : sessionStorage.setItem(key, value) } catch {} },
}

let host = null

/** The node everything is drawn in: over the page and, when the page has a dialog open, inside it (outside, nothing works). */
function ui() {
  if (!host) {
    host = document.createElement('div')
    host.setAttribute('data-lvd', 'pick')
    host.popover = 'manual'
    const root = host.attachShadow({ mode: 'open' })
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(LOOK)
    root.adoptedStyleSheets = [sheet]
    root.innerHTML = MARKUP
    // A click on the button is not a click on the page: an open menu of the page stays open.
    for (const type of [...HELD, ...TOUCHES]) host.addEventListener(type, event => event.stopPropagation(), { passive: TOUCHES.includes(type) })
  }
  const home = [...document.querySelectorAll('dialog[open]')].findLast(d => d.matches(':modal')) ?? document.documentElement
  if (host.parentNode !== home) home.append(host)
  if (!host.matches(':popover-open')) host.showPopover?.()
  return host.shadowRoot
}
const part = selector => ui().querySelector(selector)

let mode = 'static'

const viteStyles = () => [...document.querySelectorAll('style[data-vite-dev-id]')].map(style => ({ id: style.getAttribute('data-vite-dev-id'), css: style.textContent }))

/** Next.js knows which file each piece of its code came from. If it does not say soon, the comment goes without it. */
async function fileInNext(frames) {
  try {
    const res = await fetch('/__nextjs_original-stack-frames', {
      method: 'POST', signal: AbortSignal.timeout(NEXT_ANSWERS_MS),
      body: JSON.stringify({ frames, isServer: false, isEdgeServer: false, isAppDirectory: true }),
    })
    const own = (await res.json()).map(said => said.value?.originalStackFrame).find(at => at?.file && !at.ignored && !at.file.includes('node_modules'))
    return own?.file
  } catch {}
}

function describe(el) {
  const { left, top, width, height } = el.getBoundingClientRect()
  return {
    url: location.origin + location.pathname, viewport: innerWidth, selector: selectorFor(el), tag: el.tagName.toLowerCase(), text: visibleText(el),
    width: Math.round(width), height: Math.round(height), x: Math.round(left + scrollX), y: Math.round(top + scrollY),
    file: probableFile(el, { mode, path: location.pathname, styles: viteStyles() }) ?? undefined,
  }
}

const rectOf = el => { const { left, top, width, height } = el.getBoundingClientRect(); return { left, top, width, height } }

/** What is under the mouse, of the page: a whole drawing rather than one of its strokes. */
function under(x, y) {
  const el = document.elementsFromPoint(x, y).find(node => !node.closest('[data-lvd]'))
  if (!el || el === document.documentElement) return document.body
  let svg = el.closest('svg')
  while (svg?.parentElement?.closest('svg')) svg = svg.parentElement.closest('svg')
  return svg ?? el
}

/**
 * Follows the mouse or the arrows until one is chosen, or a finger touches one, and goes on holding the page and marking it until it is told to stop.
 * `chosen` starts with one already chosen, by its selector. `onEnd` when the person leaves with Esc.
 */
export function startPicking({ onPick, onEnd, scale = 1, chosen = null }) {
  const mark = part('.mark')
  const name = part('.name')
  for (const node of [mark, name]) node.style.setProperty('--u', String(1 / scale))
  let current = null
  let last = null // where the mouse was: a page that moves under it is not the person moving it
  let byKey = false
  let byFinger = false
  let down = null // where the finger that may choose touched, on the screen
  let wasThrown = false // the last finger moved the page, which may still be going by itself
  let movedAt = 0
  let frame = 0

  let isOver = false
  let around = [] // what holds the current one, from the inside out
  function show(el) {
    current = el
    around = []
    for (let node = el.parentElement; node; node = node.parentElement) around.push(node)
  }
  function draw() {
    // Claude may rewrite the page meanwhile: the one chosen is looked for again, and otherwise what held it stays marked.
    if (current && !current.isConnected) current = chosen ? null : (around.find(node => node.isConnected) ?? null)
    if (chosen && !current) current = document.querySelector(chosen)
    mark.hidden = name.hidden = !current
    if (current) {
      const { left, top, width, height } = current.getBoundingClientRect()
      Object.assign(mark.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` })
      mark.classList.toggle('cover', /^(IFRAME|OBJECT|EMBED)$/.test(current.tagName))
      const says = `${nameOf(current)}  ${Math.round(width)} × ${Math.round(height)}`
      if (name.textContent !== says) name.textContent = says
      const room = name.offsetHeight + 5 / scale
      const y = top >= room ? top - room : top + height + room <= innerHeight ? top + height + 5 / scale : Math.max(8, top)
      Object.assign(name.style, { left: `${Math.max(0, Math.min(left, innerWidth - name.offsetWidth))}px`, top: `${y}px` })
    }
    frame = requestAnimationFrame(draw)
  }

  function choose(el) {
    if (chosen || !el) return
    show(el)
    const element = describe(el)
    chosen = element.selector
    const frames = element.file ? [] : nextFrames(el, about.root)
    if (!frames.length) return onPick(element, rectOf(el))
    void fileInNext(frames).then(file => { if (!isOver) onPick({ ...element, file }, rectOf(el)) })
  }

  /** A finger chooses where it touches; one that moves, moves the page, and one that stops it as it goes by only stops it. */
  function touch(event) {
    const at = { x: event.clientX * scale, y: event.clientY * scale }
    if (event.type === 'pointerdown') {
      down = event.isPrimary && !(wasThrown && event.timeStamp - movedAt < STILL_MS) ? at : null
      wasThrown = false
    } else if (event.type === 'pointercancel') { // the browser takes it, to move the page
      down = null
      wasThrown = true
    } else if (event.type === 'pointerup') {
      if (down && isTap(down, at)) choose(under(event.clientX, event.clientY))
      down = null
    }
  }
  const moved = event => { movedAt = event.timeStamp }

  function hold(event) {
    const path = event.composedPath()
    if (path.includes(host) && path.some(node => node.matches?.('.notice, .leave'))) return // what we ask in the page
    event.stopImmediatePropagation()
    if (event.type.startsWith('touch')) return
    const isShortcut = event.type.startsWith('key') && (event.metaKey || event.ctrlKey || event.altKey) // the browser's own
    if (!isShortcut) event.preventDefault()
    if (event.type === 'keydown' && event.key === 'Escape') return stop({ afterEsc: true }), onEnd()
    if (chosen || isShortcut) return
    if (event.type.startsWith('pointer')) byFinger = event.pointerType !== 'mouse'
    if (byFinger && !event.type.startsWith('key')) return touch(event)
    if (/^(pointer|mouse)(move|over)$/.test(event.type)) { // «over»: into a frame of the page there is no move
      const isStill = last?.x === event.clientX && last.y === event.clientY
      if (byKey && isStill) return
      byKey = false
      last = { x: event.clientX, y: event.clientY }
      show(under(event.clientX, event.clientY))
    } else if (event.type === 'click' || (event.type === 'pointerup' && event.button === 0)) choose(under(event.clientX, event.clientY)) // a disabled button gives no click
    else if (event.type !== 'keydown') return
    else if (event.key.startsWith('Arrow')) {
      byKey = true
      show(step(current ?? document.body, event.key))
      current.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    } else if (event.key === 'Enter' && !event.repeat) choose(current)
  }

  function stop({ afterEsc = false } = {}) {
    isOver = true
    cancelAnimationFrame(frame)
    for (const type of [...HELD, ...TOUCHES]) removeEventListener(type, hold, true)
    removeEventListener('scroll', moved, true)
    mark.hidden = name.hidden = true
    if (afterEsc) swallowEscUp()
  }

  for (const type of HELD) addEventListener(type, hold, true)
  for (const type of TOUCHES) addEventListener(type, hold, { capture: true, passive: true })
  addEventListener('scroll', moved, { capture: true, passive: true })
  if (document.activeElement?.tagName === 'IFRAME') document.activeElement.blur()
  draw()
  return stop
}

/** The Esc that left may still be down: its release is not the page's either. The next Esc is. */
function swallowEscUp() {
  const over = new AbortController()
  const on = (type, does) => addEventListener(type, event => { if (event.key === 'Escape') { does(event); over.abort() } }, { capture: true, signal: over.signal })
  on('keyup', event => event.stopImmediatePropagation())
  on('keydown', () => {})
  setTimeout(() => over.abort(), AFTER_ESC_MS)
}

// ——— the page's button, the box, and the console that may hold the page ———

let finish = null // ends what is going on; null when nothing is
const waiting = []

/** Someone is pointing or commenting: the page stays where it is until it is done. */
export const isPointing = () => finish !== null
/** Now, or once the comment is done. */
export const whenDone = fn => void (isPointing() ? waiting.push(fn) : fn())

function end(refocus) {
  finish?.()
  finish = null
  session.set(COMMENTING, null)
  part('.bar').hidden = true
  part('.notice')?.remove()
  showCorner()
  if (refocus && !part('.corner').hidden) part('.go').focus({ preventScroll: true })
  if (refocus && waiting.length) session.set(REFOCUS, '1')
  for (const fn of waiting.splice(0)) fn()
}

let about = { lang: 'en', origin: '', inConsole: false, root: '' }

/** Not in the console, which has its own; not over a page of ours, where there is nothing to comment on. */
function showCorner() {
  part('.corner').hidden = about.inConsole || isPointing() || session.get(HIDDEN) !== null || document.querySelector('meta[name="lvd-status"]') !== null
}

function sayBlocked() {
  part('.notice')?.remove()
  const notice = document.createElement('div')
  notice.className = 'notice'
  notice.setAttribute('role', 'alert')
  const says = document.createElement('p')
  says.textContent = t(about.lang, 'pick.noKey')
  const leave = document.createElement('button')
  leave.type = 'button'
  leave.textContent = t(about.lang, 'pick.cancel')
  leave.addEventListener('click', () => end(true))
  notice.append(says, leave)
  ui().append(notice)
  leave.focus()
}

/** The comment on what was chosen, in this page. `finish` is told to take the box away too. */
function comment(element, rect, stop) {
  part('.bar').hidden = true
  session.set(COMMENTING, JSON.stringify({ element, rect }))
  const close = openBox({
    into: ui(), origin: about.origin, lang: about.lang, element, rect,
    view: () => ({ width: innerWidth, height: innerHeight }),
    onClose: () => { swallowEscUp(); end(true) },
    onBlocked: sayBlocked,
  })
  finish = () => { close(); stop() }
}

function begin() {
  finish?.()
  part('.hint').textContent = t(about.lang, pickHint())
  part('.bar').hidden = false
  const stop = startPicking({ onPick: (element, rect) => comment(element, rect, stop), onEnd: () => end(true) })
  finish = stop
  showCorner()
}

/** Asked by the console, which shows its own box over the page, in its own size. */
function beginFor(tell, { scale, chosen }) {
  finish?.()
  finish = startPicking({
    scale: scale > 0 ? scale : 1,
    chosen: typeof chosen === 'string' ? chosen : null,
    onPick: (element, rect) => tell({ lvd: 'picked', element, rect }),
    onEnd: () => { end(); tell({ lvd: 'pick-end' }) },
  })
}

export async function setupPicking(options) {
  mode = options.mode
  let status
  try { status = await (await fetch('/__lvd/api/status', { cache: 'no-store' })).json() } catch { return }
  const origin = new URL(status.view.consoleUrl).origin
  about = { root: status.project.root, lang: status.lang === 'es' ? 'es' : 'en', origin, inConsole: parent !== window && [...(location.ancestorOrigins ?? [])].includes(origin) }
  part('.go span').textContent = t(about.lang, 'pick.button')
  part('.leave span').textContent = t(about.lang, 'pick.cancel')
  part('.leave').addEventListener('click', () => end(true))
  const hide = part('.hide')
  hide.title = t(about.lang, 'pick.hide')
  hide.setAttribute('aria-label', hide.title)
  hide.addEventListener('click', () => { session.set(HIDDEN, '1'); showCorner() })
  part('.go').addEventListener('click', begin)
  new MutationObserver(showCorner).observe(document.head ?? document.documentElement, { childList: true })
  showCorner()
  if (session.get(REFOCUS)) {
    session.set(REFOCUS, null)
    if (!part('.corner').hidden && document.activeElement === document.body) part('.go').focus({ preventScroll: true }) // unless the page took it
  }

  if (parent !== window) {
    // Only the console gets this, and with it a channel of its own: the page's scripts hear nothing of what is said there.
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = ({ data }) => {
      about.inConsole = true
      if (data?.lvd === 'pick' && data.on === true) beginFor(message => port1.postMessage(message), data)
      else if (isPointing()) end()
      showCorner()
    }
    parent.postMessage({ lvd: 'here' }, origin, [port2])
  }
  if (about.inConsole) return
  // A reload with a comment half written (Vite's own, or the page's): it goes on where it was.
  try {
    const { element, rect } = JSON.parse(session.get(COMMENTING)) ?? {}
    if (element?.url !== location.origin + location.pathname) return session.set(COMMENTING, null)
    comment(element, rect, startPicking({ chosen: element.selector, onPick() {}, onEnd: () => end(true) }))
    showCorner()
  } catch {
    session.set(COMMENTING, null)
  }
}
