// The comment on an element, written beside it. It is the console's, not the page's: the page that holds it
// says which element it is about and never sees what is written, nor the person's key.
import { act, canAct } from '/__lvd/act.mjs'
import { isHolder } from '/__lvd/pick-logic.mjs'
import { t } from '/__lvd/shared/strings.mjs'

const $ = id => document.getElementById(id)
const DRAFT = 'lvd-draft' // what is being written comes back if the page reloads; it goes with the tab
const status = fetch('/__lvd/api/status', { cache: 'no-store' }).then(res => res.json())
// Who holds the box: the view, or the console when the element was pointed at from there. Anyone else is not heard.
const inConsole = new URLSearchParams(location.search).get('in') === 'console'

let lang = 'en'
let element = null
let port = null
const tell = message => port?.postMessage(message)

function keep(text) {
  try {
    if (text) sessionStorage.setItem(DRAFT, JSON.stringify({ url: element.url, selector: element.selector, text }))
    else sessionStorage.removeItem(DRAFT)
  } catch {}
}

function kept() {
  try {
    const draft = JSON.parse(sessionStorage.getItem(DRAFT))
    return draft?.url === element.url && draft.selector === element.selector ? String(draft.text) : ''
  } catch {
    return ''
  }
}

function close(sent) {
  keep('')
  tell({ lvd: 'close', sent })
}

addEventListener('message', async event => {
  if (event.data?.lvd !== 'element' || !event.data.element || !event.ports[0]) return
  const { lang: its, view } = await status
  if (!isHolder(event, { self: window, parent, inConsole, origin: inConsole ? location.origin : new URL(view.url).origin }) || port) return // the first one says it all
  port = event.ports[0]
  lang = its
  element = event.data.element
  document.documentElement.lang = lang
  $('send').textContent = t(lang, 'panel.send')
  $('cancel').textContent = t(lang, 'pick.cancel')
  const [before, after] = t(lang, 'pick.title', { selector: '\n' }).split('\n')
  const what = document.createElement('span')
  what.style.color = 'var(--pencil)'
  what.textContent = String(element.selector)
  $('title').replaceChildren(before, what, after)
  $('comment').value = kept()
  tell({ lvd: 'ready', canSend: canAct })
  // Its height first, at once: hidden until then, it is not drawn and an observer alone would never be told.
  const size = () => tell({ lvd: 'size', height: $('box').offsetHeight })
  size()
  new ResizeObserver(size).observe($('box'))
  // Nothing hidden takes the keyboard: the field does once the holder has shown the box and given it to the frame.
  addEventListener('focus', () => $('comment').focus(), { once: true })
  tell({ lvd: 'focus' })
})

$('comment').addEventListener('input', () => element && keep($('comment').value))
$('cancel').addEventListener('click', () => close(false))
// Esc leaves; Enter writes a new line, and Cmd or Ctrl + Enter sends, as in the console.
addEventListener('keydown', event => {
  if (event.isComposing) return // Esc and Enter belong to the accent or the candidate being chosen
  if (event.key === 'Escape') {
    event.preventDefault()
    close(false)
  } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault()
    $('box').requestSubmit()
  }
})
$('box').addEventListener('submit', async event => {
  event.preventDefault()
  const text = $('comment').value.trim()
  if (!text || !element || $('send').disabled) return
  $('send').disabled = true
  const problem = await act({ kind: 'comment', text, element })
  $('send').disabled = false
  $('note').textContent = problem ? t(lang, problem) : ''
  if (!problem) close(true)
})
