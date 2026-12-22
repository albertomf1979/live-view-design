// A minimal DOM with what morph() and the picking logic use, for tests outside the browser. Not an HTML parser: trees are built with el()
// and text().

class FakeNode {
  constructor(nodeType) {
    this.nodeType = nodeType
    this.childNodes = []
    this.parentNode = null
  }
  get firstChild() { return this.childNodes[0] ?? null }
  get nextSibling() {
    const siblings = this.parentNode?.childNodes
    return siblings ? siblings[siblings.indexOf(this) + 1] ?? null : null
  }
  insertBefore(node, ref) {
    if (node.parentNode) node.parentNode.removeChild(node)
    const at = ref ? this.childNodes.indexOf(ref) : -1
    if (ref && at === -1) throw new Error('insertBefore: ref is not a child')
    this.childNodes.splice(at === -1 ? this.childNodes.length : at, 0, node)
    node.parentNode = this
    return node
  }
  appendChild(node) { return this.insertBefore(node, null) }
  removeChild(node) {
    const at = this.childNodes.indexOf(node)
    if (at === -1) throw new Error('removeChild: not a child')
    this.childNodes.splice(at, 1)
    node.parentNode = null
    return node
  }
  replaceChild(node, old) {
    this.insertBefore(node, old)
    return this.removeChild(old)
  }
}

class FakeText extends FakeNode {
  constructor(value) {
    super(3)
    this.nodeValue = value
  }
  clone() { return new FakeText(this.nodeValue) }
}

class FakeElement extends FakeNode {
  constructor(tagName) {
    super(1)
    this.tagName = tagName.toUpperCase()
    this.attributes = []
  }
  get id() { return this.getAttribute('id') ?? '' }
  get parentElement() { return this.parentNode }
  get children() { return this.childNodes.filter(n => n.nodeType === 1) }
  /** The topmost element stands for the document. */
  get ownerDocument() {
    let top = this
    while (top.parentNode) top = top.parentNode
    return { querySelectorAll: selector => descend(top).filter(node => matches(node, selector)) }
  }
  get className() { return this.getAttribute('class') ?? '' }
  hasAttribute(name) { return this.attributes.some(a => a.name === name) }
  getAttribute(name) { return this.attributes.find(a => a.name === name)?.value ?? null }
  setAttribute(name, value) {
    const found = this.attributes.find(a => a.name === name)
    if (found) found.value = String(value)
    else this.attributes.push({ name, value: String(value) })
  }
  removeAttribute(name) { this.attributes = this.attributes.filter(a => a.name !== name) }
  clone() {
    const copy = new FakeElement(this.tagName)
    for (const { name, value } of this.attributes) copy.setAttribute(name, value)
    for (const child of this.childNodes) copy.appendChild(child.clone())
    return copy
  }
}

const descend = node => [node, ...node.children.flatMap(descend)]

/** Selectors as selectorFor writes them: `#id` or `tag.class:nth-of-type(n)`, joined by ` > `. Anything else is an error. */
function matches(node, selector) {
  const steps = selector.split(' > ')
  for (let i = steps.length - 1; i >= 0; i--, node = node.parentNode) {
    if (!node) return false
    const m = steps[i].match(/^(?:#([\p{L}\p{N}_-]+)|([a-z][a-z0-9-]*)((?:\.[\p{L}\p{N}_-]+)*)(?::nth-of-type\((\d+)\))?)$/u)
    if (!m) throw new Error(`not a selector of selectorFor: ${steps[i]}`)
    const [, id, tag, classes, nth] = m
    if (id !== undefined) {
      if (node.id !== id) return false
      continue
    }
    const own = node.className.split(/\s+/)
    if (node.tagName.toLowerCase() !== tag || !classes.split('.').filter(Boolean).every(c => own.includes(c))) return false
    if (nth && (node.parentNode?.children.filter(n => n.tagName === node.tagName).indexOf(node) ?? 0) + 1 !== Number(nth)) return false
  }
  return true
}

/** el('div#a.b.c', { 'data-x': '1' }, ...children) */
export function el(selector, attrs = {}, ...children) {
  const [, tag, rest = ''] = selector.match(/^([a-z0-9-]+)(.*)$/i)
  const node = new FakeElement(tag)
  const id = rest.match(/#([\w-]+)/)
  if (id) node.setAttribute('id', id[1])
  const classes = [...rest.matchAll(/\.([\w-]+)/g)].map(m => m[1])
  if (classes.length) node.setAttribute('class', classes.join(' '))
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value)
  for (const child of children) node.appendChild(child)
  return node
}

export const text = value => new FakeText(value)

export const doc = { importNode: (node, deep) => (deep ? node.clone() : node.clone()) }

/** A compact picture of a tree, to compare whole results: 'p.lead("a")' */
export function describe(node) {
  if (node.nodeType === 3) return JSON.stringify(node.nodeValue)
  const id = node.getAttribute('id') ? '#' + node.getAttribute('id') : ''
  const cls = node.getAttribute('class') ? '.' + node.getAttribute('class').split(' ').join('.') : ''
  const kids = node.childNodes.map(describe).join(' ')
  return `${node.tagName.toLowerCase()}${id}${cls}${kids ? `(${kids})` : ''}`
}
