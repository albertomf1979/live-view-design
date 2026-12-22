// Turns the page in view into the next version of itself, in place. Children are matched by identity (the same id, or
// with no id the same tag and class), not by position, so an image or a video that stays is the same node and does
// not restart when an Edit takes out what was before it. Two kinds of node are never touched: <script>,
// which must not run twice (and those from DOMParser never run), and the plugin's own nodes, marked data-lvd.

const ELEMENT = 1

const kept = node => node.nodeType === ELEMENT && (node.tagName === 'SCRIPT' || node.hasAttribute('data-lvd'))
const idOf = node => node.getAttribute('id') || ''

/** The same element (or the same kind of text node) in both versions. */
function identical(a, b) {
  if (a.nodeType !== b.nodeType) return false
  if (a.nodeType !== ELEMENT) return true
  if (a.tagName !== b.tagName) return false
  if (idOf(a) || idOf(b)) return idOf(a) === idOf(b)
  return (a.getAttribute('class') || '') === (b.getAttribute('class') || '')
}

/** Close enough to change in place: the same tag and no id that says otherwise. */
const similar = (a, b) => a.nodeType === ELEMENT && a.tagName === b.tagName && idOf(a) === idOf(b)

/** A copy of a new node, less its scripts: they would sit dead in the page and hide that it needs a real load. */
function importWithoutScripts(doc, node) {
  const copy = doc.importNode(node, true)
  const drop = parent => {
    for (const child of [...parent.childNodes]) {
      if (child.nodeType === ELEMENT && child.tagName === 'SCRIPT') parent.removeChild(child)
      else drop(child)
    }
  }
  drop(copy)
  return copy
}

function syncAttributes(from, to) {
  for (const { name } of [...from.attributes]) if (!to.hasAttribute(name)) from.removeAttribute(name)
  for (const { name, value } of [...to.attributes]) if (from.getAttribute(name) !== value) from.setAttribute(name, value)
}

/** @param {Node} from the node in view, changed in place @param {Node} to the next version @param {Document} doc */
export function morph(from, to, doc) {
  if (from.nodeType !== ELEMENT) {
    if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue
    return
  }
  syncAttributes(from, to)
  if (from.tagName === 'TEMPLATE') return
  const wanted = [...to.childNodes].filter(node => !kept(node)) // a script in the new version would not run anyway
  let cursor = from.firstChild
  for (let i = 0; i < wanted.length; i++) {
    const want = wanted[i]
    while (cursor && kept(cursor)) cursor = cursor.nextSibling
    let match = null
    if (want.nodeType === ELEMENT) {
      for (let node = cursor; node && !match; node = node.nextSibling) if (!kept(node) && identical(node, want)) match = node
      // No exact match: change the node in view in place, unless the new version wants it further on.
      if (!match && cursor && similar(cursor, want) && !wanted.slice(i + 1).some(later => identical(cursor, later))) match = cursor
    } else if (cursor && identical(cursor, want)) match = cursor
    if (!match) from.insertBefore(importWithoutScripts(doc, want), cursor)
    else {
      if (match === cursor) cursor = cursor.nextSibling
      else from.insertBefore(match, cursor)
      morph(match, want, doc)
    }
  }
  for (let node = cursor; node; ) {
    const next = node.nextSibling
    if (!kept(node)) from.removeChild(node)
    node = next
  }
}
