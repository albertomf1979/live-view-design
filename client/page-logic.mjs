// What the page does when a file changes. Pure, so it can be tested outside the browser.

function currentDocument(locationPath) {
  let p
  try { p = decodeURIComponent(locationPath) } catch { p = locationPath }
  p = p.replace(/^\/+/, '')
  if (p === '' || p.endsWith('/')) p += 'index.html'
  return p
}

const isCss = path => path.toLowerCase().endsWith('.css')
const isHtml = path => /\.html?$/i.test(path)

/**
 * What the page does when a file changes. After a live paint of this document (`liveActive`), the saved version is
 * morphed in rather than reloaded, so the page does not blink at the end of a write.
 * @returns {'reload' | 'morph' | 'css' | 'none'}
 */
export function decideAction(event, mode, locationPath, { liveActive = false } = {}) {
  if (event?.type !== 'changed' || typeof event.path !== 'string') return 'none'
  if (mode === 'dev') return 'none' // the dev server's own hot reload handles it
  if (isCss(event.path)) return 'css'
  if (isHtml(event.path)) return event.path === currentDocument(locationPath) ? (liveActive ? 'morph' : 'reload') : 'none'
  return 'reload'
}

/**
 * What the page does with a write in progress: paint this document half-written, apply a stylesheet as its
 * rules complete, or go back to what is saved when the write ends. HTML is painted live only in static mode: under a
 * framework the dev server owns the page.
 * @returns {'paint' | 'css' | 'end' | 'none'}
 */
export function decideLive(event, mode, locationPath) {
  if (typeof event?.path !== 'string') return 'none'
  if (event.type === 'live') {
    if (typeof event.css === 'string') return 'css'
    if (typeof event.html === 'string') return mode === 'static' && event.path === currentDocument(locationPath) ? 'paint' : 'none'
    return 'none'
  }
  if (event.type === 'live-end') {
    if (isCss(event.path)) return 'end'
    return mode === 'static' && isHtml(event.path) && event.path === currentDocument(locationPath) ? 'end' : 'none'
  }
  return 'none'
}

/**
 * Where the view goes when Claude starts writing a page it is not showing, so a new page is seen being built:
 * its address, or null to stay. It stays while this document is being built
 * (`building`), so subagents writing several pages at once do not throw the view back and forth; it follows the next
 * one once that write ends. Static mode only: under a framework the dev server owns the routes.
 * @returns {string | null}
 */
export function followTarget(event, mode, locationPath, { building = false } = {}) {
  if (event?.type !== 'live' || typeof event.html !== 'string' || typeof event.path !== 'string') return null
  if (mode !== 'static' || building || !isHtml(event.path)) return null
  const segments = event.path.split('/')
  if (segments.some(s => s === '' || s === '.' || s === '..')) return null // project-relative paths only
  if (event.path === currentDocument(locationPath)) return null
  return '/' + segments.map(encodeURIComponent).join('/')
}

/**
 * Whether the page the view jumped to (`mark`, the JSON followTarget's caller left: `{ path, at }`) is this one, and
 * recent enough to count as being built while it loads: frames of another write that arrive first must not send the
 * view straight back.
 */
export function followedHere(mark, locationPath, now, windowMs) {
  let value
  try { value = JSON.parse(mark) } catch { return false }
  if (typeof value?.path !== 'string' || typeof value.at !== 'number') return false
  return value.path === currentDocument(locationPath) && now >= value.at && now - value.at <= windowMs
}

/** After a jump: which file Claude is writing and in which language, for the notice; null when the mark is not for here. */
export function jumpNotice(mark, locationPath, now, windowMs) {
  if (!followedHere(mark, locationPath, now, windowMs)) return null
  const value = JSON.parse(mark)
  return { file: value.path, lang: typeof value.lang === 'string' ? value.lang : '' }
}

/**
 * The scripts a document runs of its own, as one comparable string ('' for none): `scripts` are `{ type, src, text }`
 * (src null for an inline script). The plugin's own script (under /__lvd/) is not the page's.
 */
export function scriptSignature(scripts) {
  return scripts
    .filter(script => !String(script.src ?? '').startsWith('/__lvd/'))
    .map(script => `${script.type}|${script.src ?? script.text}`)
    .sort()
    .join('\n')
}

/**
 * How the view goes back to what is saved at the end of a write: a morph, which does not blink, unless the page runs
 * scripts of its own (`savedScripts`, `currentScripts`: their signatures, '' for none). The live paint replaced the DOM
 * they built and the listeners they attached, and only a load runs them again.
 * @returns {'reload' | 'morph'}
 */
export function settleAction(savedScripts, currentScripts) {
  return savedScripts === '' && currentScripts === '' ? 'morph' : 'reload'
}

/**
 * Whether a stylesheet in the page is the file being written: `ref` is the pathname of a same-origin <link>, or the
 * absolute data-vite-dev-id of a Vite <style>; `path` is the file's path in the project.
 */
export function sheetMatches(ref, path) {
  let decoded
  try { decoded = decodeURIComponent(ref) } catch { return false }
  return decoded.endsWith('/' + path)
}

/**
 * Live CSS goes in a <style> of the document, where a relative url() would resolve against the page instead of the
 * stylesheet: images and fonts are pointed where the stylesheet itself would point them.
 */
export function rebaseCssUrls(css, base) {
  return css.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/g, (whole, _quote, ref) => {
    if (!ref || /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(ref)) return whole
    try { return `url("${new URL(ref, base).href}")` } catch { return whole }
  })
}

const ERROR_MAX = 160

/**
 * The file and the first line of a dev server's error, short enough for a small notice: the path relative to
 * the project when it is inside it, and the message's first non-empty line, cut to 160 characters.
 */
export function errorSummary(fileText, messageText, root) {
  const prefix = root ? root.replace(/\/+$/, '') + '/' : null
  const relative = text => (prefix ? text.split(prefix).join('') : text)
  let file = relative(String(fileText ?? '').trim())
  const text = String(messageText ?? '')
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean)
  // «Transform failed with 1 error:» says nothing by itself: the error is the line after it.
  const first = lines.length > 1 && lines[0].endsWith(':') ? lines[1] : (lines[0] ?? '')
  const message = relative(first)
  if (file && !/:\d+(:\d+)?$/.test(file)) {
    const at = relative(text).match(new RegExp(file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':(\\d+):(\\d+)'))
    if (at) file += `:${at[1]}:${at[2]}`
  }
  return { file, message: message.length > ERROR_MAX ? message.slice(0, ERROR_MAX - 1) + '…' : message }
}

/** Where each framework's notice keeps the file and the message. */
const ERROR_AT = {
  vite: { file: '.file', message: '.message-body' },
  astro: { file: '#code header h2', message: '#message-content' },
  next: { file: '.code-frame-link span[data-text]', message: '#nextjs__container_errors_desc' },
}
const ASTRO_ASIDE = /\s*\(The stacktrace appears to be already rewritten[^)]*\)/

/** The file and the message in a framework's own notice; `text` gives what a selector holds in it. */
export function readError({ overlay, text, root }) {
  const at = ERROR_AT[overlay]
  if (!at) return { file: null, message: '' }
  let file = text(at.file).trim()
  let message = text(at.message).replace(ASTRO_ASIDE, '')
  const next = /^(?:\.\/)?(.+?) \((\d+):(\d+)\)/.exec(file) // «./app/page.jsx (4:9) @ Page»
  if (next) file = `${next[1]}:${next[2]}:${next[3]}`
  const whole = /^((?:[A-Za-z]:)?[\\/].*?:\d+:\d+)\s+/.exec(message) // Svelte: only its message has the whole path
  if (whole && file && whole[1].endsWith(file)) {
    file = whole[1]
    message = message.slice(whole[0].length)
  }
  const said = errorSummary(file, message, root)
  return { file: said.file || null, message: said.message }
}

/**
 * The project's file that a stylesheet of Next.js was compiled from, which Turbopack notes at its beginning. Null for a
 * CSS Module: its classes are renamed, so what is being written would not reach anything.
 */
export function cssSourceOf(head) {
  const path = /^\s*\/\* \[project\]\/(.+?) \[[^\]]*\] \(css[^)]*\) \*\//.exec(head)?.[1]
  return path && !/\.module\.[a-z]+$/i.test(path) ? path : null
}

/** Whether a stylesheet of the page is this file in the folder that the server gives as its root (`public/`, `web/`…). */
export function servedFrom(ref, path) {
  try { return decodeURIComponent(ref) === path.slice(path.indexOf('/')) } catch { return false }
}

const NOTICED_MS = 150 // we hear of a change this long after it happened
const BUSY_MS = 1000

/**
 * Whether a page already took in a change of the project by itself, so reloading it would only lose where it was:
 * `touches` are the times when it changed. One that was changing anyway (a clock, a carousel) says nothing.
 */
export function reloadsItself({ changedAt, touches }) {
  const since = changedAt - NOTICED_MS
  return touches.some(at => at >= since) && !touches.some(at => at < since && at >= since - BUSY_MS)
}
