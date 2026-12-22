// Replays a recorded stream (tests/fixtures/stream/*.mjs) against a running live server, as the mod would send it.
// Not part of the automated tests: it is for checking live painting by hand and measuring latency without spending quota.
//
//   node tests/tools/replay.mjs <fixture.mjs> <project root> [--path index.html] [--cut-at 0.5] [--speed 1]
//
// Every 50 ms it sends what is new of the text, with `at` set to when the newest chunk "arrived". At the end it writes
// the file as the tool would (so the watcher reports the save), then ends the call with `ok`; with --cut-at it stops at
// that fraction of the chunks and ends the call with `cut` instead, writing nothing.
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createArgsReader } from '../../shared/partial-json.mjs'
import { applyEdit } from '../../shared/live-doc.mjs'
import { dataHome, normalizePath, projectId, API_PREFIX, TOKEN_HEADER } from '../../shared/rules.mjs'
import { paths, readJson } from '../../server/home.mjs'

const args = process.argv.slice(2)
const flag = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback }
const [fixtureFile, rootArg] = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'))
if (!fixtureFile || !rootArg) {
  console.error('usage: node tests/tools/replay.mjs <fixture.mjs> <project root> [--path index.html] [--cut-at 0.5] [--speed 1]')
  process.exit(2)
}
const root = normalizePath(resolve(rootArg))
const fixture = (await import(pathToFileURL(resolve(fixtureFile)).href)).default
const path = flag('--path', fixture.input.file_path)
const cutAt = flag('--cut-at') === undefined ? null : Number(flag('--cut-at'))
const speed = Number(flag('--speed', '1')) || 1
const server = await readJson(paths(dataHome(process.env), projectId(root)).server)
if (!server?.port) { console.error(`no live server for ${root}: start it first (node bin/start.mjs --activate --root ${root})`); process.exit(1) }

const api = `http://127.0.0.1:${server.port}${API_PREFIX}/api/live`
const send = async body => {
  const res = await fetch(api, { method: 'POST', headers: { 'content-type': 'application/json', [TOKEN_HEADER]: String(server.token) }, body: JSON.stringify(body) })
  if (!res.ok) throw new Error(`live: HTTP ${res.status}`)
  return res.json()
}

const id = `replay_${Date.now()}`
const kind = fixture.tool === 'Edit' ? 'edit' : 'write'
const field = kind === 'edit' ? 'new_string' : 'content'
const reader = createArgsReader()
const chunks = cutAt === null ? fixture.chunks : fixture.chunks.slice(0, Math.max(1, Math.round(fixture.chunks.length * cutAt)))
let sent = 0, oldSent = false, lastAt = Date.now(), batches = 0

async function flush(ends = []) {
  const text = String(reader.fields[field] ?? '')
  const old = reader.done.has('old_string') ? String(reader.fields.old_string) : undefined
  const ready = kind === 'write' ? reader.done.has('file_path') : old !== undefined
  const deltas = ready && (text.length > sent || (old !== undefined && !oldSent))
    ? [{ id, path, kind, from: sent, append: text.slice(sent), ...(old !== undefined ? { old } : {}), ...(reader.fields.replace_all === true ? { replaceAll: true } : {}), at: lastAt }]
    : []
  if (!deltas.length && !ends.length) return
  const { resync } = await send({ deltas, ends })
  batches++
  if (resync.includes(id)) sent = 0
  else if (deltas.length) { sent = text.length; oldSent = old !== undefined }
}

const start = Date.now()
const ticker = setInterval(() => { flush().catch(err => console.error(err.message)) }, 50)
for (const [ms, json] of chunks) {
  const wait = start + ms / speed - Date.now()
  if (wait > 0) await new Promise(r => setTimeout(r, wait))
  reader.push(json)
  lastAt = Date.now()
}
clearInterval(ticker)
await flush()

if (cutAt !== null) {
  await send({ deltas: [], ends: [{ id, how: 'cut' }] })
  console.log(`cut at ${chunks.length}/${fixture.chunks.length} chunks after ${Date.now() - start} ms; ${batches} batches`)
} else {
  const file = join(root, path)
  await mkdir(dirname(file), { recursive: true })
  if (kind === 'write') await writeFile(file, fixture.input.content)
  else {
    const saved = await readFile(file, 'utf8')
    const edited = applyEdit(saved, fixture.input.old_string, fixture.input.new_string, fixture.input.replace_all === true)
    if (edited === null) console.error('the edit does not apply to the saved file: nothing written')
    else await writeFile(file, edited)
  }
  await send({ deltas: [], ends: [{ id, how: 'ok' }] })
  console.log(`saved ${path} after ${Date.now() - start} ms; ${batches} batches`)
}
