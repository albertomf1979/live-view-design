// What picking an element says of it: its selector, its text, the file it probably comes from, and where the
// arrows lead. Only reads the page, and with the little of the DOM the tests can imitate.

const NOT_SEEN = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'LINK', 'META', 'HEAD', 'TITLE', 'BASE'])
const PLAIN = /^[\p{L}_][\p{L}\p{N}_-]*$/u // a class or an id that a selector can say without escaping
const MAX_TEXT = 400 // the server cuts to 200; more than this would only be carried around
const MAX_CLASSES = 2

/** Seen on the page, and the page's own. `checkVisibility` also says no to what is under something hidden. */
const isSeen = el => !NOT_SEEN.has(el.tagName.toUpperCase()) && el.getAttribute('data-lvd') === null && el.checkVisibility?.() !== false
const seenChildren = el => [...el.children].filter(isSeen)

function names(el) {
  return (el.getAttribute('class') ?? '').split(/\s+/).filter(c => PLAIN.test(c)).slice(0, MAX_CLASSES)
}

/** `tag.class`, with its place among its siblings only where another one would be the same. */
function segment(el) {
  const tag = el.tagName.toLowerCase()
  const own = names(el)
  const classes = own.map(c => `.${c}`).join('')
  const alike = other => other.tagName === el.tagName && own.every(c => (other.getAttribute('class') ?? '').split(/\s+/).includes(c))
  const siblings = el.parentElement ? [...el.parentElement.children] : [el]
  if (siblings.filter(alike).length < 2) return tag + classes
  return `${tag}${classes}:nth-of-type(${siblings.filter(s => s.tagName === el.tagName).indexOf(el) + 1})`
}

/**
 * A selector a person can read and that points at this element alone: `header > nav.menu`, `#pie`. It says the parent too,
 * which is how one tells two menus apart, and goes on up only while it would point at more than one.
 */
export function selectorFor(el) {
  const points = selector => el.ownerDocument.querySelectorAll(selector).length === 1
  const byId = node => {
    const id = node.getAttribute('id') ?? ''
    return PLAIN.test(id) && points(`#${id}`) ? `#${id}` : null
  }
  const own = byId(el)
  if (own) return own
  let selector = segment(el)
  for (let node = el.parentElement; node; node = node.parentElement) {
    const top = /^(BODY|HTML)$/i.test(node.tagName)
    if (top && points(selector)) break
    const id = byId(node)
    if (id) return `${id} > ${selector}`
    selector = `${segment(node)} > ${selector}`
    if (points(selector)) break
  }
  return selector
}

/** Its short name, for the label on it: `nav.menu`. */
export const nameOf = el => el.tagName.toLowerCase() + names(el).slice(0, 1).map(c => `.${c}`).join('')

const NAME_ROOM = 24 // the label's own height, over or under the element
const EDGE = 8

/** Where the box goes: under the element (and its label), over it if there is no room, and always whole in what is seen. */
export function boxPlace(rect, box, view) {
  const bottom = rect.top + rect.height
  const isNameUnder = rect.top < NAME_ROOM + 5
  const below = bottom + (isNameUnder ? NAME_ROOM + EDGE : EDGE + 4)
  const above = rect.top - box.height - NAME_ROOM - EDGE - 12
  const lowest = view.height - box.height - EDGE
  const top = below <= lowest ? below : above >= EDGE && above <= lowest ? above : lowest
  return { left: Math.max(EDGE, Math.min(rect.left, view.width - box.width - EDGE)), top: Math.max(EDGE, top) }
}

const squash = s => s.replace(/\s+/g, ' ').trim()

function sentence(el) {
  let out = ''
  for (const node of el.childNodes) {
    if (node.nodeType === 3) out += node.nodeValue
    else if (node.nodeType === 1 && isSeen(node)) out += sentence(node)
    if (out.length > MAX_TEXT * 4) break
  }
  return out
}

/** The text one reads in it: a sentence whole, with its bold and its links; separate pieces, with a dot between them. */
export function visibleText(el) {
  const pieces = []
  let length = 0
  const read = node => {
    if (length > MAX_TEXT || !isSeen(node)) return
    const isSentence = [...node.childNodes].some(n => n.nodeType === 3 && n.nodeValue.trim())
    if (!isSentence) return [...node.children].forEach(read)
    const piece = squash(sentence(node))
    if (!piece) return
    pieces.push(piece)
    length += piece.length
  }
  read(el)
  return pieces.join(' · ').slice(0, MAX_TEXT)
}

/** The first place in a stack that is the project's own code, as the development server serves it. */
function fromStack(stack) {
  if (typeof stack !== 'string') return null
  for (const [, at] of stack.matchAll(/(https?:\/\/[^\s()]+?):\d+:\d+/g)) {
    try {
      const path = decodeURIComponent(new URL(at).pathname)
      if (path.includes('/node_modules/') || path.includes('/_next/') || path.startsWith('/@vite/') || path.startsWith('/@id/') || path === '/@react-refresh') continue
      return path.startsWith('/@fs/') ? path.slice('/@fs'.length) : path.slice(1) || null
    } catch {}
  }
  return null
}

/** Where a framework says, while developing, that it wrote this element. */
function writtenIn(el) {
  const fiber = el[Object.keys(el).find(key => key.startsWith('__reactFiber$'))]
  return (
    fiber?._debugSource?.fileName ?? // React up to 18
    fromStack(fiber?._debugStack?.stack) ?? // React 19
    el.__vueParentComponent?.type?.__file ??
    el.__svelte_meta?.loc?.file ??
    null
  )
}

/** Astro marks what a component with styles of its own wrote, and the <style> that uses the mark says which one it is. */
function markedByAstro(el, styles) {
  const mark = [...(el.attributes ?? [])].find(({ name }) => name.startsWith('data-astro-cid-'))?.name
  return mark ? styles.find(({ id, css }) => id.includes('.astro?') && css.includes(`[${mark}]`))?.id.split('?')[0] : undefined
}

const NEXT_LEVELS = 4 // of the elements that hold it: what a component of a library wrote says nothing of the project
const NEXT_FRAMES = 4 // of each one: React's own go first

/**
 * What to ask Next.js, whose development code comes in pieces that are not files of the project: where each call that
 * made the element was written, from the element outwards. As its own notice does, a piece is named by its file on disk.
 */
export function nextFrames(el, root) {
  const frames = []
  for (let node = el, level = 0; node && level < NEXT_LEVELS; node = node.parentElement, level++) {
    const stack = node[Object.keys(node).find(key => key.startsWith('__reactFiber$'))]?._debugStack?.stack
    if (typeof stack !== 'string' || !stack.includes('/_next/')) continue
    const calls = [...stack.matchAll(/^\s*(?:at )?(?:(.*?)(?: \(|@))?((?:https?|about):\S+?):(\d+):(\d+)\)?$/gm)].slice(0, NEXT_FRAMES)
    for (const [, methodName = '', at, line, column] of calls) {
      frames.push({ file: at.replace(/^https?:\/\/[^/]+(?:\/.*?)?\/_next\//, `file://${root}/.next/dev/`), methodName, line1: Number(line), column1: Number(column), arguments: [] })
    }
  }
  return frames
}

/**
 * The file it probably comes from, or null when nothing says it. `styles`: the page's `<style data-vite-dev-id>`,
 * as `{ id, css }`. The server leaves out what is not in the project.
 */
export function probableFile(el, { mode, path, styles = [] }) {
  if (mode === 'static') {
    try {
      const page = decodeURIComponent(path).replace(/^\/+/, '')
      if (page === '' || page.endsWith('/')) return `${page}index.html`
      return /\.html?$/i.test(page) ? page : null
    } catch {
      return null
    }
  }
  for (let node = el; node; node = node.parentElement) {
    const file = writtenIn(node) ?? markedByAstro(node, styles)
    if (typeof file === 'string' && file) return file
  }
  return null
}

/** Where an arrow leads: the parent, the first child, or a sibling. The same element when there is nowhere to go. */
export function step(el, key) {
  if (key === 'ArrowDown') return seenChildren(el)[0] ?? el
  if (/^(BODY|HTML)$/i.test(el.tagName) || !el.parentElement) return el
  if (key === 'ArrowUp') return el.parentElement
  const siblings = [...el.parentElement.children].filter(s => s === el || isSeen(s))
  return siblings[siblings.indexOf(el) + (key === 'ArrowLeft' ? -1 : 1)] ?? el
}

/** Who may tell the box which element it is about: whoever holds it. Safari names the box itself when its holder is of its own origin. */
export const isHolder = ({ source, origin }, o) => origin === o.origin && (source === o.parent || (o.inConsole && source === o.self))

const SLIP = 10 // a finger lets go near where it touched, never on the very point

/** A touch that stayed where it was, in pixels of the screen; otherwise it moved the page. */
export const isTap = (down, up) => Math.hypot(up.x - down.x, up.y - down.y) < SLIP

/** Safari, and every browser of the iPhone: what one port keeps, a page of another port that holds it does not see. */
export const separatesPorts = vendor => vendor.startsWith('Apple')

/** What to do to pick, as it is done here: with a finger, or with a mouse and a keyboard. */
export const pickHint = () => (matchMedia('(pointer: coarse)').matches ? 'pick.hint.touch' : 'pick.hint')
