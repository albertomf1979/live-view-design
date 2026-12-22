// Half-written documents: what a view can paint while Claude is still writing.
// Pure string functions with no Node or DOM, shared by the server and the mod.

export const LIVE_LIMIT = 2 * 1024 * 1024

const KINDS = { html: 'html', htm: 'html', css: 'css' }
const CODE = new Set(['scss', 'js', 'jsx', 'ts', 'tsx', 'vue', 'svelte', 'astro', 'mdx'])
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])
const RAW = new Set(['script', 'style', 'textarea', 'title'])
// Elements a new one of the same family closes by itself (<li>a<li>b): closing both would leave an empty one.
const SIBLINGS = { p: ['p'], li: ['li'], dt: ['dt', 'dd'], dd: ['dt', 'dd'], option: ['option'], tr: ['tr'], td: ['td', 'th'], th: ['td', 'th'] }

/** What a file is live as: painted in the page (html, css), shown as code in the panel, or nothing. */
export function liveKind(path) {
  const ext = String(path).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]
  if (!ext) return null
  return KINDS[ext] ?? (CODE.has(ext) ? 'code' : null)
}

/** UTF-8 size in bytes, without TextEncoder (the mod has none it can count on). */
export function utf8Length(s) {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++ }
    else n += 3
  }
  return n
}

// The index of the `>` that ends the tag opened at `lt`, quotes in attributes respected; -1 if not there yet.
function tagEnd(s, lt) {
  let quote = ''
  for (let i = lt + 1; i < s.length; i++) {
    const ch = s[i]
    if (quote) { if (ch === quote) quote = '' }
    else if (ch === '"' || ch === "'") quote = ch
    else if (ch === '>') return i
  }
  return -1
}

/** Closes what a fragment left open, so it can be put inside a document; an unfinished tag or comment at the end is dropped. */
export function closeOpenTags(fragment) {
  const s = String(fragment)
  const stack = []
  let out = s
  let i = 0
  while (i < s.length) {
    const lt = s.indexOf('<', i)
    if (lt < 0) break
    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4)
      if (end < 0) { out = s.slice(0, lt); break }
      i = end + 3
      continue
    }
    const next = s[lt + 1]
    if (next === undefined) { out = s.slice(0, lt); break }
    if (next !== '/' && next !== '!' && !/[a-zA-Z]/.test(next)) { i = lt + 1; continue } // a < in text
    const gt = tagEnd(s, lt)
    if (gt < 0) { out = s.slice(0, lt); break }
    i = gt + 1
    if (next === '!') continue // doctype
    const name = s.slice(lt + (next === '/' ? 2 : 1)).match(/^[a-zA-Z][a-zA-Z0-9-]*/)?.[0]?.toLowerCase()
    if (!name) continue
    if (next === '/') {
      const at = stack.lastIndexOf(name)
      if (at >= 0) stack.length = at // a stray closing tag stays as it is
      continue
    }
    if (VOID.has(name) || s[gt - 1] === '/') continue
    if (SIBLINGS[name]?.includes(stack.at(-1))) stack.pop()
    stack.push(name)
    if (RAW.has(name)) {
      const close = s.toLowerCase().indexOf(`</${name}`, i)
      if (close < 0) break // its text runs to the end; closed below
      i = close
    }
  }
  return out + stack.reverse().map(n => `</${n}>`).join('')
}

/** The complete part of a style sheet: up to the last `}` or `;` at the top level, ignoring comments and strings. */
export function completeCss(css) {
  const s = String(css)
  let depth = 0, cut = 0
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch === '/' && s[i + 1] === '*') {
      const end = s.indexOf('*/', i + 2)
      if (end < 0) break
      i = end + 1
    } else if (ch === '"' || ch === "'") {
      let j = i + 1
      while (j < s.length && s[j] !== ch) j += s[j] === '\\' ? 2 : 1
      if (j >= s.length) break
      i = j
    } else if (ch === '{') depth++
    else if (ch === '}') { if (depth > 0) depth--; if (depth === 0) cut = i + 1 }
    else if (ch === ';' && depth === 0) cut = i + 1
  }
  return s.slice(0, cut)
}

/** How many rules a style sheet has: blocks that hold declarations, not other blocks. */
export function countRules(css) {
  const s = String(css)
  const hasChild = []
  let rules = 0
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch === '/' && s[i + 1] === '*') { const end = s.indexOf('*/', i + 2); if (end < 0) break; i = end + 1 }
    else if (ch === '"' || ch === "'") { let j = i + 1; while (j < s.length && s[j] !== ch) j += s[j] === '\\' ? 2 : 1; i = j }
    else if (ch === '{') { if (hasChild.length) hasChild[hasChild.length - 1] = true; hasChild.push(false) }
    else if (ch === '}' && hasChild.length) { if (!hasChild.pop()) rules++ }
  }
  return rules
}

/** In a document whose last <style> is still open, keeps only its complete rules (no half rule repaints the page). */
export function trimOpenStyle(html) {
  const s = String(html)
  const lower = s.toLowerCase()
  const open = lower.lastIndexOf('<style')
  if (open < 0 || lower.indexOf('</style', open) >= 0) return s
  const gt = tagEnd(s, open)
  if (gt < 0) return s.slice(0, open)
  return s.slice(0, gt + 1) + completeCss(s.slice(gt + 1))
}

/** The base with `old` replaced by `text`, or null when `old` is not there, or is there more than once without replaceAll. */
export function applyEdit(base, old, text, replaceAll) {
  if (typeof base !== 'string' || typeof old !== 'string' || typeof text !== 'string') return null
  if (old === '') return base === '' ? text : null
  const at = base.indexOf(old)
  if (at < 0) return null
  if (replaceAll) return base.split(old).join(text)
  if (base.indexOf(old, at + old.length) >= 0) return null
  return base.slice(0, at) + text + base.slice(at + old.length)
}

// 'styles' while there is nothing to paint yet (the head, its styles, an empty body): the view keeps what it had, or
// shows its own state, instead of a blank page. 'content' once the body has something to show.
function phaseOf(html) {
  const lower = html.toLowerCase()
  const body = lower.indexOf('<body')
  let from = 0 // a fragment with no head or body: all of it is content
  if (body >= 0) {
    const gt = tagEnd(lower, body)
    from = gt < 0 ? lower.length : gt + 1
  } else if (lower.includes('<head')) {
    const head = lower.indexOf('</head>')
    from = head >= 0 ? head + 7 : lower.length
  }
  const rest = lower
    .slice(from)
    .replace(/<(script|style|title|template)\b[\s\S]*?(<\/\1\s*>|$)/g, '')
    .replace(/<!--[\s\S]*?(-->|$)/g, '')
    .replace(/<!doctype[^>]*>?/g, '')
    .replace(/<\/?(html|head|body|link|meta|base)\b[^>]*>?/g, '')
  return /\S/.test(rest) ? 'content' : 'styles'
}

function styleRules(html) {
  let n = 0
  for (const m of html.matchAll(/<style[^>]*>([\s\S]*?)(?:<\/style|$)/gi)) n += countRules(m[1])
  return n
}

/** What a view paints for one write in progress, or null when there is nothing honest to paint. */
export function buildLive({ kind, path, text, base = '', old, replaceAll = false }) {
  const type = liveKind(path)
  if (!type || typeof text !== 'string') return null
  const size = utf8Length(text)
  if (size > LIVE_LIMIT) return null
  if (type === 'code') return { type, size }
  const edit = kind === 'edit'
  if (edit && typeof old !== 'string') return null
  if (type === 'css') {
    const css = edit ? applyEdit(base, old, completeCss(text), replaceAll) : completeCss(text)
    if (css === null || css.length > LIVE_LIMIT) return null
    return { type, css, size }
  }
  const doc = edit ? applyEdit(base, old, closeOpenTags(trimOpenStyle(text)), replaceAll) : trimOpenStyle(text)
  if (doc === null || doc.length > LIVE_LIMIT) return null
  return { type, html: doc, phase: phaseOf(doc), size, rules: styleRules(doc) }
}
