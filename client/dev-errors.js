// Dev mode only. When the code is broken, each framework covers the page with its own notice, or answers with an error
// page. The view keeps the last version that worked, with a small notice naming the file and the error, and a button that
// shows the framework's own. That version is kept in sessionStorage, so a reload while the code is broken shows it
// again, inert; and so is the error, since a page that answers 500 (SvelteKit's) no longer says which one it was.
import { errorSummary, readError } from '/__lvd/page-logic.mjs'
import { t } from '/__lvd/shared/strings.mjs'

const GOOD = 'lvd:good:' + location.pathname
const ERROR = 'lvd:error'
const MAX_CHARS = 1.5 * 1024 * 1024 // past this, keeping it is not worth the storage
const QUIET_MS = 500
const RETRY_MS = 1000
const LATER_MS = 3000 // after a while: every request to a broken page is one more error in its server's log
const SOON = 15
const NOT_THE_PAGE = 'script, [data-lvd], vite-error-overlay, nextjs-portal, next-route-announcer, astro-dev-toolbar'

const stored = {
  get(key) { try { return JSON.parse(sessionStorage.getItem(key) ?? 'null') } catch { return null } },
  set(key, value) { try { sessionStorage.setItem(key, value); return true } catch { return false } },
}

let failed = false // this load answered 500, or its code did not load, and no notice has said why yet
let project = {} // the server's status: the person's language and the project's folder
let savedThisLoad = false // a good version of this load is stored: what is in view is it
let notice = null
let covered = null // undoes what puts the good version in view
let shown = '' // what the notice says, to tell a new error from the same one
let revealed = false // the person asked to see the framework's own
let timer = null

/** The page's body and styles, without scripts nor what the plugin and the framework add to it. */
function snapshot() {
  const body = document.body.cloneNode(true)
  for (const node of body.querySelectorAll(NOT_THE_PAGE)) node.remove()
  const sheets = [...document.querySelectorAll('style:not([data-lvd]), link[rel="stylesheet"]:not([data-lvd])')]
  return {
    body: body.innerHTML,
    styles: sheets.map(s => (s.tagName === 'LINK' ? { href: s.href } : { css: s.textContent })),
    classes: [document.documentElement.className, document.body.className],
  }
}

function saveGood() {
  timer = null
  if (failed || findError() || document.querySelector('meta[name="lvd-status"]')) return // only versions that work are kept
  const good = snapshot()
  const text = JSON.stringify(good)
  if (text.length > MAX_CHARS || !good.body.trim()) return
  if (stored.set(GOOD, text)) savedThisLoad = true
  try { sessionStorage.removeItem(ERROR) } catch {}
}

/** Puts the good version in view, over what this load gave. False when there is none. */
function restoreGood() {
  if (covered) return true
  const good = stored.get(GOOD)
  if (!good?.body) return false
  const nodes = good.styles.map(({ href, css }) => {
    const node = document.createElement(href ? 'link' : 'style')
    if (href) Object.assign(node, { rel: 'stylesheet', href })
    else node.textContent = css
    return node
  })
  const hide = document.createElement('style')
  hide.textContent = 'body > :not([data-lvd], vite-error-overlay, nextjs-portal) { display: none !important; }'
  const holder = document.createElement('div')
  holder.setAttribute('inert', '')
  holder.style.display = 'contents'
  holder.innerHTML = good.body
  for (const node of [...nodes, hide, holder]) node.setAttribute('data-lvd', 'good')
  document.head.append(...nodes, hide)
  document.body.prepend(holder)
  const both = [document.documentElement, document.body]
  const before = both.map(node => node.className)
  both.forEach((node, i) => { node.className = good.classes?.[i] ?? '' })
  covered = () => {
    for (const node of [...nodes, hide, holder]) node.remove()
    both.forEach((node, i) => { node.className = before[i] })
    covered = null
  }
  return true
}

const watched = new WeakSet()
const observer = new MutationObserver(check)
/** What happens inside a shadow root is not seen from the document. */
function watch(root) {
  if (!root || watched.has(root)) return
  watched.add(root)
  observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true })
}

/** The error in this page: whose notice it is, and the element that holds it. Null when it works. */
function findError() {
  const vite = document.querySelector('vite-error-overlay') // Astro puts its own in the same element
  if (vite) {
    watch(vite.shadowRoot)
    return { overlay: vite.shadowRoot?.querySelector('#message-content') ? 'astro' : 'vite', host: vite }
  }
  const next = document.querySelector('nextjs-portal') // always there: it holds the button of its tools too
  watch(next?.shadowRoot)
  if (next?.shadowRoot?.querySelector('#nextjs__container_errors_desc')) return { overlay: 'next', host: next }
  return failed ? { overlay: 'page', host: null } : null
}

function readIn(error) {
  if (error.overlay === 'page') return stored.get(ERROR) ?? { file: null, message: '' }
  const text = selector => {
    const node = error.host.shadowRoot?.querySelector(selector)
    return node?.getAttribute('title') || node?.textContent || ''
  }
  return readError({ overlay: error.overlay, text, root: project.project?.root })
}

function check() {
  const error = findError()
  if (!error) {
    if (shown) clearError()
    clearTimeout(timer)
    timer = setTimeout(saveGood, QUIET_MS)
    return
  }
  if (error.host) failed = false // from here on its notice says whether it is still broken
  const says = readIn(error)
  const key = JSON.stringify([error.overlay, says])
  if (error.host && !(key === shown && revealed)) error.host.style.display = 'none' // the same error may come in a new element
  if (key === shown) return
  shown = key
  revealed = false
  if (error.host && says.file) stored.set(ERROR, JSON.stringify(says))
  showNotice(error, says)
}

function showNotice({ host }, { file, message }) {
  const kept = savedThisLoad || restoreGood()
  if (!host && !kept) return // the server's own error page is all there is
  notice?.remove()
  notice = document.createElement('div')
  notice.setAttribute('data-lvd', 'code-error')
  const shadow = notice.attachShadow({ mode: 'open' })
  shadow.innerHTML = `<style>
      .bar { position: fixed; left: 16px; right: 16px; bottom: 16px; z-index: 2147483646; display: flex; gap: 12px;
             align-items: center; justify-content: space-between; background: #fff; color: #1a1a1a;
             border: 1px solid #c8c8c8; border-left: 4px solid #b42318; border-radius: 8px; padding: 10px 14px;
             font: 13px/1.4 system-ui, sans-serif; box-shadow: 0 2px 8px rgb(0 0 0 / .12); }
      p { margin: 0; overflow-wrap: anywhere; }
      .detail { margin-top: 4px; color: #555; font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; }
      button { font: inherit; flex: none; padding: 4px 10px; border-radius: 6px; border: 1px solid #8a8a8a;
               background: #fff; color: #1a1a1a; cursor: pointer; }
    </style><div class="bar" role="alert"><div><p class="what"></p><p class="detail"></p></div><button type="button"></button></div>`
  // The sentence in the person's language; the framework's own message apart, as it comes.
  const lang = project.lang || document.documentElement.lang || 'es'
  shadow.querySelector('.what').textContent = t(lang, `page.codeError${file ? '' : 'NoFile'}${kept ? '' : 'Bare'}`, { file: file ?? '' })
  const detail = shadow.querySelector('.detail')
  if (message) detail.textContent = message
  else detail.remove()
  const button = shadow.querySelector('button')
  button.textContent = t(lang, 'page.showError')
  button.addEventListener('click', () => {
    revealed = true
    const { host: now } = findError() ?? {}
    if (now) now.style.display = ''
    else { covered?.(); button.remove() }
  })
  document.body.append(notice)
}

function clearError() {
  shown = ''
  notice?.remove()
  notice = null
  covered?.()
}

/** What failed in this load may have nobody to load it again once the code is fixed (SvelteKit's error page has not). */
async function comeBack(url, reload) {
  for (let tries = 0; ; tries++) {
    await new Promise(resolve => setTimeout(resolve, tries < SOON ? RETRY_MS : LATER_MS))
    if (document.hidden) continue
    const res = await fetch(url, { cache: 'no-store' }).catch(() => null)
    if (res && res.status < 500) return reload()
  }
}

const NOT_CODE = new Set(['fetch', 'xmlhttprequest', 'beacon', 'img', 'image', 'css', 'video', 'audio', 'iframe']) // an API that is down is not broken code

/**
 * A module that did not load leaves the page blank. Vite says why to the pages that are listening, and one that is still
 * loading may not be: it is asked for again, which makes Vite repeat it. Until then, the file is what is known.
 */
function moduleFailed(reload) {
  const url = performance.getEntriesByType('resource').find(r => r.responseStatus >= 500 && !NOT_CODE.has(r.initiatorType) && new URL(r.name).origin === location.origin)?.name
  if (!url || failed || findError()) return
  failed = true
  const path = decodeURIComponent(new URL(url).pathname).replace(/^\/@fs(?=\/)/, '')
  stored.set(ERROR, JSON.stringify({ file: errorSummary(path, '', project.project?.root).file.replace(/^\//, ''), message: '' }))
  check()
  void comeBack(url, reload)
}

/** `status`: how this load answered, when it was an error. `broken`: settled when a script of the page does not load. */
export async function setupErrors({ status, broken, reload }) {
  failed = status >= 500
  project = await fetch('/__lvd/api/status', { cache: 'no-store' }).then(r => r.json()).catch(() => ({}))
  if (document.readyState === 'loading') await new Promise(resolve => addEventListener('DOMContentLoaded', resolve, { once: true }))
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true })
  check()
  if (failed) void comeBack(location.href, reload)
  void broken.then(() => setTimeout(() => moduleFailed(reload), 200))
}
