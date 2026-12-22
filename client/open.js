// How the view is opened: keeps the person's key on the console's side, then goes on to the page. `replace`, so the
// link with the key does not stay in the history and Back does not return here. In Safari the page alone could not comment
// (the box would find no key), so there the view is the one in the console.
import { consoleKey } from '/__lvd/key.mjs'
import { separatesPorts } from '/__lvd/pick-logic.mjs'

consoleKey()
const { view } = await (await fetch('/__lvd/api/status', { cache: 'no-store' })).json()
location.replace(separatesPorts(navigator.vendor) ? '/__lvd/' : view.url)
