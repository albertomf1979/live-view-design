// The phone's door: while it is open, the server also listens on the computer's address of the local network,
// and answers only who came with the link. When it closes, nothing listens there and the link is worth nothing.
import { networkInterfaces } from 'node:os'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { API_PREFIX, DOOR_COOKIE } from '../shared/rules.mjs'

const IDLE_MS = 30 * 60_000
const LEAVE_MS = 5000 // a page that reloads is away for a moment
const VIRTUAL = /^(lo|utun|tun|tap|bridge|br-|virbr|docker|veth|vmnet|vboxnet|tailscale|wg|zt|awdl|llw)/i // vEthernet too
const USUAL = /^(en|eth|wlan|wl|wi-fi)/i

const bits = address => address.split('.').reduce((n, part) => n * 256 + Number(part), 0)
const isPrivate = address => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)

/** This computer's address on the home or office network; null if it has none (a VPN or a virtual machine's is not one). */
export function localNetwork(interfaces = networkInterfaces()) {
  const found = Object.entries(interfaces)
    .filter(([name]) => !VIRTUAL.test(name))
    .flatMap(([name, all]) => (all ?? []).filter(a => (a.family === 'IPv4' || a.family === 4) && !a.internal && isPrivate(a.address)).map(a => ({ name, address: a.address, netmask: a.netmask })))
  const best = found.find(a => USUAL.test(a.name)) ?? found[0]
  return best ? { address: best.address, netmask: best.netmask } : null
}

function sameNetwork(remote, { address, netmask }) {
  const from = String(remote ?? '').replace(/^::ffff:/i, '')
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(from)) return false
  const size = 2 ** 32 - bits(netmask)
  return Math.floor(bits(from) / size) === Math.floor(bits(address) / size)
}

const secret = () => randomBytes(16).toString('base64url') // 128 bits in 22 characters: the shorter the link, the simpler its code
const SECRET = secret().length
const same = (given, want) => {
  const [a, b] = [Buffer.from(given), Buffer.from(want)]
  return a.length === b.length && timingSafeEqual(a, b)
}
const pathOf = req => (req.url ?? '').split('?')[0]

export class Door {
  #listen
  #consoleKey
  #network
  #now
  #idleMs
  #leaveMs
  #onChange
  #at = null // while it is open: { address, netmask, view, console, close, key, pass }
  #closed = null
  #opening = null
  #closing = null
  #used = 0
  #looking = new Map() // each device that has a page open → its connections, and what ends its stay once it has none

  constructor({ listen, consoleKey, network = localNetwork, now = Date.now, idleMs = IDLE_MS, leaveMs = LEAVE_MS, onChange = () => {} }) {
    this.#listen = listen
    this.#consoleKey = consoleKey
    this.#network = network
    this.#now = now
    this.#idleMs = idleMs
    this.#leaveMs = leaveMs
    this.#onChange = onChange
  }

  get state() {
    return this.#at ? { open: true, phones: this.#looking.size } : { open: false, closed: this.#closed }
  }

  get link() {
    return this.#at && `http://${this.#at.address}:${this.#at.console}/m/${this.#at.key}`
  }

  /** Already open: the same link, and its half hour starts again. */
  open() {
    this.#opening ??= this.#open().finally(() => { this.#opening = null })
    return this.#opening
  }

  async #open() {
    this.tick()
    await this.#closing // its ports are free again
    if (!this.#at) {
      const network = this.#network()
      if (!network) return { ok: false, reason: 'no-network' }
      try {
        const listening = await this.#listen(network.address)
        this.#at = { ...network, ...listening, key: secret(), pass: secret() }
      } catch {
        return { ok: false, reason: 'failed' }
      }
      this.#onChange()
    }
    this.#used = this.#now()
    return { ok: true, link: this.link }
  }

  /** `why`: person, idle, session, network or stop. */
  async close(why) {
    await this.#opening
    this.#shut(why)
    await this.#closing
  }

  #shut(why) {
    const at = this.#at
    if (!at) return
    this.#at = null
    this.#closed = why
    for (const { leaving } of this.#looking.values()) clearTimeout(leaving)
    this.#looking.clear()
    this.#closing = at.close().catch(() => {})
    this.#onChange()
  }

  /** Looks at the network and at the clock. A computer that slept has not been used either, whoever was looking then. */
  tick() {
    if (!this.#at) return
    const network = this.#network()
    if (network?.address !== this.#at.address || network.netmask !== this.#at.netmask) return this.#shut('network')
    if (this.#isOld()) return this.#shut('idle')
    if ([...this.#looking.values()].some(stay => stay.open.size)) this.#used = this.#now()
  }

  #isOld() {
    return this.#now() - this.#used >= this.#idleMs
  }

  /** Whether this request comes from the network and with the cookie that the link gave. */
  allows(req) {
    const at = this.#at
    if (!at || !sameNetwork(req.socket.remoteAddress, at)) return false
    const given = String(req.headers.cookie ?? '').split(/;\s*/).find(pair => pair.startsWith(`${DOOR_COOKIE}=`))?.slice(DOOR_COOKIE.length + 1) ?? ''
    if (!same(given.slice(0, SECRET), at.pass)) return false
    if (this.#isOld()) return this.#shut('idle'), false
    this.#used = this.#now()
    if (pathOf(req) === `${API_PREFIX}/events`) this.#looks(given.slice(SECRET), req.socket)
    return true
  }

  /** A device is there while a page of ours is listening on it. */
  #looks(device, socket) {
    let stay = this.#looking.get(device)
    if (!stay) {
      stay = { open: new Set(), leaving: null }
      this.#looking.set(device, stay)
      this.#onChange()
    }
    clearTimeout(stay.leaving)
    stay.open.add(socket)
    socket.once('close', () => {
      stay.open.delete(socket)
      if (stay.open.size || this.#looking.get(device) !== stay) return
      this.#used = this.#now()
      clearTimeout(stay.leaving)
      stay.leaving = setTimeout(() => {
        if (stay.open.size || this.#looking.get(device) !== stay) return
        this.#looking.delete(device)
        this.#onChange()
      }, this.#leaveMs)
      stay.leaving.unref?.()
    })
  }

  /** The link: gives the device its cookie and sends it to the console, with the console's key. False if it is not the link. */
  enter(req, res) {
    const at = this.#at
    const given = /^\/m\/([^/]+)$/.exec(pathOf(req))?.[1]
    if (!at || !given || req.method !== 'GET' || !sameNetwork(req.socket.remoteAddress, at) || !same(given, at.key)) return false
    if (this.#isOld()) return this.#shut('idle'), false
    this.#used = this.#now()
    // A page of ours takes the last step, not a redirection: when the link is tapped in another web page (a web mail), the
    // browser holds the strict cookie back all along a redirection, and on this network it does not say where it comes from.
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'set-cookie': `${DOOR_COOKIE}=${at.pass}${randomBytes(8).toString('hex')}; HttpOnly; SameSite=Strict; Path=/`,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    }).end(`<!doctype html><meta charset="utf-8"><title>Live View Design</title><meta http-equiv="refresh" content="0;url=${API_PREFIX}/#k=${this.#consoleKey}">`)
    return true
  }
}
