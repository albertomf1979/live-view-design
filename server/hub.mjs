// Server-Sent Events towards the open views and the console. `size` counts views only (a view is a served page with the
// page script): it is how the server knows the live view is open. The site held in the console hears all a view does and is
// not one: «Open view» still opens one. `total` also counts consoles, for the idle shutdown.

export class Hub {
  #clients = new Set()
  #page = '/'

  /** `at`: the addresses it came in by, for what is said differently to each. */
  attach(req, res, { view = true, at } = {}) {
    const said = new URLSearchParams((req.url ?? '').split('?')[1] ?? '')
    if (view) this.#seen(said.get('page'))
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
    res.write('retry: 1000\n\n')
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000)
    ping.unref()
    const client = { res, ping, at, hears: view, view: view && said.get('held') !== '1' }
    this.#clients.add(client)
    const drop = () => {
      clearInterval(ping)
      this.#clients.delete(client)
    }
    req.on('close', drop)
    res.on('close', drop)
  }

  /** The path of the last page that connected as a view: the one a capture shows. `/` until there is one. */
  get page() {
    return this.#page
  }

  /** Only a path of this site, as `location.pathname` writes it: any page script may say it. */
  #seen(page) {
    if (typeof page === 'string' && /^\/(?![\\/])[^\s\\?#]{0,299}$/.test(page)) this.#page = page
  }

  /**
   * Sends an event to every client; with `viewsOnly`, only to the views (live frames mean nothing to the console). It may
   * be a function that writes it for the addresses each one came in by.
   */
  broadcast(event, { viewsOnly = false } = {}) {
    const write = what => `data: ${JSON.stringify(what)}\n\n`
    const line = typeof event === 'function' ? null : write(event)
    for (const { res, hears, at } of this.#clients) if (hears || !viewsOnly) res.write(line ?? write(event(at)))
  }

  get size() {
    let views = 0
    for (const client of this.#clients) if (client.view) views++
    return views
  }

  get total() {
    return this.#clients.size
  }

  closeAll() {
    for (const { res, ping } of this.#clients) {
      clearInterval(ping)
      res.end()
    }
    this.#clients.clear()
  }
}
