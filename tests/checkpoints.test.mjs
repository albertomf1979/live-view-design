// Checkpoints: every code file of the project, kept by its content and brought back byte for byte. They are never
// commits and never delete anything: what is newer stays, and what was there is saved before anything is written.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { CheckpointStore } from '../server/checkpoints.mjs'

let top
let count = 0
before(async () => { top = await realpath(await mkdtemp(join(tmpdir(), 'lvd-cp-'))) })
after(async () => { await rm(top, { recursive: true, force: true }) })

const posix = process.platform !== 'win32'

/** A project with these files, and its store. `write` and `read` take paths relative to the project. */
async function project(files = {}, opts = {}) {
  const base = join(top, `p${++count}`)
  const root = join(base, 'site')
  const dir = join(base, 'data', 'checkpoints')
  await mkdir(root, { recursive: true })
  let clock = Date.UTC(2026, 11, 19, 14, 0, 0)
  const make = () => new CheckpointStore({ root, dir, now: () => (clock += 60_000), ...opts })
  const store = make()
  await store.load()
  const write = async (rel, data) => { await mkdir(dirname(join(root, rel)), { recursive: true }); await writeFile(join(root, rel), data) }
  const read = rel => readFile(join(root, rel))
  const text = async rel => (await read(rel)).toString('utf8')
  for (const [rel, data] of Object.entries(files)) await write(rel, data)
  return { base, root, dir, store, make, write, read, text, objects: () => readdir(join(dir, 'objects')) }
}

test('a checkpoint knows every code file and stores each content once', async () => {
  const p = await project({ 'index.html': '<h1>1</h1>', 'copy.html': '<h1>1</h1>', 'css/site.css': 'a{}' })
  const made = await p.store.create({ reason: 'start', summary: '  Haz una\n web  ' })
  assert.equal(made.created, true)
  assert.match(made.id, /^\d{8}-\d{6}-[0-9a-f]{4}$/)
  assert.equal((await p.objects()).length, 2)
  const [only] = p.store.list()
  assert.deepEqual({ ...only, id: 0, at: 0 }, { id: 0, at: 0, reason: 'start', summary: 'Haz una web', files: 3, changed: [], page: null, shot: false })
  await p.write('css/site.css', 'b{}')
  await p.store.create({ reason: 'turn' })
  assert.deepEqual(p.store.list().map(c => [c.reason, c.changed]), [['turn', ['css/site.css']], ['start', []]]) // newest first
})

test('nothing changed, no new checkpoint', async () => {
  const p = await project({ 'index.html': 'x' })
  const a = await p.store.create({ reason: 'start' })
  const b = await p.store.create({ reason: 'manual' })
  assert.deepEqual(b, { id: a.id, at: a.at, created: false })
  assert.equal(p.store.list().length, 1)
})

test('restore brings files back byte for byte', async () => {
  const bytes = {
    'bom.html': Buffer.from([0xef, 0xbb, 0xbf, 0x3c, 0x70, 0x3e]),
    'crlf.css': Buffer.from('a {\r\n  color: red;\r\n}\r\n'),
    'latin1.js': Buffer.from([0x2f, 0x2f, 0x20, 0xe1, 0xff, 0x00, 0xc3, 0x28]),
    'empty.ts': Buffer.alloc(0),
    'logo.svg': Buffer.from('<svg/>'),
  }
  const p = await project(bytes)
  if (posix) await chmod(join(p.root, 'latin1.js'), 0o755)
  const { id, at } = await p.store.create({ reason: 'turn' })
  for (const rel of Object.keys(bytes)) await p.write(rel, 'otra cosa')
  const diff = await p.store.diff(id)
  assert.deepEqual(diff.back, Object.keys(bytes).sort())
  const done = await p.store.restore(id, { digest: diff.digest })
  assert.equal(done.ok, true)
  assert.equal(done.at, at)
  assert.deepEqual([done.back, done.recreated], [diff.back, []])
  for (const [rel, data] of Object.entries(bytes)) assert.ok((await p.read(rel)).equals(data), rel)
  if (posix) assert.equal((await stat(join(p.root, 'latin1.js'))).mode & 0o777, 0o755)
  assert.equal(await p.store.matches(id), true)
})

test('a deleted file comes back and a newer one stays', async () => {
  const p = await project({ 'a.html': '1', 'css/b.css': '2' })
  const { id } = await p.store.create({ reason: 'turn' })
  await rm(join(p.root, 'css'), { recursive: true })
  await p.write('c.css', '3')
  const diff = await p.store.diff(id)
  assert.deepEqual([diff.back, diff.recreated, diff.newer, diff.folders], [[], ['css/b.css'], ['c.css'], null])
  assert.equal((await p.store.restore(id, { digest: diff.digest })).ok, true)
  assert.equal(await p.text('css/b.css'), '2')
  assert.equal(await p.text('c.css'), '3')
})

test('restoring saves what was there, and that undoes it', async () => {
  const p = await project({ 'index.html': 'uno' })
  const first = await p.store.create({ reason: 'turn' })
  await p.write('index.html', 'dos, sin guardar')
  const done = await p.store.restore(first.id, { digest: (await p.store.diff(first.id)).digest })
  assert.equal(await p.text('index.html'), 'uno')
  assert.deepEqual([p.store.list()[0].id, p.store.list()[0].reason], [done.safety, 'before-restore'])
  const back = await p.store.restore(done.safety, { digest: (await p.store.diff(done.safety)).digest })
  assert.equal(back.ok, true)
  assert.equal(await p.text('index.html'), 'dos, sin guardar')
})

test('only the confirmed list is ever written', async () => {
  const p = await project({ 'a.html': '1', 'b.css': '1' })
  const { id } = await p.store.create({ reason: 'turn' })
  await p.write('a.html', '2')
  const seen = await p.store.diff(id)
  await p.write('b.css', 'lo que acabo de escribir')
  const res = await p.store.restore(id, { digest: seen.digest })
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'changed')
  assert.deepEqual(res.diff.back, ['a.html', 'b.css'])
  assert.notEqual(res.diff.digest, seen.digest)
  assert.equal(await p.text('a.html'), '2')
  assert.equal(await p.text('b.css'), 'lo que acabo de escribir')
  assert.equal(p.store.list().length, 1)
})

test('a checkpoint that is not there restores nothing', async () => {
  const p = await project({ 'a.html': '1' })
  for (const id of ['20260101-000000-abcd', '../../etc/passwd', '', null]) {
    assert.equal(await p.store.diff(id), null)
    assert.deepEqual(await p.store.restore(id, { digest: 'x' }), { ok: false, reason: 'gone' })
    assert.equal(await p.store.matches(id), false)
    assert.equal(await p.store.shot(id, 'full'), null)
  }
})

test('never outside the project', { skip: !posix }, async () => {
  const p = await project({ 'index.html': '1', 'css/site.css': 'dentro' })
  const outside = join(p.base, 'fuera')
  await mkdir(outside)
  await writeFile(join(outside, 'secret.css'), 'fuera')
  await symlink(join(outside, 'secret.css'), join(p.root, 'link.css'))
  const { id } = await p.store.create({ reason: 'turn' })
  assert.equal(p.store.list()[0].files, 2) // the link is not kept

  // The folder becomes a link to somewhere else: nothing is written through it, whether or not the file exists there.
  await rename(join(p.root, 'css'), join(p.base, 'css-antes'))
  await symlink(outside, join(p.root, 'css'))
  await p.write('index.html', '2')
  for (const there of [false, true]) {
    if (there) await writeFile(join(outside, 'site.css'), 'de otro')
    const res = await p.store.restore(id, { digest: (await p.store.diff(id)).digest })
    assert.deepEqual([res.ok, res.reason, res.path], [false, 'failed', 'css/site.css'])
    assert.equal(await p.text('index.html'), '2') // it is checked before the first write
  }
  assert.equal(await readFile(join(outside, 'site.css'), 'utf8'), 'de otro')

  // A checkpoint's record edited by hand to point outside.
  await rm(join(p.root, 'css'))
  for (const evil of ['../fuera.css', '/etc/fuera.css', 'a/../../fuera.css', '.git/hooks.js']) {
    const file = join(p.dir, `${id}.json`)
    const rec = JSON.parse(await readFile(file, 'utf8'))
    const hash = rec.files['index.html']
    await writeFile(file, JSON.stringify({ ...rec, files: { [evil]: hash } }))
    const store = p.make()
    await store.load()
    const res = await store.restore(id, { digest: (await store.diff(id)).digest })
    assert.deepEqual([res.ok, res.reason, res.path], [false, 'failed', evil])
    await writeFile(file, JSON.stringify(rec))
  }
  assert.deepEqual((await readdir(p.base)).sort(), ['css-antes', 'data', 'fuera', 'site'])
})

test('what can not be saved first is left alone: a file that became a link, or grew too large', { skip: !posix }, async () => {
  const p = await project({ 'a.css': '1', 'b.js': '1', 'c.html': '1' })
  const { id } = await p.store.create({ reason: 'turn' })
  await writeFile(join(p.base, 'otro.css'), 'otro')
  await rm(join(p.root, 'a.css'))
  await symlink(join(p.base, 'otro.css'), join(p.root, 'a.css'))
  const big = Buffer.alloc(2 * 1024 * 1024 + 1, 97)
  await p.write('b.js', big)
  await p.write('c.html', '2')
  const diff = await p.store.diff(id)
  assert.deepEqual([diff.back, diff.recreated, diff.newer], [['c.html'], [], ['a.css', 'b.js']])
  assert.equal((await p.store.restore(id, { digest: diff.digest })).ok, true)
  assert.equal(await readFile(join(p.base, 'otro.css'), 'utf8'), 'otro')
  assert.ok((await lstat(join(p.root, 'a.css'))).isSymbolicLink())
  assert.ok((await p.read('b.js')).equals(big))
})

test('in a folder with several projects, only the chosen ones go back', async () => {
  const p = await project({ 'a/package.json': '{}', 'a/x.css': '1', 'b/package.json': '{}', 'b/y.css': '1', 'notas/z.css': '1', 'suelto.css': '1' })
  const { id } = await p.store.create({ reason: 'turn' })
  for (const rel of ['a/x.css', 'b/y.css']) await p.write(rel, '2')
  const diff = await p.store.diff(id)
  assert.deepEqual(diff.folders, ['a', 'b'])
  const blind = await p.store.restore(id, { digest: diff.digest })
  assert.deepEqual([blind.ok, blind.reason], [false, 'changed'])
  assert.equal(await p.text('a/x.css'), '2')
  const done = await p.store.restore(id, { digest: diff.digest, folders: ['a'] })
  assert.deepEqual([done.ok, done.back], [true, ['a/x.css']])
  assert.deepEqual([await p.text('a/x.css'), await p.text('b/y.css')], ['1', '2'])
  await p.write('suelto.css', '2') // a loose file of the folder itself is a choice of its own
  assert.deepEqual((await p.store.diff(id)).folders, ['.', 'b'])
  // One project only, or a folder that is a project itself: nothing to choose.
  await p.write('index.html', 'x')
  assert.equal((await p.store.diff(id)).folders, null)
})

test('several projects are told apart with a loose page beside them, and one folder down', async () => {
  const foldersOf = async (files, changed) => {
    const p = await project(files)
    const { id } = await p.store.create({ reason: 'turn' })
    for (const rel of changed) await p.write(rel, 'otro')
    return { p, id, diff: await p.store.diff(id) }
  }
  const loose = await foldersOf({ 'web1/index.html': '1', 'web2/index.html': '1', 'nota.html': '1' }, ['web1/index.html', 'web2/index.html'])
  assert.deepEqual(loose.diff.folders, ['web1', 'web2'])

  const nested = { 'trabajo/web1/package.json': '{}', 'trabajo/web1/a.css': '1', 'trabajo/web2/package.json': '{}', 'trabajo/web2/a.css': '1', 'personal/blog/index.html': '1' }
  const down = await foldersOf(nested, ['trabajo/web1/a.css', 'trabajo/web2/a.css', 'personal/blog/index.html'])
  assert.deepEqual(down.diff.folders, ['personal', 'trabajo/web1', 'trabajo/web2'])
  assert.equal((await down.p.store.restore(down.id, { digest: down.diff.digest, folders: ['trabajo/web1'] })).ok, true)
  assert.deepEqual([await down.p.text('trabajo/web1/a.css'), await down.p.text('trabajo/web2/a.css'), await down.p.text('personal/blog/index.html')], ['1', 'otro', 'otro'])

  const deep = await foldersOf({ 'web/package.json': '{}', 'web/a.css': '1', 'php/public/index.html': '1', 'php/lib/x.js': '1' }, ['web/a.css', 'php/lib/x.js'])
  assert.deepEqual(deep.diff.folders, ['php', 'web'])

  // One of them was deleted whole: it is still a project, and the choice stays.
  const gone = await foldersOf({ 'a/index.html': '1', 'b/index.html': '1' }, ['a/index.html'])
  await rm(join(gone.p.root, 'b'), { recursive: true })
  assert.deepEqual((await gone.p.store.diff(gone.id)).folders, ['a', 'b'])

  // One site with pages in folders of its own is one project.
  const site = await foldersOf({ 'index.html': '1', 'blog/index.html': '1', 'legal/index.html': '1' }, ['blog/index.html', 'legal/index.html'])
  assert.equal(site.diff.folders, null)
  const plain = await foldersOf({ 'inicio.html': '1', 'blog/entrada.html': '1', 'legal/aviso.html': '1' }, ['blog/entrada.html', 'legal/aviso.html'])
  assert.equal(plain.diff.folders, null)
})

test('two restores in a row: each saves first what it finds, and its undo goes back there', async () => {
  const { store, write, text } = await project({ 'index.html': '1' })
  const one = await store.create({ reason: 'start' })
  await write('index.html', '2')
  const two = await store.create({ reason: 'turn' })
  await write('index.html', '3') // by hand
  const back = async id => store.restore(id, { digest: (await store.diff(id)).digest })
  assert.equal((await back(one.id)).ok, true)
  const second = await back(two.id)
  assert.equal(await text('index.html'), '2')
  assert.deepEqual(store.list().map(c => c.reason), ['before-restore', 'before-restore', 'turn', 'start'])
  await back(second.safety)
  assert.equal(await text('index.html'), '1') // where the person was, not where they had been before
})

test('every file the browser or its tools read as code is kept', async () => {
  const p = await project(Object.fromEntries(['a.mjs', 'b.cjs', 'c.less', 'd.sass'].map(rel => [rel, '1'])))
  const { id } = await p.store.create({ reason: 'start' })
  assert.equal(p.store.list()[0].files, 4)
  await p.write('c.less', '2')
  assert.deepEqual((await p.store.diff(id)).back, ['c.less'])
})

test('a turn after a restore counts from what the restore left', async () => {
  const { store, root, write } = await project({ 'index.html': '1', 'a.css': '1' })
  const first = await store.create({ reason: 'start' })
  await write('index.html', '2')
  await store.create({ reason: 'turn' })
  const { digest } = await store.diff(first.id)
  assert.equal((await store.restore(first.id, { digest })).ok, true)
  // The disk is not the last checkpoint's, but nobody has changed it since the restore.
  assert.equal((await store.create({ reason: 'turn' })).created, false)
  assert.equal((await store.create({ reason: 'start' })).created, false)
  await write('a.css', '2')
  assert.equal((await store.create({ reason: 'turn' })).created, true)
  assert.deepEqual(store.list()[0].changed, ['a.css']) // not index.html, which the restore changed
  assert.equal(await readFile(join(root, 'index.html'), 'utf8'), '1')
})

test('asked for by the person, what a restore left is saved as well', async () => {
  const { store, write } = await project({ 'index.html': '1' })
  const first = await store.create({ reason: 'start' })
  await write('index.html', '2')
  await store.create({ reason: 'turn' })
  await store.restore(first.id, { digest: (await store.diff(first.id)).digest })
  assert.equal((await store.create({ reason: 'manual' })).created, true)
  assert.equal((await store.create({ reason: 'manual' })).created, false)
})

test('a restore cut halfway says what it had written', { skip: !posix }, async () => {
  const { store, root, write } = await project({ 'a.css': '1', 'z.css': '1' })
  const first = await store.create({ reason: 'start' })
  await write('a.css', '2')
  await write('z.css', '2')
  const { digest } = await store.diff(first.id)
  await chmod(join(root, 'z.css'), 0o400)
  const res = await store.restore(first.id, { digest })
  assert.deepEqual([res.ok, res.reason, res.path, res.at, res.written], [false, 'failed', 'z.css', first.at, ['a.css']])
})

test('images, fonts, hidden files, dependencies and builds are left out', async () => {
  const p = await project({
    'index.html': '1', 'foto.webp': '1', 'letra.woff2': '1', 'datos.json': '1', '.env.js': '1', '.git/hook.js': '1', 'node_modules/x/i.js': '1',
    'dist/i.js': '1', 'web/build/i.js': '1', 'out/i.js': '1', 'coverage/i.js': '1', 'grande.js': Buffer.alloc(2 * 1024 * 1024 + 1),
  })
  await p.store.create({ reason: 'start' })
  assert.equal(p.store.list()[0].files, 1)
})

test('a folder too large makes no checkpoint and says so', async () => {
  const four = { 'a.css': '1', 'b.css': '1', 'c.css': '1', 'd.css': '1' }
  for (const limits of [{ files: 3, bytes: 1e6, entries: 100 }, { files: 100, bytes: 3, entries: 100 }, { files: 100, bytes: 1e6, entries: 3 }]) {
    const p = await project(four, { limits })
    assert.deepEqual(await p.store.create({ reason: 'start' }), { tooBig: true })
    assert.equal(p.store.tooBig, true)
    assert.equal(p.store.list().length, 0)
    await rm(join(p.root, 'd.css'))
    assert.equal((await p.store.create({ reason: 'start' })).created, true)
    assert.equal(p.store.tooBig, false)
  }
})

test('keeps the last 50 or 500 MB and drops contents nobody uses', async () => {
  const p = await project({ 'a.css': 'uno', 'fijo.css': 'igual' }, { max: 2 })
  const first = await p.store.create({ reason: 'turn' })
  await p.store.attachShot(first.id, { full: Buffer.from('F'), thumb: Buffer.from('T'), page: '/' })
  for (const v of ['dos', 'tres']) { await p.write('a.css', v); await p.store.create({ reason: 'turn' }) }
  assert.equal(p.store.list().length, 2)
  assert.equal((await p.objects()).length, 3) // dos, tres, igual
  assert.deepEqual((await readdir(p.dir)).filter(f => f.startsWith(first.id)), [])
  assert.deepEqual(await readdir(join(p.dir, 'shots')), [])
  // By size, the newest one always stays, however large.
  const q = await project({ 'a.css': 'x'.repeat(100) }, { maxBytes: 50 })
  await q.store.create({ reason: 'turn' })
  await q.write('a.css', 'y'.repeat(100))
  const last = await q.store.create({ reason: 'turn' })
  assert.deepEqual(q.store.list().map(c => c.id), [last.id])
  assert.equal((await q.objects()).length, 1)
})

test('the checkpoint being restored is never dropped to make room for the safety one', async () => {
  const p = await project({ 'a.css': 'uno' }, { max: 2 })
  const oldest = await p.store.create({ reason: 'turn' })
  await p.write('a.css', 'dos')
  await p.store.create({ reason: 'turn' })
  await p.write('a.css', 'tres')
  const done = await p.store.restore(oldest.id, { digest: (await p.store.diff(oldest.id)).digest })
  assert.equal(done.ok, true)
  assert.equal(await p.text('a.css'), 'uno')
  assert.ok(p.store.list().some(c => c.id === done.safety))
})

test('a content lost or damaged on disk stops the restore before anything is written', async () => {
  const p = await project({ 'a.css': 'uno', 'b.css': 'uno b' })
  const { id } = await p.store.create({ reason: 'turn' })
  await p.write('a.css', 'dos'); await p.write('b.css', 'dos b')
  const rec = JSON.parse(await readFile(join(p.dir, `${id}.json`), 'utf8'))
  await writeFile(join(p.dir, 'objects', rec.files['b.css']), 'dañado')
  const res = await p.store.restore(id, { digest: (await p.store.diff(id)).digest })
  assert.deepEqual([res.ok, res.reason, res.path], [false, 'failed', 'b.css'])
  assert.deepEqual([await p.text('a.css'), await p.text('b.css')], ['dos', 'dos b'])
})

test('survives a restart and a broken file', async () => {
  const p = await project({ 'a.css': 'uno' })
  const a = await p.store.create({ reason: 'turn', summary: 'Primero' })
  await p.write('a.css', 'dos')
  const b = await p.store.create({ reason: 'manual' })
  await p.store.attachShot(a.id, { full: Buffer.from('F'), thumb: Buffer.from('T'), page: '/precios.html' })
  await writeFile(join(p.dir, '20261219-100000-abcd.json'), '{ roto')
  await writeFile(join(p.dir, '20261219-100001-abcd.json'), '{"id":"20261219-100001-abcd"}')
  const again = p.make()
  await again.load()
  assert.deepEqual(again.list(), p.store.list())
  assert.deepEqual(again.list().map(c => [c.id, c.shot, c.page]), [[b.id, false, null], [a.id, true, '/precios.html']])
  assert.equal((await again.shot(a.id, 'full')).toString(), 'F')
  assert.equal((await again.shot(a.id, 'thumb')).toString(), 'T')
  assert.equal(await again.shot(b.id, 'thumb'), null)
  assert.equal(await again.shot(a.id, '../x'), null)
  assert.equal((await again.create({ reason: 'start' })).created, false)
})

test('operations asked at once go one after another', async () => {
  const p = await project({ 'a.css': 'uno' })
  const all = await Promise.all([1, 2, 3].map(() => p.store.create({ reason: 'manual' })))
  assert.deepEqual(all.map(r => r.created), [true, false, false])
  assert.equal(new Set(all.map(r => r.id)).size, 1)
})

test('what it keeps is private', { skip: !posix }, async () => {
  const p = await project({ 'a.css': 'uno' })
  const { id } = await p.store.create({ reason: 'turn' })
  await p.store.attachShot(id, { full: Buffer.from('F'), thumb: Buffer.from('T'), page: '/' })
  const mode = async path => (await stat(join(p.dir, path))).mode & 0o777
  for (const dir of ['.', 'objects', 'shots']) assert.equal(await mode(dir), 0o700, dir)
  const [object] = await p.objects()
  for (const file of [`${id}.json`, `objects/${object}`, `shots/${id}.webp`, `shots/${id}.png`]) assert.equal(await mode(file), 0o600, file)
})
