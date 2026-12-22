import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { detectProject } from '../server/detect.mjs'

const made = []
after(async () => { for (const d of made) await rm(d, { recursive: true, force: true }) })

async function proj({ deps, scripts, files = {}, noPackage, rawPackage, name = 'demo' } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'lvd-detect-'))
  made.push(root)
  if (rawPackage !== undefined) await writeFile(join(root, 'package.json'), rawPackage)
  else if (!noPackage) await writeFile(join(root, 'package.json'), JSON.stringify({ name, devDependencies: deps ?? {}, scripts: scripts ?? {} }))
  for (const [f, body] of Object.entries(files)) {
    await mkdir(dirname(join(root, f)), { recursive: true })
    await writeFile(join(root, f), body)
  }
  return root
}

test('next wins over vite', async () => {
  assert.equal((await detectProject(await proj({ deps: { next: '15', vite: '6' }, scripts: { dev: 'next dev' } }))).kind, 'next')
})

test('astro, sveltekit and vite in that order', async () => {
  assert.equal((await detectProject(await proj({ deps: { astro: '5', vite: '6' }, scripts: { dev: 'astro dev' } }))).kind, 'astro')
  assert.equal((await detectProject(await proj({ deps: { '@sveltejs/kit': '2', vite: '6' }, scripts: { dev: 'vite dev' } }))).kind, 'sveltekit')
})

test('vite with pnpm and deps', async () => {
  const info = await detectProject(await proj({ deps: { vite: '6' }, scripts: { dev: 'vite --port 5190' }, files: { 'pnpm-lock.yaml': '', 'node_modules/.keep': '' } }))
  assert.deepEqual([info.kind, info.packageManager, info.script, info.scriptText, info.hasDeps, info.packageName], ['vite', 'pnpm', 'dev', 'vite --port 5190', true, 'demo'])
})

test('dev-only package is generic, npm by default, and lacks nothing: it declares no dependencies', async () => {
  const i = await detectProject(await proj({ scripts: { dev: 'serve .', start: 'node server.js' } }))
  assert.deepEqual([i.kind, i.script, i.scriptText, i.packageManager, i.hasDeps], ['generic', 'dev', 'serve .', 'npm', true])
})

test('a start script is never run: start-only packages are served as static files', async () => {
  const generic = await detectProject(await proj({ scripts: { start: 'serve .' } }))
  assert.deepEqual([generic.kind, generic.script, generic.scriptText], ['static', null, null])
  const next = await detectProject(await proj({ deps: { next: '15' }, scripts: { start: 'next start' } }))
  assert.deepEqual([next.kind, next.script], ['static', null])
})

test('plain HTML folder is static', async () => {
  const i = await detectProject(await proj({ noPackage: true, files: { 'index.html': '<h1>x</h1>' } }))
  assert.deepEqual([i.kind, i.packageManager, i.script, i.launch], ['static', null, null, null])
})

test('package without dev or start scripts is static', async () => {
  assert.equal((await detectProject(await proj({ scripts: { build: 'x' } }))).kind, 'static')
})

test('broken package.json does not crash and reads as static', async () => {
  assert.equal((await detectProject(await proj({ rawPackage: '{oops' }))).kind, 'static')
})

test('launch.json with a port is respected', async () => {
  const root = await proj({ deps: { vite: '6' }, scripts: { dev: 'vite' }, files: { '.claude/launch.json': JSON.stringify({ version: '0.0.1', configurations: [{ name: 'other', runtimeExecutable: 'npm', runtimeArgs: [], port: 1, cwd: '/somewhere/else' }, { name: 'web', runtimeExecutable: 'npm', runtimeArgs: ['run', 'dev'], port: 5180 }] }) } })
  assert.deepEqual((await detectProject(root)).launch, { name: 'web', runtimeExecutable: 'npm', runtimeArgs: ['run', 'dev'], port: 5180 })
})

test('yarn and bun lockfiles', async () => {
  assert.equal((await detectProject(await proj({ deps: { vite: '6' }, scripts: { dev: 'vite' }, files: { 'yarn.lock': '' } }))).packageManager, 'yarn')
  assert.equal((await detectProject(await proj({ deps: { vite: '6' }, scripts: { dev: 'vite' }, files: { 'bun.lock': '' } }))).packageManager, 'bun')
})

test('dependencies are missing only when what is declared is nowhere to be found', async () => {
  const dev = { scripts: { dev: 'vite' }, deps: { vite: '*' } }
  assert.equal((await detectProject(await proj(dev))).hasDeps, false)
  assert.equal((await detectProject(await proj({ ...dev, files: { 'node_modules/vite/package.json': '{}' } }))).hasDeps, true)
  assert.equal((await detectProject(await proj({ ...dev, files: { '.pnp.cjs': '' } }))).hasDeps, true, 'Yarn without node_modules')
  const mono = await proj({ files: { 'node_modules/vite/package.json': '{}', 'packages/web/package.json': JSON.stringify({ name: 'web', scripts: dev.scripts, dependencies: { vite: '*' } }), 'packages/web/index.html': '' } })
  assert.equal((await detectProject(join(mono, 'packages/web'))).hasDeps, true, 'a workspace keeps them in the folder above')
})

test('a static site with a launch.json is still served by us', async () => {
  const root = await proj({ noPackage: true, files: { 'index.html': '', '.claude/launch.json': JSON.stringify({ configurations: [{ name: 'web', runtimeExecutable: 'npx', runtimeArgs: ['serve'], port: 3000 }] }) } })
  const found = await detectProject(root)
  assert.deepEqual([found.kind, found.launch.port], ['static', 3000])
})
