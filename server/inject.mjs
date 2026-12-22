// Puts the page script into served HTML (never into the person's files) and builds the small status pages.
import { API_PREFIX, SHOT_AGENT } from '../shared/rules.mjs'

const MARK = `src="${API_PREFIX}/page.js`

/** What the page script cannot know by itself goes in its address: `status` of a page that failed, `reload` if nobody else reloads it. */
export function pageScriptTag(mode, { status, reload } = {}) {
  return `<script type="module" src="${API_PREFIX}/page.js?mode=${mode}${status ? `&status=${status}` : ''}${reload ? '&reload=1' : ''}"></script>`
}

/** A request of the browser that makes the captures: its page goes as it is, so it never counts as a view. */
export const isShot = req => String(req.headers['user-agent'] ?? '').includes(SHOT_AGENT)

/** Insert the tag as the first child of <head>, else right after <html>, else at the start; never twice. */
export function injectScript(html, mode, told) {
  if (html.includes(MARK)) return html
  const tag = pageScriptTag(mode, told)
  const head = /<head(\s[^>]*)?>/i.exec(html)
  const anchor = head ?? /<html(\s[^>]*)?>/i.exec(html)
  if (!anchor) return tag + html
  const at = anchor.index + anchor[0].length
  return html.slice(0, at) + tag + html.slice(at)
}

export function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

/** A plain, light status page, with the page script so the view stays live. */
export function statusPage({ lang, text, mode, refreshSeconds }) {
  const refresh = refreshSeconds ? `<meta http-equiv="refresh" content="${refreshSeconds}">` : ''
  return injectScript(
    `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lvd-status" content="1">${refresh}<title>Live View Design</title></head>` +
      `<body style="font:16px/1.5 system-ui,sans-serif;color:#1a1a1a;background:#fff;margin:3rem auto;max-width:36rem;padding:0 1rem"><p>${escapeHtml(text)}</p></body></html>`,
    mode,
  )
}
