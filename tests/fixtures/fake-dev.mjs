// Stands in for "vite" in tests: reads --port, prints a Vite-like banner and serves a page.
import http from 'node:http'
const i = process.argv.indexOf('--port')
const port = i === -1 ? 0 : Number(process.argv[i + 1])
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' })
  res.end('<!doctype html><html><head><title>fake</title></head><body>fake dev</body></html>')
})
server.listen(port, '127.0.0.1', () => {
  console.log(`  \x1b[32m➜\x1b[39m  Local:   \x1b[36mhttp://localhost:\x1b[1m${server.address().port}\x1b[22m/\x1b[39m`)
})
process.on('SIGTERM', () => process.exit(0))
