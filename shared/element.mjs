// An element the person pointed at: what the page says of it, checked and cut to size, and the message Claude
// gets. The page is being designed and may hold anything, so nothing it says goes on without passing here.
import { isInside, normalizePath } from './rules.mjs'
import { t } from './strings.mjs'

const MAX = { url: 300, selector: 300, tag: 40, text: 200, file: 300 }
const MAX_NUMBER = 1_000_000

/** One line, with no control characters nor marks that turn the text around; joined emoji stay whole. */
const oneLine = v =>
  typeof v === 'string'
    ? v.replace(/[\p{Cc}\u2028\u2029\s]+/gu, ' ').replace(/(?![\u200c\u200d])\p{Cf}/gu, '').trim()
    : ''
const whole = v => (Number.isFinite(v) ? Math.max(-MAX_NUMBER, Math.min(MAX_NUMBER, Math.round(v))) : 0)

/** The page's address without what may hold a secret: no query, no hash, no user. */
function pageUrl(raw) {
  try {
    const url = new URL(raw)
    return url.protocol === 'http:' || url.protocol === 'https:' ? (url.origin + url.pathname).slice(0, MAX.url) : ''
  } catch {
    return ''
  }
}

/** A path inside the project, relative to it, or undefined: nothing hidden, nothing above it, nothing elsewhere. */
function projectFile(raw, root) {
  if (typeof raw !== 'string' || !raw || /\p{Cc}/u.test(raw)) return undefined
  let path = normalizePath(raw)
  if (path.startsWith('/') || /^[a-z]:\//i.test(path)) {
    if (!root || !isInside(root, path)) return undefined
    path = path.slice(normalizePath(root).length).replace(/^\/+/, '')
  }
  if (!path || path.length > MAX.file || path.includes(':') || path.split('/').some(seg => !seg || seg.startsWith('.'))) return undefined
  return path
}

/** What a page said of the element, safe to keep and to send; null when it does not say which one. */
export function cleanElement(raw, root) {
  if (typeof raw !== 'object' || raw === null) return null
  const selector = oneLine(raw.selector).slice(0, MAX.selector)
  const url = pageUrl(raw.url)
  if (!selector || !url) return null
  const text = oneLine(raw.text)
  const file = projectFile(raw.file, root)
  return {
    url,
    viewport: whole(raw.viewport),
    selector,
    tag: oneLine(raw.tag).toLowerCase().replace(/[^\p{L}\p{N} _.-]/gu, '').slice(0, MAX.tag),
    text: text.length > MAX.text ? `${text.slice(0, MAX.text)}…` : text,
    width: whole(raw.width),
    height: whole(raw.height),
    x: whole(raw.x),
    y: whole(raw.y),
    ...(file ? { file } : {}),
  }
}

/** The element as 8.6 says it, without the comment. */
export function elementLines(lang, element) {
  const lines = [t(lang, 'msg.element.head', element), t(lang, 'msg.element.element', element)]
  if (element.text) lines.push(t(lang, 'msg.element.text', element))
  if (element.file) lines.push(t(lang, 'msg.element.file', element))
  return lines.join('\n')
}

/** The whole message of 8.6. */
export function elementMessage(lang, element, comment) {
  return `${elementLines(lang, element)}\n${t(lang, 'msg.element.comment', { text: comment })}`
}
