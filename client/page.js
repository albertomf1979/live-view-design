// Injected into every served HTML page (never into the person's files). Keeps the view in step with the project: it
// reloads or refreshes stylesheets when files are saved and, in static mode, paints the page half-written while
// Claude writes it.
import { cssSourceOf, decideAction, decideLive, followTarget, jumpNotice, rebaseCssUrls, reloadsItself, scriptSignature, servedFrom, settleAction, sheetMatches } from '/__lvd/page-logic.mjs'
import { morph } from '/__lvd/morph.mjs'
import { isPointing, setupPicking, whenDone } from '/__lvd/pick.js'
import { formatSize, t } from '/__lvd/shared/strings.mjs'

const told = new URL(import.meta.url).searchParams // what only the server knows (inject.mjs)
const mode = told.get('mode') === 'dev' ? 'dev' : 'static'

/** For checks by hand and measurements: ms from each change being seen to it being painted. */
const lvd = (window.__lvd ??= { latency: [] })
const LATENCY_KEEP = 500

/** Never under someone who is commenting on the page: when they are done. */
const reload = () => whenDone(() => location.reload())
setupPicking({ mode })
if (mode === 'dev') {
  // Heard from here: this script is the page's first, and the one that shows the errors may arrive after they happen.
  const broken = new Promise(resolve => addEventListener('error', ({ target }) => {
    if (target?.tagName === 'SCRIPT' && (!target.src || new URL(target.src).origin === location.origin)) resolve() // not an analytics that is blocked
  }, true))
  import('/__lvd/dev-errors.js').then(errors => errors.setupErrors({ status: Number(told.get('status')), broken, reload })).catch(() => {}) // broken code
}

// Safari puts a page that loads again back where it was, but not one inside another, as the site is in the console: with each
// file saved it would go back to its top. A page that looks after its own place is left alone.
const PLACE_KEY = 'lvd-place'
if (parent !== window) {
  try {
    const place = JSON.parse(sessionStorage.getItem(PLACE_KEY))
    const isReload = performance.getEntriesByType('navigation')[0]?.type === 'reload'
    if (isReload && place?.path === location.pathname && history.scrollRestoration === 'auto') {
      let at = 0
      const back = () => {
        if (scrollY !== at) return // the browser did it, or the person moved it
        scrollTo({ left: place.x, top: place.y, behavior: 'instant' })
        at = scrollY
      }
      back()
      addEventListener('load', back) // images make it longer
    }
  } catch {}
  addEventListener('pagehide', () => {
    try { sessionStorage.setItem(PLACE_KEY, JSON.stringify({ path: location.pathname, x: scrollX, y: scrollY })) } catch {}
  })
}

let liveActive = false // this document has been painted half-written, so the saved file is morphed in, not reloaded
let pending = null // the newest live frame, painted on the next animation frame
let generation = 0 // bumped on every return to the saved file: a paint scheduled before it is dropped
let lastFrameAt = 0 // when this document last got a live frame: while it is being built, the view does not leave it
const BUILDING_MS = 3000 // a write whose frames stop without its end (a cut stream) frees the view after this long
const FOLLOW_KEY = 'lvd-follow'
const JUMP_NOTICE_MS = 3000
try {
  // The view jumped here for a write: it is being built from the start, so frames of another write do not take it away;
  // and the person, who was looking at another page, is told why the page changed.
  const jumped = jumpNotice(sessionStorage.getItem(FOLLOW_KEY), location.pathname, Date.now(), BUILDING_MS)
  sessionStorage.removeItem(FOLLOW_KEY)
  if (jumped) {
    lastFrameAt = Date.now()
    showJumped(jumped)
  }
} catch {}

/** «Claude is writing nueva.html», at the top for a few seconds. */
function showJumped({ file, lang }) {
  const host = document.createElement('div')
  host.setAttribute('data-lvd', 'jumped')
  host.attachShadow({ mode: 'open' }).innerHTML = `<style>
      .toast { position: fixed; left: 50%; top: 16px; transform: translateX(-50%); z-index: 2147483647;
               background: #fff; color: #1a1a1a; border: 1px solid #c8c8c8; border-radius: 999px; padding: 7px 16px;
               font: 14px/1.4 system-ui, sans-serif; box-shadow: 0 2px 8px rgb(0 0 0 / .12); }
    </style><div class="toast" role="status" aria-live="polite"></div>`
  host.shadowRoot.querySelector('.toast').textContent = t(lang || document.documentElement.lang || 'es', 'page.jumped', { file })
  const add = () => document.body.appendChild(host)
  if (document.body) add()
  else addEventListener('DOMContentLoaded', add, { once: true })
  setTimeout(() => host.remove(), JUMP_NOTICE_MS)
}

function refreshStylesheets(path) {
  let swapped = false
  for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
    const url = new URL(link.href, location.href)
    if (url.origin !== location.origin) continue
    if (decodeURIComponent(url.pathname).endsWith('/' + path)) {
      url.searchParams.set('lvd', String(Date.now()))
      link.href = url.href
      swapped = true
    }
  }
  return swapped
}

// ——— the styles phase: nothing to paint yet, but the view never sits blank without a word ———

let notice = null

function showStyles(event) {
  const lang = event.lang || document.documentElement.lang || 'es'
  if (!notice?.isConnected) {
    // A new page shows the plugin's status page until it has content; one that existed stays, dimmed.
    const fresh = Boolean(document.querySelector('meta[name="lvd-status"]'))
    notice = document.createElement('div')
    notice.setAttribute('data-lvd', 'styles')
    notice.dataset.fresh = String(fresh)
    const root = notice.attachShadow({ mode: 'open' })
    // Below the jump notice while it shows, so neither covers the other.
    const top = document.querySelector('[data-lvd="jumped"]') ? 64 : 16
    root.innerHTML = fresh
      ? `<style>
          .screen { position: fixed; inset: 0; z-index: 2147483647; display: grid; place-items: center; padding: 2rem;
                    background: #fff; color: #1a1a1a; font: 16px/1.5 system-ui, sans-serif; text-align: center; }
          .file { margin: 0; font-size: 20px; font-weight: 600; overflow-wrap: anywhere; }
          .size { margin: 6px 0 0; color: #555; }
        </style><div class="screen" role="status" aria-live="polite"><div><p class="file"></p><p class="size"></p></div></div>`
      : `<style>
          .pill { position: fixed; left: 50%; top: ${top}px; transform: translateX(-50%); z-index: 2147483647;
                  display: flex; align-items: center; gap: 8px; background: #fff; color: #1a1a1a;
                  border: 1px solid #c8c8c8; border-radius: 999px; padding: 7px 16px;
                  font: 14px/1.4 system-ui, sans-serif; box-shadow: 0 2px 8px rgb(0 0 0 / .12); }
          .dot { width: 8px; height: 8px; border-radius: 50%; background: #1a1a1a; animation: beat 1.2s ease-in-out infinite; }
          @keyframes beat { 50% { opacity: .25; transform: scale(.7); } }
          @media (prefers-reduced-motion: reduce) { .dot { animation: none; } }
        </style><div class="pill" role="status" aria-live="polite"><span class="dot" aria-hidden="true"></span><span class="text"></span></div>`
    document.body.appendChild(notice)
    if (!fresh) {
      const dim = document.createElement('style')
      dim.setAttribute('data-lvd', 'dim')
      dim.textContent = 'body > :not([data-lvd]) { opacity: .45 !important; transition: opacity .2s; }'
      document.head.appendChild(dim)
    }
  }
  const size = formatSize(lang, event.size)
  const root = notice.shadowRoot
  if (notice.dataset.fresh === 'true') {
    root.querySelector('.file').textContent = t(lang, 'page.writingStylesOf', { file: event.path })
    root.querySelector('.size').textContent = t(lang, 'page.writingStylesNew', { size, rules: event.rules ?? 0 })
  } else root.querySelector('.text').textContent = t(lang, 'page.writingStyles', { size })
}

function clearStyles() {
  notice?.remove()
  notice = null
  for (const node of document.querySelectorAll('style[data-lvd="dim"]')) node.remove()
}

// ——— painting ———

function paint(event) {
  liveActive = true
  if (event.phase === 'styles') return showStyles(event)
  clearStyles()
  const next = new DOMParser().parseFromString(event.html, 'text/html')
  morph(document.head, next.head, document)
  morph(document.body, next.body, document)
  if (typeof event.at === 'number') {
    lvd.latency.push(Date.now() - event.at)
    if (lvd.latency.length > LATENCY_KEEP) lvd.latency.shift()
  }
}

function schedulePaint(event) {
  const first = pending === null
  pending = event
  if (!first) return
  const mine = generation
  requestAnimationFrame(() => {
    const frame = pending
    pending = null
    if (frame && mine === generation) paint(frame)
  })
}

/** The scripts a document runs, to tell whether the saved version needs a real load to run its own. */
const scriptsOf = doc =>
  scriptSignature([...doc.querySelectorAll('script:not([data-lvd])')].map(s => ({ type: s.type, src: s.getAttribute('src'), text: s.textContent })))

let settling = Promise.resolve()

/** Back to what is saved (the write ended, was refused, or was cut): fetched fresh and morphed in, without a reload. */
function settle() {
  generation++
  pending = null
  settling = settling.then(async () => {
    let html
    try {
      const res = await fetch(location.href, { cache: 'no-store' })
      html = await res.text()
    } catch {
      return reload()
    }
    const saved = new DOMParser().parseFromString(html, 'text/html')
    clearStyles()
    // A script never runs twice and one from DOMParser never runs: a page with scripts of its own is loaded again.
    if (settleAction(scriptsOf(saved), scriptsOf(document)) === 'reload') return reload()
    morph(document.head, saved.head, document)
    morph(document.body, saved.body, document)
  })
}

// ——— live CSS: the rules written so far go over the current sheet, so what is not written yet keeps its old look
//. Static <link> sheets, Vite's <style data-vite-dev-id> and
// what Next.js compiles alike. ———

const liveCss = new Map() // path → its <style data-lvd="live-css">
const compiledFrom = new Map() // address of a stylesheet of Next.js → the file it came from, once it has been read
let writing = null // the newest css, painted again when that is known

function sourceOf(href) {
  if (!compiledFrom.has(href)) {
    compiledFrom.set(href, null)
    fetch(href).then(res => res.text()).then(css => {
      compiledFrom.set(href, cssSourceOf(css.slice(0, 1000)))
      if (writing) paintCss(writing)
    }).catch(() => {})
  }
  return compiledFrom.get(href)
}

function sheetFor(path) {
  for (const link of document.querySelectorAll('link[rel="stylesheet"]:not([data-lvd])')) {
    const url = new URL(link.href, location.href)
    if (url.origin !== location.origin) continue
    if (url.pathname.includes('/_next/') ? sourceOf(link.href) === path : sheetMatches(url.pathname, path) || (mode === 'dev' && servedFrom(url.pathname, path))) return link
  }
  for (const style of document.querySelectorAll('style[data-vite-dev-id]')) {
    if (sheetMatches(style.getAttribute('data-vite-dev-id'), path)) return style
  }
  return null
}

function paintCss(event) {
  writing = event
  const sheet = sheetFor(event.path)
  if (!sheet) return // a stylesheet this page does not use
  let style = liveCss.get(event.path)
  if (!style?.isConnected) {
    style = document.createElement('style')
    style.setAttribute('data-lvd', 'live-css')
    style.dataset.path = event.path
    liveCss.set(event.path, style)
  }
  if (sheet.nextElementSibling !== style) sheet.after(style)
  const base = sheet.tagName === 'LINK' ? sheet.href : new URL(event.path, location.origin + '/').href
  style.textContent = rebaseCssUrls(event.css, base)
}

function endCss(event) {
  if (writing?.path === event.path) writing = null
  const style = liveCss.get(event.path)
  if (!style) return
  liveCss.delete(event.path)
  const remove = () => style.remove()
  if (event.ok !== true) return remove() // refused or cut: the saved sheet is still the one in force
  if (mode === 'dev') return setTimeout(remove, 500) // Vite swaps its own <style> when the file is saved
  const sheet = sheetFor(event.path)
  if (sheet?.tagName !== 'LINK') return remove()
  // The saved sheet comes in through its 'changed' event; the overlay leaves once it has loaded, or soon anyway (the
  // load may have come first). Until then both say the same, so nothing blinks.
  sheet.addEventListener('load', remove, { once: true })
  setTimeout(remove, 3000)
}

// ——— a generic project: its server may not reload the page when a file is saved ———

const SELF_MS = 400 // the time it has to do it by itself
const touches = []
let checking = null

if (told.get('reload')) {
  const isOurs = node => (node.nodeType === 1 ? node : node.parentElement)?.closest('[data-lvd]')
  new MutationObserver(records => {
    if (!records.some(r => !isOurs(r.target) && ![...r.addedNodes, ...r.removedNodes].some(node => node.nodeType === 1 && node.hasAttribute('data-lvd')))) return
    touches.push(Date.now())
    if (touches.length > 200) touches.splice(0, 100)
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true })
}

function reloadUnlessItself() {
  const changedAt = Date.now()
  clearTimeout(checking)
  checking = setTimeout(() => { if (!reloadsItself({ changedAt, touches })) reload() }, SELF_MS)
}

/** Who holds this page: nobody, the site itself (a frame of its own, which is not the page being looked at), or the console. */
function holder() {
  if (parent === window) return ''
  try { return parent.location.origin === location.origin ? 'held=1' : '' } catch { return `held=1&page=${encodeURIComponent(location.pathname)}` }
}
const events = new EventSource(`/__lvd/events?${holder() || `page=${encodeURIComponent(location.pathname)}`}`)
events.onmessage = message => {
  let event
  try { event = JSON.parse(message.data) } catch { return }
  const live = decideLive(event, mode, location.pathname)
  if (live === 'paint') {
    lastFrameAt = Date.now()
    return schedulePaint(event)
  }
  if (live === 'end') {
    if (!/\.html?$/i.test(event.path)) return endCss(event)
    lastFrameAt = 0
    settle()
    liveActive = event.ok === true // a saved write is followed by its 'changed', which must not reload
    return
  }
  if (live === 'css') return paintCss(event)
  const target = followTarget(event, mode, location.pathname, { building: Date.now() - lastFrameAt < BUILDING_MS })
  if (target && !isPointing()) {
    try { sessionStorage.setItem(FOLLOW_KEY, JSON.stringify({ path: event.path, at: Date.now(), lang: event.lang ?? '' })) } catch {}
    events.close() // the next page opens its own stream; frames meanwhile are not lost, each one carries the whole text
    return location.assign(target)
  }
  if (event.type === 'changed' && told.get('reload')) return reloadUnlessItself()
  const action = decideAction(event, mode, location.pathname, { liveActive })
  if (action === 'morph') {
    liveActive = false
    settle()
  } else if (action === 'reload') reload()
  else if (action === 'css' && !refreshStylesheets(event.path)) reload()
}
