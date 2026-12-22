// The live site inside the console: in the width chosen, shrunk to fit, and pointed at from here. The site
// is another origin: it marks what the mouse is on, and the comment is written in the console's own box, over it.
import { canAct } from '/__lvd/act.mjs'
import { openBox } from '/__lvd/box-frame.mjs'
import { viewScale } from '/__lvd/console-logic.mjs'
import { pickHint } from '/__lvd/pick-logic.mjs'
import { t } from '/__lvd/shared/strings.mjs'

const $ = id => document.getElementById(id)
const PHONE = 520 // on a phone the site starts in a phone's width
const SIDES = ['left', 'top', 'width', 'height']

/** `now` is what the console knows ({ lang, isDown }); `say(key)` tells the person why something cannot be done. */
export function createSite({ now, say }) {
  const frame = $('site')
  const web = frame.parentElement
  const canvas = web.parentElement
  const widths = [...document.querySelectorAll('.widths input')]
  let origin = ''
  let width = innerWidth <= PHONE ? 390 : 1440
  let scale = 1
  let port = null // the page's, new each time it loads
  let picking = null // { chosen } while someone points or comments: the selector of what was chosen
  let removeBox = () => {}

  function fit() {
    const { clientWidth, clientHeight } = canvas
    scale = viewScale(clientWidth, width)
    Object.assign(web.style, { width: `${width * scale}px`, height: `${clientHeight}px` })
    Object.assign(frame.style, { width: `${width}px`, height: `${clientHeight / scale}px`, transform: scale === 1 ? 'none' : `scale(${scale})` })
  }

  function draw() {
    $('hint').hidden = !picking || picking.chosen !== null
    $('leave').hidden = !picking
    $('pick').hidden = !canAct || !port || picking !== null || now.isDown
  }

  const askToPick = () => port.postMessage({ lvd: 'pick', on: true, scale, chosen: picking.chosen })

  function start() {
    if (!port) return
    picking = { chosen: null }
    $('hint').textContent = t(now.lang, pickHint())
    draw()
    askToPick()
    frame.focus() // the arrows are the page's from now on
  }

  function leave({ refocus = false } = {}) {
    if (!picking) return
    removeBox()
    picking = null
    port?.postMessage({ lvd: 'pick', on: false })
    draw()
    if (refocus) $('pick').focus()
  }

  /** Any script of the site could say these things: nothing is heard that was not asked for, nor in another shape. */
  function hear(data) {
    if (!picking) return
    if (data?.lvd === 'pick-end') return leave({ refocus: true })
    const { element, rect } = data ?? {}
    if (data?.lvd !== 'picked' || picking.chosen !== null || typeof element?.selector !== 'string' || !SIDES.every(side => Number.isFinite(rect?.[side]))) return
    picking.chosen = element.selector
    draw()
    removeBox = openBox({
      into: web, origin: location.origin, holder: 'console', lang: now.lang, element,
      rect: Object.fromEntries(SIDES.map(side => [side, rect[side] * scale])),
      view: () => ({ width: web.clientWidth, height: web.clientHeight }),
      onClose: () => leave({ refocus: true }),
      onBlocked: () => { leave({ refocus: true }); say('console.noKey') },
    })
  }

  addEventListener('message', event => {
    if (event.source !== frame.contentWindow || event.origin !== origin || event.data?.lvd !== 'here' || !event.ports[0]) return
    port?.close()
    port = event.ports[0]
    port.onmessage = ({ data }) => hear(data)
    if (picking) askToPick() // it loaded again meanwhile
    draw()
  })
  // Esc with the keyboard on this side; on the site's, the page says it.
  addEventListener('keydown', event => { if (event.key === 'Escape' && !event.isComposing) leave({ refocus: true }) })
  $('pick').addEventListener('click', start)
  $('leave').addEventListener('click', () => leave({ refocus: true }))
  for (const input of widths) {
    input.checked = Number(input.value) === width
    input.addEventListener('change', () => {
      leave()
      width = Number(input.value)
      fit()
    })
  }
  new ResizeObserver(fit).observe(canvas)

  return {
    draw,
    leave,
    /** The page last looked at, once; from then on the person goes where they want in it. */
    update({ view }) {
      const its = new URL(view.url).origin
      if (its !== origin) {
        origin = its
        frame.src = new URL(view.page ?? '/', view.url).href
      }
      frame.title = t(now.lang, 'console.view')
      $('live-title').textContent = t(now.lang, 'console.view')
      $('leave').lastElementChild.textContent = t(now.lang, 'pick.cancel')
      $('pick').lastElementChild.textContent = t(now.lang, 'pick.button')
      document.querySelector('.widths').setAttribute('aria-label', t(now.lang, 'console.widths'))
      for (const input of widths) {
        const says = t(now.lang, `console.width.${input.value}`)
        input.setAttribute('aria-label', says)
        input.parentElement.title = says
      }
      draw()
    },
  }
}
