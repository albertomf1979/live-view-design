// The console's key in the browser: it arrives in a link's fragment, which never reaches a server or a log, and stays
// in the console's own origin, which the designed page cannot read. It travels only in the console's header.
const STORE = 'lvd-key'

/**
 * What the link asked to open (`go`), taken out of the address together with the key: an address is seen and copied. Where the
 * browser keeps nothing, the key stays in it, or a reload would lose it.
 */
export function takeLink() {
  const said = new URLSearchParams(location.hash.slice(1))
  let isKept = false
  try { isKept = localStorage.getItem(STORE) !== null } catch {}
  if (isKept || !said.has('k')) history.replaceState(null, '', location.pathname + location.search)
  return said.get('go')
}

/** The key of the link, kept for the next time; without one in the link, the kept one. */
export function consoleKey() {
  const given = new URLSearchParams(location.hash.slice(1)).get('k')
  try {
    if (given) localStorage.setItem(STORE, given)
    return given ?? localStorage.getItem(STORE) ?? ''
  } catch {
    return given ?? '' // a browser that keeps nothing: the key lasts as long as the page
  }
}
