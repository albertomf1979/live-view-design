// What the person does, sent to the session: with the console's key, from the console's own origin.
import { consoleKey } from '/__lvd/key.mjs'
import { CONSOLE_HEADER } from '/__lvd/shared/rules.mjs'

let key = consoleKey()
export let canAct = Boolean(key)

/** A link to a page already open: its key is the one of the server that is running. */
export function renewKey() {
  key = consoleKey()
  canAct = Boolean(key)
}

/** A request with the person's key; the answer, or null when nobody answers. */
export async function ask(route, body) {
  const how = body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }
  return fetch(`/__lvd/api/${route}`, { ...how, cache: 'no-store', headers: { [CONSOLE_HEADER]: key, ...(body === undefined ? {} : { 'content-type': 'application/json' }) } }).catch(() => null)
}

/** Sends one action. '' once a session has it; otherwise the text that says why not (403: the key of another start). */
export async function act(action) {
  const res = await ask('console', action)
  return res?.status === 202 ? '' : res?.status === 403 ? 'console.noKey' : 'console.notConnected'
}
