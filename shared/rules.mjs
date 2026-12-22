// Pure rules shared by the mod, the launcher, the local server and the page script.
// No imports: this file must load in the mod's sandbox (no Node) and in the browser.

export const VISUAL_EXTENSIONS = Object.freeze(['.html', '.htm', '.css', '.scss', '.js', '.jsx', '.ts', '.tsx', '.vue', '.svelte', '.astro', '.mdx'])
/** What a checkpoint keeps: the code of the page, in every form it is written, and the drawings Claude writes as text. */
export const CHECKPOINT_EXTENSIONS = Object.freeze([...VISUAL_EXTENSIONS, '.mjs', '.cjs', '.less', '.sass', '.svg'])
/** Folders a command fills without anyone designing in them: dependencies and build output (hidden ones are skipped too). */
export const SKIPPED_DIRS = Object.freeze(['node_modules', 'dist', 'build', 'out', 'coverage'])
export const API_PREFIX = '/__lvd'
export const TOKEN_HEADER = 'x-lvd-token'
/** The console's own key: what lets it act. Never the token, never in the status. */
export const CONSOLE_HEADER = 'x-lvd-console'
/** Set on a phone by the link of the panel. It is ours: the project's dev server never sees it. */
export const DOOR_COOKIE = 'lvd-door'
/** Ends the user agent of the browser that makes the captures: what it loads is not a view. */
export const SHOT_AGENT = 'LiveViewDesign-Shot'
/** What the server's API speaks; health says it. The first ones said nothing (1); then came /api/live
 * (2); the inbox, the control state and the console's actions (3); the console's own port (4); the phone's access (5).
 * A launcher replaces a server that speaks another, so an update never leaves a session linked to an older one. */
export const PROTOCOL = 5
export const PORT_FIRST = 47100
export const PORT_SPAN = 800

/** Forward slashes, no repeated slashes, no trailing slash (except the root). */
export function normalizePath(p) {
  let s = String(p).replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1)
  return s
}

export function isVisualFile(path) {
  const name = normalizePath(path).split('/').pop().toLowerCase()
  const dot = name.lastIndexOf('.')
  return dot > 0 && VISUAL_EXTENSIONS.includes(name.slice(dot))
}

function comparable(p) {
  // One Unicode form for comparing and hashing: macOS hands out folder names decomposed (NFD), while a path typed
  // or written by Claude is usually precomposed (NFC). File system calls keep the path as it was given.
  const s = normalizePath(p).normalize('NFC')
  // Windows drive letters are case-insensitive.
  return /^[a-zA-Z]:/.test(s) ? s[0].toLowerCase() + s.slice(1) : s
}

export function isInside(root, path) {
  const r = comparable(root)
  const p = comparable(path)
  if (p === r) return true
  return p.startsWith(r === '/' ? '/' : r + '/')
}

function fnv1a32(text) {
  let h = 0x811c9dc5
  for (const byte of new TextEncoder().encode(text)) {
    h ^= byte
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

function slug(name) {
  const s = name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/g, '')
  return s || 'project'
}

/** Readable, stable id: "<slug of the folder name>-<8 hex digits of the path hash>". */
export function projectId(root) {
  const norm = comparable(root)
  const base = norm.split('/').filter(Boolean).pop() ?? ''
  return `${slug(base)}-${fnv1a32(norm).toString(16).padStart(8, '0')}`
}

export function basePort(id) {
  return PORT_FIRST + (fnv1a32(id) % PORT_SPAN)
}

/** The console's own port: another origin for the browser than the view, whose scripts are the designed page's. */
export function consoleBasePort(id) {
  return basePort(id) + PORT_SPAN
}

export function dataHome(env) {
  if (env.LIVE_VIEW_DESIGN_HOME) return normalizePath(env.LIVE_VIEW_DESIGN_HOME)
  const home = env.HOME || env.USERPROFILE || '.'
  return `${normalizePath(home)}/.live-view-design`
}

export function projectDir(home, id) {
  return `${normalizePath(home)}/projects/${id}`
}

/** UI language: the Claude Code setting when there is one, else the system locale; English by default. */
/**
 * The locale the environment states: LC_ALL, then LC_MESSAGES, then LANG (the POSIX order), skipping C and POSIX, which
 * say nothing about the person. Undefined when none does: then macOS is asked for its own preference.
 */
export function localeFromEnv(env) {
  for (const key of ['LC_ALL', 'LC_MESSAGES', 'LANG']) {
    const value = env?.[key]
    if (typeof value === 'string' && value && !/^(C|POSIX)([.@]|$)/i.test(value)) return value
  }
  return undefined
}

export function pickLang(setting, systemLocale) {
  const source = setting ?? systemLocale
  if (typeof source !== 'string' || source === '') return 'en'
  return /^(es\b|es[-_]|spa|espa[nñ]ol|spanish|castellano)/i.test(source) ? 'es' : 'en'
}
