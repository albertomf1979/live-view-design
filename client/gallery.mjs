// The checkpoints in the console: a strip of moments, oldest first, the one chosen over the live site, and the
// way back, which shows what would change before it does. Reading them needs the person's key, their pictures too.
import { ask, canAct } from '/__lvd/act.mjs'
import { canRestore, folderCounts, restoreGroups } from '/__lvd/console-logic.mjs'
import { checkpointDay, checkpointName, checkpointTime, formatClock, t } from '/__lvd/shared/strings.mjs'

const $ = id => document.getElementById(id)
const RING = 'M16.5 4.2C9 2.8 3.8 8 4.2 15.2c.4 7 6.6 11.3 12.8 10.3 6.3-1 10-7 8.8-12.8C24.6 7 19 3.6 12.5 5.6'
// Drawn by hand around what the person saved: white under it, so it is seen on any capture.
const PENCIL = `<svg class="pencil" viewBox="0 0 30 30" aria-hidden="true" fill="none" stroke-linecap="round"><path d="${RING}" stroke="#fff" stroke-width="7"/><path d="${RING}" stroke="#b3123b" stroke-width="3.5"/></svg>`

function make(tag, className, text) {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (text !== undefined) el.textContent = text
  return el
}

/** `now` is what the console knows ({ lang, control }); `onChoose()` before a checkpoint covers the site; `say(key)` as in the form. */
export function createGallery({ now, onChoose, say }) {
  const strip = $('strip')
  const canvas = $('past').parentElement
  const dialog = document.querySelector('dialog')
  const tx = (key, vars) => t(now.lang, key, vars)
  let items = null // oldest first; null until they are known
  let about = { tooBig: false, shots: true }
  let chosen = null
  let made = null // what the last thing done here answered: { key, vars }
  const frames = new Map() // id → its <li>
  const pictures = new Map() // address → its object URL, or a promise of it

  const dayOf = ms => checkpointDay(now.lang, ms)
  const timeOf = ms => checkpointTime(now.lang, ms)
  const byId = id => items?.find(item => item.id === id)

  function tell(key, vars) {
    made = key ? { key, vars } : null
    $('made').textContent = key ? tx(key, vars) : ''
  }

  function picture(id, kind) {
    const route = `checkpoints/shot?id=${id}&kind=${kind}`
    if (!pictures.has(route)) {
      pictures.set(route, ask(route).then(async res => {
        if (res?.ok) return URL.createObjectURL(await res.blob())
        pictures.delete(route) // asked again the next time
        return null
      }))
    }
    return pictures.get(route)
  }

  /** Puts the picture in once it is here, if it is still wanted there. */
  async function fill(into, id, kind, alt) {
    const src = await picture(id, kind)
    if (!src || into.dataset.id !== id || !into.isConnected) return
    const img = make('img')
    img.alt = alt
    img.src = src
    into.querySelector('.none')?.remove()
    into.prepend(img)
  }

  // ——— the strip ———

  function frameOf(item) {
    let li = frames.get(item.id)
    if (!li) {
      li = make('li')
      const button = make('button', 'frame')
      button.type = 'button'
      const shot = make('span', 'shot')
      shot.dataset.id = item.id
      if (item.reason === 'manual') shot.innerHTML = PENCIL
      shot.append(make('span', 'none'))
      button.append(shot, make('span', 'when'), ' ', make('span', 'why'))
      button.addEventListener('click', () => { tell(); choose(chosen === item.id ? null : item.id) })
      li.append(button)
      frames.set(item.id, li)
    }
    const none = li.querySelector('.none')
    if (none) none.textContent = tx('checkpoint.noShot')
    li.querySelector('.when').textContent = timeOf(item.at)
    li.querySelector('.why').textContent = tx(`checkpoint.reason.${item.reason}`)
    li.firstChild.setAttribute('aria-pressed', String(chosen === item.id))
    if (item.shot && none) void fill(li.querySelector('.shot'), item.id, 'thumb', '')
    return li
  }

  function draw() {
    document.querySelector('.strip').hidden = !canAct
    if (!items) return
    const isAtEnd = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 20
    for (const [id, li] of frames) {
      if (byId(id)) continue
      li.remove()
      frames.delete(id)
      for (const [route, src] of pictures) {
        if (!route.includes(id)) continue
        pictures.delete(route)
        void src.then(url => url && URL.revokeObjectURL(url))
      }
    }
    items.forEach((item, i) => {
      const li = frameOf(item)
      if (strip.children[i] !== li) strip.insertBefore(li, strip.children[i] ?? null)
    })
    if (isAtEnd) strip.scrollLeft = strip.scrollWidth
    const says = about.tooBig ? 'checkpoint.tooBig' : !items.length ? 'checkpoint.empty' : !about.shots ? 'checkpoint.noBrowser' : null
    $('strip-note').textContent = says ? tx(says) : ''
    strip.hidden = !items.length
    if (chosen && !byId(chosen)) choose(null) // too old: it was let go
    else drawPast()
  }

  let loading = null
  let isStale = false
  /** The list again, and once more if it changed meanwhile; whoever waits gets the last one. */
  function load() {
    if (!canAct) return Promise.resolve()
    isStale = true
    return (loading ??= (async () => {
      while (isStale) {
        isStale = false
        const res = await ask('checkpoints')
        if (res?.status === 403) say('console.noKey')
        const got = res?.ok ? await res.json().catch(() => null) : null
        if (!got) continue
        items = got.items.reverse()
        about = got
        draw()
      }
      loading = null
    })())
  }

  // ——— the one chosen, over the live site ———

  function choose(id) {
    if (id) onChoose()
    chosen = id
    canvas.classList.toggle('old', Boolean(id))
    $('live-head').hidden = Boolean(id)
    for (const el of [$('past-head'), $('past')]) el.hidden = !id
    for (const [its, li] of frames) li.firstChild.setAttribute('aria-pressed', String(its === id))
    if (id) frames.get(id)?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
    drawPast()
    if (id) $('past-head').scrollIntoView({ block: 'nearest' }) // on a phone the strip is below: what can be done with it is not
  }

  function drawPast() {
    const item = chosen && byId(chosen)
    if (!item) return
    $('past-title').textContent = checkpointName(now.lang, item, timeOf(item.at))
    $('past-asked').textContent = $('past-asked').title = item.summary ? tx('checkpoint.asked', { text: item.summary }) : ''
    const past = $('past')
    const isDrawn = past.dataset.id === item.id && past.querySelector('img')
    if (isDrawn) return
    past.dataset.id = item.id
    past.replaceChildren(...(item.shot ? [] : [make('p', 'none', tx('checkpoint.noShotHere'))]))
    if (item.shot) void fill(past, item.id, 'full', tx('checkpoint.shotAlt', { time: timeOf(item.at) }))
  }

  // ——— the way back ———

  let plan = null // { id, diff, ticked, why, isBusy } while the dialog is open

  async function confirm(id) {
    $('restore').focus() // where the keyboard comes back to
    plan = { id, diff: null, ticked: [], why: null, isBusy: false }
    drawPlan()
    dialog.showModal()
    await readPlan()
  }

  async function readPlan() {
    const mine = plan
    const res = await ask(`checkpoints/diff?id=${mine.id}`)
    const diff = res?.ok ? await res.json() : null
    if (plan !== mine) return
    if (diff) take(diff)
    else mine.why = { key: res?.status === 404 ? 'restore.gone' : res?.status === 403 ? 'console.noKey' : 'console.down' }
    drawPlan()
  }

  /** A new list: what was ticked stays; at first, only the project on screen. */
  function take(diff) {
    const before = plan.diff
    plan.ticked = before?.folders ? plan.ticked.filter(folder => diff.folders?.includes(folder)) : [diff.folder].filter(Boolean)
    plan.diff = diff
    $('folders').hidden = !diff.folders
    $('folders').replaceChildren(make('legend', '', tx('restore.folders')), ...folderCounts(diff).map(({ folder, count }) => {
      const label = make('label')
      const input = make('input')
      input.type = 'checkbox'
      input.checked = plan.ticked.includes(folder)
      input.addEventListener('change', () => {
        plan.ticked = input.checked ? [...plan.ticked, folder] : plan.ticked.filter(f => f !== folder)
        drawPlan()
      })
      label.append(input, make('span', '', tx(count === 1 ? 'restore.folder.one' : 'restore.folder.many', { folder: folder === '.' ? tx('restore.folder.loose') : folder, count })))
      return label
    }))
  }

  function drawPlan() {
    const { diff, ticked, why } = plan
    const item = byId(plan.id)
    const day = item && dayOf(item.at)
    $('restore-title').textContent = item ? tx(day ? 'restore.titleOn' : 'restore.title', { day, time: formatClock(item.at) }) : tx('restore.button')
    $('keep').textContent = tx('pick.cancel')
    $('yes').textContent = tx('restore.button')
    $('restore-note').textContent = tx('restore.note')
    const groups = diff ? restoreGroups(diff, ticked) : []
    $('groups').replaceChildren(...groups.map(({ key, files }) => {
      const group = make('section')
      const list = make('ul')
      list.append(...files.map(file => make('li', '', file)))
      group.append(make('h3', '', tx(key)), list)
      return group
    }))
    if (diff && !diff.back.length && !diff.recreated.length) $('groups').prepend(make('p', '', tx('restore.nothing')))
    if (!diff) $('folders').hidden = true
    const isWorking = canRestore(now.control) === 'working'
    const says = isWorking ? { key: 'restore.working' } : why
    const text = says ? tx(says.key, says.vars) : ''
    if ($('why').textContent !== text) $('why').textContent = text
    const isLosing = document.activeElement === $('yes')
    $('yes').hidden = isWorking || !groups.some(group => group.key !== 'restore.newer')
    if (isLosing && $('yes').hidden) $('keep').focus()
  }

  async function restore() {
    const mine = plan
    if (!mine?.diff || mine.isBusy) return
    mine.isBusy = true
    const { id, diff, ticked } = mine
    const res = await ask('restore', { id, digest: diff.digest, ...(diff.folders ? { folders: ticked } : {}) })
    const done = await res?.json().catch(() => null)
    mine.isBusy = false
    if (res?.ok) {
      if (plan === mine) dialog.close()
      choose(null)
      tell('restore.done')
      if (!$('pick').hidden) $('pick').focus()
      return
    }
    if (plan !== mine) return
    const reason = done?.reason
    mine.why = reason === 'changed' ? { key: 'restore.changed' }
      : reason === 'working' ? { key: 'restore.working' }
      : reason === 'gone' ? { key: 'restore.gone' }
      : reason === 'failed' ? (done.path ? { key: 'restore.failed', vars: { path: done.path } } : { key: 'restore.notSaved' })
      : { key: res?.status === 403 ? 'console.noKey' : 'console.down' }
    if (reason === 'changed' && done.diff) take(done.diff)
    else if (reason === 'failed') return readPlan() // some may have gone back already: the list is another one
    drawPlan()
  }

  dialog.addEventListener('close', () => { if (!dialog.open) plan = null }) // it comes late: the dialog may be open again
  $('keep').addEventListener('click', () => dialog.close())
  $('yes').addEventListener('click', restore)
  $('restore').addEventListener('click', () => { tell(); void confirm(chosen) })
  $('back').addEventListener('click', () => {
    const from = frames.get(chosen)?.firstChild
    choose(null)
    from?.focus()
  })
  let isMaking = false
  $('make').addEventListener('click', async () => {
    if (isMaking) return
    isMaking = true
    const res = await ask('checkpoint', {})
    const done = res?.ok ? await res.json() : null
    isMaking = false
    if (!done) return say(res?.status === 403 ? 'console.noKey' : 'console.down')
    if (done.tooBig) return tell('checkpoint.tooBig')
    tell(done.created ? 'checkpoint.saved' : 'checkpoint.same', { time: timeOf(done.at) })
    if (done.created) void load()
  })

  let wasWorking = false
  return {
    load,
    /** The language or Claude's state may be others now. */
    update() {
      $('strip-title').textContent = tx('checkpoint.title')
      $('make').lastElementChild.textContent = tx('checkpoint.make')
      $('restore').textContent = tx('restore.button')
      $('back').textContent = tx('console.back')
      if (made) tell(made.key, made.vars)
      draw()
      const isWorking = canRestore(now.control) === 'working'
      if (plan) {
        drawPlan()
        // What Claude did meanwhile is not in the list the person is reading.
        if (wasWorking && !isWorking) {
          plan.why = null
          void readPlan()
        }
      }
      wasWorking = isWorking
    },
    /** What a link asked for: the strip, or the way back to one of them. */
    async go(to) {
      if (!to || !canAct) return
      if (!items) await load()
      if (to === 'checkpoints') return (strip.lastElementChild?.firstChild ?? $('make')).focus()
      if (!byId(to)) return tell('restore.gone')
      if (dialog.open) dialog.close()
      choose(to)
      await confirm(to)
    },
  }
}
