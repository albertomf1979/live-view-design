// Holds the comment box (box.html, the console's) beside an element: the page does, and so does the console when the element
// was pointed at from there. They talk through a channel of their own, so a page that listens to messages never gets one.
import { boxPlace } from '/__lvd/pick-logic.mjs'
import { t } from '/__lvd/shared/strings.mjs'

const WIDTH = 320
const READY_MS = 1500 // a page may forbid the box, and nothing says so: silence does
const MAX_HEIGHT = 520

/**
 * Opens it in `into`. `rect` and `view` are the element and the space there is, in the holder's pixels. `onClose(sent)` once
 * it closes by itself; `onBlocked()` when it cannot be used from here. Returns how to take it away.
 */
export function openBox({ into, origin, holder = 'view', lang, element, rect, view, onClose, onBlocked }) {
  const frame = document.createElement('iframe')
  frame.className = 'box'
  frame.title = t(lang, 'pick.title', { selector: element.selector })
  frame.src = `${origin}/__lvd/box?in=${holder}`
  const width = Math.min(WIDTH, view().width - 16)
  const place = height => {
    const { left, top } = boxPlace(rect, { width, height }, view())
    Object.assign(frame.style, { width: `${width}px`, height: `${height}px`, left: `${left}px`, top: `${top}px`, visibility: 'visible' })
  }
  Object.assign(frame.style, { width: `${width}px`, visibility: 'hidden' }) // until it says how tall it is
  const { port1, port2 } = new MessageChannel()
  const remove = () => {
    clearTimeout(silence)
    port1.close()
    frame.remove()
  }
  const blocked = () => {
    remove()
    onBlocked()
  }
  port1.onmessage = ({ data }) => {
    if (data?.lvd === 'ready') {
      clearTimeout(silence)
      if (!data.canSend) return blocked()
    } else if (data?.lvd === 'size' && data.height > 0) place(Math.min(MAX_HEIGHT, Math.ceil(data.height) + 2)) // and its border
    else if (data?.lvd === 'focus') frame.focus()
    else if (data?.lvd === 'close') {
      remove()
      onClose(data.sent === true)
    }
  }
  const silence = setTimeout(blocked, READY_MS)
  // Only the box itself gets it: with any other address there, the browser does not deliver it.
  frame.addEventListener('load', () => frame.contentWindow?.postMessage({ lvd: 'element', element }, origin, [port2]), { once: true })
  into.append(frame)
  return remove
}
