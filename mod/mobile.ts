// The phone's access, as the panel shows it: the server opens and closes the door (server/door.mjs), and
// tells every session of the project to ask again when it changes. The link goes to the panel only, never to the conversation.
import type { EngineInterface } from 'claude-code'
import { atom, read, update } from 'claude-code'

import { API_PREFIX } from '../shared/rules.mjs'
import { t } from '../shared/strings.mjs'
import { getJson, post } from './link'
import type { Link, Mobile } from '../types'

type Engine = EngineInterface

const linkState = atom({ plugin: 'live-view-design', key: 'link' } as const, null as Link | null)
const langState = atom({ plugin: 'live-view-design', key: 'lang' } as const, 'en' as 'es' | 'en')
const mobileState = atom({ plugin: 'live-view-design', key: 'mobile' } as const, null as Mobile | null)

const PATH = `${API_PREFIX}/api/mobile`
const OPEN_TIMEOUT_MS = 5000

const isMobile = (value: unknown): value is Mobile => typeof value === 'object' && value !== null && typeof (value as Mobile).open === 'boolean'

/** Opens it, or finds it open: the same link, with its half hour from now. `reason` says why it could not be. */
export async function openMobile($: Engine): Promise<Mobile> {
  const link = await read($, linkState)
  const got = link && (await post($, link, PATH, { on: true }, { timeoutMs: OPEN_TIMEOUT_MS }))
  const now: Mobile = isMobile(got) ? got : { open: false, reason: 'failed' }
  await update($, mobileState, () => now)
  return now
}

export async function closeMobile($: Engine): Promise<void> {
  const link = await read($, linkState)
  const got = link && (await post($, link, PATH, { on: false }, { timeoutMs: OPEN_TIMEOUT_MS }))
  // Without an answer nobody knows that it closed, and the panel does not say so.
  if (!isMobile(got)) return $.ui.toast(t(await read($, langState), 'console.down'))
  await update($, mobileState, () => got)
}

/** The door as it is now; on any failure, what was known stays. Why it closed is told where it was seen open. */
export async function refreshMobile($: Engine): Promise<void> {
  const link = await read($, linkState)
  const now = link && (await getJson($, link, PATH))
  if (isMobile(now)) await update($, mobileState, was => (now.open || was?.open ? now : was))
}

const SAYS: Record<string, string> = { idle: 'mobile.closed.idle', network: 'mobile.closed.network', 'no-network': 'mobile.noNetwork', failed: 'mobile.failed' }

/** What to tell of a door that is not open: why it could not be opened, or why it closed without being asked to. */
export const mobileNotice = (mobile: Mobile | null): string | null => (mobile && !mobile.open && SAYS[mobile.reason ?? mobile.closed ?? '']) || null
