import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, stat, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import net from 'node:net'
import http from 'node:http'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { paths, readJson, writeJsonAtomic, listenOnStablePort, acquireInstanceLock, replaceFile } from '../server/home.mjs'

let tmp
before(async () => { tmp = await mkdtemp(join(tmpdir(), 'lvd-home-')) })
after(async () => { await rm(tmp, { recursive: true, force: true }) })

test('paths lays out the data folder', () => {
  assert.deepEqual(paths('/h', 'web-1'), {
    dir: '/h/projects/web-1',
    project: '/h/projects/web-1/project.json',
    server: '/h/projects/web-1/server.json',
    session: '/h/projects/web-1/session.json',
    lock: '/h/projects/web-1/instance.lock',
    log: '/h/logs/web-1.log',
  })
})

test('writeJsonAtomic then readJson round-trips, and bad JSON reads as null', async () => {
  await writeJsonAtomic(join(tmp, 'a/b.json'), { x: 1 })
  assert.deepEqual(await readJson(join(tmp, 'a/b.json')), { x: 1 })
  await writeFile(join(tmp, 'bad.json'), '{nope')
  assert.equal(await readJson(join(tmp, 'bad.json')), null)
  assert.equal(await readJson(join(tmp, 'missing.json')), null)
})

test('server.json can be written owner-only', { skip: process.platform === 'win32' }, async () => {
  await writeJsonAtomic(join(tmp, 's.json'), {}, 0o600)
  assert.equal((await stat(join(tmp, 's.json'))).mode & 0o777, 0o600)
})

test('falls back to the next free port and keeps it', async () => {
  const taken = 28755 // not among the ones projects get, nor the ones a system hands out: the other tests are using those
  const blocker = net.createServer().listen(taken, '127.0.0.1')
  await once(blocker, 'listening')
  const server = http.createServer()
  try {
    const port = await listenOnStablePort(server, taken)
    assert.equal(port, taken + 1)
    assert.equal(server.address().address, '127.0.0.1')
  } finally {
    server.close(); blocker.close()
  }
})

test('only one instance lock is granted while its owner lives', async () => {
  assert.equal(await acquireInstanceLock(join(tmp, 'l')), true)
  assert.equal(await acquireInstanceLock(join(tmp, 'l')), false)
  await writeFile(join(tmp, 'dead'), '999999')
  assert.equal(await acquireInstanceLock(join(tmp, 'dead')), true)
})

test('concurrent processes racing for the lock: exactly one wins', async () => {
  const home = new URL('../server/home.mjs', import.meta.url).href
  const code = `const { acquireInstanceLock } = await import(${JSON.stringify(home)}); const ok = await acquireInstanceLock(process.argv[1]); console.log(ok); setTimeout(() => {}, 600)`
  for (let round = 0; round < 10; round++) {
    const lock = join(tmp, `race-${round}.lock`)
    await writeFile(lock, '999999') // a dead owner's lock: every racer tries to take it over
    const runs = Array.from({ length: 16 }, () => new Promise(resolve => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', code, lock], { stdio: ['ignore', 'pipe', 'inherit'] })
      let out = ''
      child.stdout.on('data', d => { out += d })
      child.on('exit', () => resolve(out.trim()))
    }))
    const results = await Promise.all(runs)
    assert.equal(results.filter(r => r === 'true').length, 1, `round ${round}: ${results}`)
  }
})

test('a file somebody is reading is replaced as soon as they let go of it: Windows refuses meanwhile', async () => {
  const refuse = (code, times) => { let n = 0; return { rename: async () => { if (n++ < times) throw Object.assign(new Error(code), { code }) }, tries: () => n } }
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    const busy = refuse(code, 3)
    await replaceFile('a', 'b', { rename: busy.rename, forMs: 2000 })
    assert.equal(busy.tries(), 4)
  }
  const gone = refuse('ENOENT', 1)
  await assert.rejects(replaceFile('a', 'b', { rename: gone.rename, forMs: 2000 }), { code: 'ENOENT' }) // another reason is told at once
  assert.equal(gone.tries(), 1)
  await assert.rejects(replaceFile('a', 'b', { rename: refuse('EPERM', Infinity).rename, forMs: 40 }), { code: 'EPERM' })
})

test('a leftover tombstone does not block forever', async () => {
  const lock = join(tmp, 'old.lock')
  await writeFile(lock, '999998')
  await writeFile(`${lock}.dead-999998`, '1')
  const old = new Date(Date.now() - 120_000)
  const { utimes } = await import('node:fs/promises')
  await utimes(`${lock}.dead-999998`, old, old)
  assert.equal(await acquireInstanceLock(lock), true)
})

test('a fresh tombstone means someone else is taking over', async () => {
  const lock = join(tmp, 'busy.lock')
  await writeFile(lock, '999997')
  await writeFile(`${lock}.dead-999997`, '1')
  assert.equal(await acquireInstanceLock(lock), false)
})
