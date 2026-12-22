// Incremental reader for a tool's streamed JSON arguments.
// The model streams a flat object in pieces cut anywhere, even inside an escape. This reader looks at each
// character once and keeps the top-level string and boolean fields as far as they have arrived; nested
// values, numbers and null are skipped. It never throws: unreadable input just stops it.

const WS = ' \t\n\r'
const ESCAPES = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }

export function createArgsReader() {
  const fields = {}
  const done = new Set()
  let state = 'start'
  let key = ''        // the key being read, or the key whose value is being read
  let text = ''       // the string being read (a key or a value)
  let esc = false     // after a backslash
  let hex = null      // the digits of a \uXXXX escape, while they arrive
  let high = ''       // a high surrogate from an escape, waiting for its low half
  let literal = ''    // true / false / null as they arrive
  let depth = 0, inString = false, nestedEsc = false

  // One decoded code unit into the string being read; an escaped surrogate pair is only added whole.
  function add(unit) {
    const code = unit.charCodeAt(0)
    if (high) {
      if (code >= 0xdc00 && code <= 0xdfff) { text += high + unit; high = ''; return }
      text += high; high = ''
    }
    if (code >= 0xd800 && code <= 0xdbff && hex !== null) { high = unit; return }
    text += unit
  }

  // Reads string characters until the closing quote. Returns true when the string ended.
  function readString(ch) {
    if (hex !== null) {
      hex += ch
      if (hex.length === 4) { const n = parseInt(hex, 16); if (!Number.isNaN(n)) add(String.fromCharCode(n)); hex = null }
      return false
    }
    if (esc) {
      esc = false
      if (ch === 'u') hex = ''
      else add(ESCAPES[ch] ?? ch)
      return false
    }
    if (ch === '\\') { esc = true; return false }
    if (ch === '"') { if (high) { text += high; high = '' } return true }
    add(ch)
    return false
  }

  function step(ch) {
    switch (state) {
      case 'start':
        if (ch === '{') state = 'key-or-end'
        else if (!WS.includes(ch)) state = 'dead'
        return
      case 'key-or-end':
        if (ch === '"') { state = 'key'; text = '' }
        else if (ch === '}') state = 'end'
        else if (ch !== ',' && !WS.includes(ch)) state = 'dead'
        return
      case 'key':
        if (readString(ch)) { key = text; state = 'colon' }
        return
      case 'colon':
        if (ch === ':') state = 'value'
        else if (!WS.includes(ch)) state = 'dead'
        return
      case 'value':
        if (WS.includes(ch)) return
        if (ch === '"') { state = 'string'; text = ''; fields[key] = '' }
        else if (ch === '{' || ch === '[') { state = 'nested'; depth = 1; inString = false; nestedEsc = false }
        else if (ch === 't' || ch === 'f' || ch === 'n') { state = 'literal'; literal = ch }
        else state = 'number'
        return
      case 'string':
        if (readString(ch)) { fields[key] = text; done.add(key); state = 'after' }
        else fields[key] = text
        return
      case 'literal':
        if (/[a-z]/.test(ch)) { literal += ch; return }
        if (literal === 'true' || literal === 'false') { fields[key] = literal === 'true'; done.add(key) }
        state = 'after'
        step(ch)
        return
      case 'number':
        if (ch === ',' || ch === '}' || WS.includes(ch)) { state = 'after'; step(ch) }
        return
      case 'nested':
        if (inString) {
          if (nestedEsc) nestedEsc = false
          else if (ch === '\\') nestedEsc = true
          else if (ch === '"') inString = false
        } else if (ch === '"') inString = true
        else if (ch === '{' || ch === '[') depth++
        else if (ch === '}' || ch === ']') { if (--depth === 0) state = 'after' }
        return
      case 'after':
        if (ch === ',') state = 'key-or-end'
        else if (ch === '}') state = 'end'
        else if (!WS.includes(ch)) state = 'dead'
        return
      default: // 'end' and 'dead' ignore the rest
    }
  }

  return {
    push(json) {
      if (typeof json !== 'string' || state === 'end' || state === 'dead') return
      for (let i = 0; i < json.length; i++) step(json[i])
    },
    get fields() { return fields },
    get done() { return done },
  }
}
