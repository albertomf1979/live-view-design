// The mod's side of the link with the project's local server: the data folder, project.json, server.json and the API.
// Every call here is bounded and never throws: Live View Design must never get in Claude's way.
import type { EngineInterface } from 'claude-code'

import { API_PREFIX, TOKEN_HEADER, dataHome, normalizePath, projectDir, projectId } from '../shared/rules.mjs'
import type { Link, ProjectRecord } from '../types'

export type { Link, ProjectRecord }

type Engine = EngineInterface

export async function locate($: Engine): Promise<{ home: string; id: string; root: string }> {
  const root = normalizePath(await $.session.root())
  const home = dataHome({
    LIVE_VIEW_DESIGN_HOME: await $.env.get('LIVE_VIEW_DESIGN_HOME'),
    HOME: await $.env.get('HOME'),
    USERPROFILE: await $.env.get('USERPROFILE'),
  })
  return { home, id: projectId(root), root }
}

async function readJson($: Engine, path: string): Promise<unknown> {
  try {
    return JSON.parse(String(await $.fs.read(path)))
  } catch {
    return null
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export async function readProject($: Engine): Promise<ProjectRecord | null> {
  const { home, id } = await locate($)
  const value = await readJson($, `${projectDir(home, id)}/project.json`)
  return isRecord(value) ? (value as ProjectRecord) : null
}

/** Read, merge and write project.json through a temporary file, so the launcher and the server never read half of it. */
export async function writeProject($: Engine, patch: Partial<ProjectRecord>): Promise<void> {
  const { home, id, root } = await locate($)
  const file = `${projectDir(home, id)}/project.json`
  const before = await readJson($, file)
  const merged: Record<string, unknown> = { root, ...(isRecord(before) ? before : {}), ...patch }
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key]
  const tmp = `${file}.mod.tmp`
  await $.fs.write(tmp, `${JSON.stringify(merged, null, 2)}\n`)
  await $.fs.rename(tmp, file)
}

/**
 * How the view is opened: through the console's /open, which keeps the person's key on the console's side and goes on to
 * the page, so comments can be written from it. Without a key there is nothing to keep: the page itself.
 */
export function entryUrl(link: Link): string {
  return link.consoleUrl && link.consoleKey ? `${link.consoleUrl}open#k=${link.consoleKey}` : `${link.url}/`
}

/** The console with its key, at `go` (a checkpoint's id, or «checkpoints») when asked. */
export function consoleLink(link: Link, go?: string): string {
  const base = link.consoleUrl ?? `${link.url}${API_PREFIX}/`
  const parts = [link.consoleKey && `k=${link.consoleKey}`, go && `go=${encodeURIComponent(go)}`].filter(Boolean)
  return parts.length ? `${base}#${parts.join('&')}` : base
}

async function healthy($: Engine, link: Link): Promise<boolean> {
  try {
    const res = await $.http.fetch(`${link.url}${API_PREFIX}/api/health`, { headers: { [TOKEN_HEADER]: link.token }, timeoutMs: 500 })
    if (!res.ok) return false
    const body: unknown = JSON.parse(res.text)
    return isRecord(body) && body.ok === true && normalizePath(String(body.root)) === link.root
  } catch {
    return false
  }
}

/** The project's server, if one answers: server.json read every 250 ms for up to `waitMs`, confirmed by health. */
export async function readLink($: Engine, { waitMs = 0 }: { waitMs?: number } = {}): Promise<Link | null> {
  const { home, id, root } = await locate($)
  const file = `${projectDir(home, id)}/server.json`
  const deadline = (await $.clock.now()) + waitMs
  for (;;) {
    const rec = await readJson($, file)
    if (isRecord(rec) && Number.isInteger(rec.port) && typeof rec.token === 'string') {
      const port = rec.port as number
      const link: Link = { url: `http://127.0.0.1:${port}`, port, token: rec.token, root }
      if (typeof rec.consoleKey === 'string') link.consoleKey = rec.consoleKey
      if (Number.isInteger(rec.consolePort)) link.consoleUrl = `http://127.0.0.1:${rec.consolePort as number}${API_PREFIX}/`
      if (await healthy($, link)) return link
    }
    if ((await $.clock.now()) >= deadline) return null
    await $.clock.sleep(250)
  }
}

/** POST to the server's API with the token: how it answered, or null when it could not be reached. Never throws. */
export async function postRaw($: Engine, link: Link, path: string, body: object, { timeoutMs = 1000 }: { timeoutMs?: number } = {}): Promise<{ ok: boolean; status: number; text: string } | null> {
  try {
    const res = await $.http.fetch(`${link.url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TOKEN_HEADER]: link.token },
      body: JSON.stringify(body),
      timeoutMs,
    })
    return { ok: res.ok, status: res.status, text: res.text }
  } catch {
    return null
  }
}

/** POST to the server's API with the token; the parsed answer, or null on any failure. Never throws. */
export async function post($: Engine, link: Link, path: string, body: object, opts: { timeoutMs?: number } = {}): Promise<unknown> {
  const res = await postRaw($, link, path, body, opts)
  if (!res?.ok) return null
  try {
    return JSON.parse(res.text || 'null') ?? true
  } catch {
    return null
  }
}

/** GET from the server's API with the token; null on any failure. Never throws. */
export async function getJson($: Engine, link: Link, path: string, { timeoutMs = 5000 }: { timeoutMs?: number } = {}): Promise<Record<string, unknown> | null> {
  try {
    const res = await $.http.fetch(`${link.url}${path}`, { headers: { [TOKEN_HEADER]: link.token }, timeoutMs })
    const body: unknown = res.ok ? JSON.parse(res.text) : null
    return isRecord(body) ? body : null
  } catch {
    return null
  }
}

export async function getStatus($: Engine, link: Link): Promise<Record<string, unknown> | null> {
  return getJson($, link, `${API_PREFIX}/api/status`, { timeoutMs: 1000 })
}

/** The note the launcher leaves when it could not start a server (an old Node). */
export async function readLauncherError($: Engine): Promise<{ code: string; version: string } | null> {
  const { home } = await locate($)
  const value = await readJson($, `${home}/launcher-error.json`)
  return isRecord(value) && typeof value.code === 'string' ? { code: value.code, version: String(value.version ?? '') } : null
}
