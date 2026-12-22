// The console (/__lvd/): the live site, what Claude is doing, the comments, the activity and the checkpoints in one place
//, and Comment, Pause, Stop and Continue. Everything it shows is text or an image it asked
// for; nothing the project says is ever read as HTML.
import { act, canAct, renewKey } from '/__lvd/act.mjs'
import { activityOf, stateOf } from '/__lvd/console-logic.mjs'
import { createGallery } from '/__lvd/gallery.mjs'
import { takeLink } from '/__lvd/key.mjs'
import { createSite } from '/__lvd/live-site.mjs'
import { checkpointDay, checkpointTime, formatClock, formatSize, sessionLine, t } from '/__lvd/shared/strings.mjs'

const $ = id => document.getElementById(id)
const COMMENTS = 10
const DOWN_MS = 3000 // a restart of the server is shorter than this
const MARKS = {
  working: '<circle cx="7" cy="7" r="6" fill="#1b3a57"/>',
  paused: '<path d="M2 1h4v12H2zM8 1h4v12H8z" fill="#b3123b"/>',
  stopped: '<path d="M1 1h12v12H1z" fill="#b3123b"/>',
  idle: '<circle cx="7" cy="7" r="4" fill="#3b4854"/>',
  none: '<circle cx="7" cy="7" r="5.5" fill="none" stroke="#3b4854" stroke-width="2"/>',
}

// On a phone, or any other device: it came in by the address the panel gives, and what to do when it fails is there.
const isAway = !['127.0.0.1', 'localhost'].includes(location.hostname)

const now = { lang: 'en', control: null, viewUrl: '/', isDown: false }
let message = '' // what the last action answered, until the next one
const inFlight = new Set() // kinds being sent: a second press is the same one
let hasWarned = false
const tx = (key, vars) => t(now.lang, key, vars)

function say(key) {
  message = key
  drawForm()
}
const site = createSite({ now, say })
const gallery = createGallery({ now, say, onChoose: () => site.leave() })

function make(tag, className, text) {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (text !== undefined) el.textContent = text
  return el
}

function link(href, text = href) {
  const a = make('a', '', text)
  a.href = href
  a.target = '_blank'
  a.rel = 'noopener'
  return a
}
/** What is left of a half-written file: served with the view, not here. */
const halfOf = (path, text) => link(new URL(`/__lvd/api/partial?path=${encodeURIComponent(path)}`, now.viewUrl).href, text)

function reason(code) {
  const text = tx(`reason.${code ?? 'other'}`)
  return text.startsWith('reason.') ? tx('reason.other') : text
}

// ——— what Claude is doing, and what can be done about it ———

let drawnMark = ''
function drawState(status) {
  const { mark, key, vars, more } = stateOf(now.control, status.live)
  if (mark !== drawnMark) $('mark').innerHTML = MARKS[mark] // once: the beat starts again each time it is drawn
  drawnMark = mark
  $('mark').classList.toggle('beats', mark === 'working')
  const what = make('strong', '', tx(key, vars.time === undefined ? vars : { time: formatClock(vars.time) }))
  $('state').replaceChildren(what, ...(more ? [' ', tx(more.key, more.vars)] : []))
}

/** The buttons follow the state: Pause and Stop while Claude works, Continue in a pause or after a Stop. */
function drawForm() {
  $('act').hidden = !canAct
  document.querySelector('label[for="comment"]').textContent = tx('panel.comment')
  $('send').textContent = tx('panel.send')
  for (const id of ['pause', 'stop', 'continue']) $(id).lastElementChild.textContent = tx(`panel.${id}`)
  const c = now.control ?? {}
  const isLive = canAct && c.listening === true && !now.isDown
  const paused = c.paused ?? null
  const isStopped = !c.working && c.stoppedAt !== undefined
  if (isLive && message === 'console.notConnected') message = '' // a session listens again: the old warning is gone
  const focused = document.activeElement
  $('pause').hidden = !(isLive && c.working && !paused && !c.pauseArmed)
  // No Stop while only subagents work: the session can cut no turn of Claude's then (in a pause it is Stop here).
  $('stop').hidden = !(isLive && c.working && !paused?.answerThere && (paused || !c.onlySubagents))
  $('continue').hidden = !(isLive && ((paused && !paused.answerThere) || isStopped))
  // A button that just went away leaves the keyboard on the comment, not lost at the top of the page.
  if (focused instanceof HTMLButtonElement && focused.closest('.top') && focused.hidden) $('comment').focus()
  const says = !canAct ? 'console.noKey' : isLive && paused?.answerThere ? 'console.answerThere' : message
  const text = says ? tx(says) : ''
  if ($('note').textContent !== text) $('note').textContent = text
}

/** Sends one action; when nobody has it, the text stays in the field and what is shown catches up. */
async function send(action) {
  if (inFlight.has(action.kind)) return false
  inFlight.add(action.kind)
  const problem = await act(action)
  inFlight.delete(action.kind)
  say(problem)
  if (problem === 'console.notConnected') void load()
  return !problem
}

$('act').addEventListener('submit', async event => {
  event.preventDefault()
  const text = $('comment').value.trim()
  if (text && (await send({ kind: 'comment', text }))) $('comment').value = ''
})
// Enter writes a new line in the comment; Cmd or Ctrl + Enter sends it.
$('comment').addEventListener('keydown', event => {
  if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return
  event.preventDefault()
  $('act').requestSubmit()
})
for (const kind of ['pause', 'stop', 'continue']) $(kind).addEventListener('click', () => send({ kind }))

// ——— the column on the right ———

function drawLists(status) {
  const comments = (now.control?.comments ?? []).slice(-COMMENTS).reverse()
  $('comments').parentElement.hidden = !comments.length
  $('comments-title').textContent = tx('status.comments')
  $('comments').replaceChildren(...comments.map(c => {
    const li = make('li')
    if (c.on) li.append(make('div', 'where', c.on))
    li.append(make('div', '', c.text), make('div', 'how', `${tx(`comment.${c.state}`)}, ${checkpointTime(now.lang, c.at)}`))
    return li
  }))
  const activity = activityOf(status)
  $('activity').parentElement.hidden = !activity.length
  $('activity-title').textContent = tx('console.activity')
  $('activity').replaceChildren(...activity.map(({ at, key, vars }) => {
    const li = make('li')
    const says = tx(key, 'reason' in vars ? { reason: reason(vars.reason) } : vars)
    const what = make('span')
    what.append(key === 'panel.phase.cut' ? halfOf(vars.file, says) : says)
    li.append(make('time', '', at === null ? tx('console.now') : (checkpointDay(now.lang, at) ?? formatClock(at))), what)
    return li
  }))
}

function devLine({ state, owned, url }) {
  if (state === 'ready') return tx(owned ? 'status.dev.owned' : 'status.dev.reused', { url })
  return tx(state === 'starting' || state === 'failed' ? `status.dev.${state}` : 'status.dev.none')
}

function drawAbout(status) {
  const { project, view, dev, warnings, partials = [], session, shots } = status
  const kind = tx(`status.kind.${project.kind}`) + (project.verified ? '' : ` (${tx('status.unverified')})`)
  const rows = [
    ['status.project', project.root, kind],
    ['status.view', link(view.url), tx('status.views', { count: status.views })],
    ['status.dev', devLine(dev)],
    ['status.warnings', ...(warnings.length ? warnings.flatMap(w => [tx(`warning.${w.code}`), ...(w.code === 'dev-failed' && w.detail ? [make('pre', '', w.detail)] : [])]) : [tx('status.noWarnings')])],
    ['status.partial', ...(partials.length ? partials.map(p => halfOf(p.path, tx('status.partial.item', { path: p.path, size: formatSize(now.lang, p.size), time: checkpointTime(now.lang, p.at) }))) : [tx('status.noPartial')])],
    ['status.session', sessionLine(now.lang, session, formatClock)],
    ['status.shots', tx(shots === 'ready' ? 'status.shots.ready' : 'status.shots.none')],
  ]
  document.querySelector('summary').textContent = tx('console.about')
  $('about').replaceChildren(...rows.flatMap(([label, ...values]) => [make('dt', '', tx(label)), ...values.map(value => {
    const dd = make('dd')
    dd.append(value)
    return dd
  })]))
  // A warning is not left folded away; the person may fold it again.
  if (warnings.length && !hasWarned) document.querySelector('details').open = true
  hasWarned = warnings.length > 0
}

function draw(status) {
  now.lang = status.lang === 'es' ? 'es' : 'en'
  now.control = status.control ?? null
  now.viewUrl = status.view.url
  document.documentElement.lang = now.lang
  const name = status.project.root.split(/[\\/]/).filter(Boolean).at(-1) ?? status.project.root
  document.querySelector('h1').textContent = name
  document.title = `${name} · Live View Design`
  $('down').textContent = tx(isAway ? 'mobile.lost' : 'console.down')
  drawState(status)
  drawForm()
  drawLists(status)
  drawAbout(status)
  site.update(status)
  gallery.update()
}

// What is asked for may come later than what the server told meanwhile, and be older: then it is not drawn.
let turns = 0
let drawn = 0
function drawIfNewest(turn, status) {
  if (turn < drawn) return
  drawn = turn
  draw(status)
}

async function load() {
  const turn = ++turns
  try {
    drawIfNewest(turn, await (await fetch('/__lvd/api/status', { cache: 'no-store' })).json())
  } catch {}
}

/** Nobody answers: that is said in place of what Claude was doing, which is no longer known, and of what cannot be done. */
function drawDown(isDown) {
  now.isDown = isDown
  $('down').hidden = !isDown
  document.querySelector('.claude').hidden = isDown
  drawForm()
  site.draw()
}

let downTimer = 0
const events = new EventSource('/__lvd/events?console=1')
events.onopen = () => {
  clearTimeout(downTimer)
  downTimer = 0
  if (now.isDown) drawDown(false)
  void load()
  void gallery.load()
}
events.onerror = () => { downTimer ||= setTimeout(() => drawDown(true), DOWN_MS) }
events.onmessage = ({ data }) => {
  let event
  try { event = JSON.parse(data) } catch { return }
  if (event.type === 'status') drawIfNewest(++turns, event.status)
  else if (event.type === 'checkpoints') void gallery.load()
}

const open = takeLink()
await load()
await gallery.go(open)
// Another link to this page, already open: /live, or the panel.
addEventListener('hashchange', async () => {
  renewKey()
  const to = takeLink()
  message = ''
  await load()
  await gallery.load()
  await gallery.go(to)
})
