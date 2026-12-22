// Project detection: which kind of project, how it is served, whether its dependencies are installed.
import { readFile, access } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { normalizePath } from '../shared/rules.mjs'

async function exists(p) {
  try { await access(p); return true } catch { return false }
}

async function readJsonOrNull(p) {
  try { return JSON.parse(await readFile(p, 'utf8')) } catch { return null }
}

async function launchConfig(root) {
  const doc = await readJsonOrNull(join(root, '.claude', 'launch.json'))
  const configs = Array.isArray(doc?.configurations) ? doc.configurations : []
  const here = normalizePath(resolve(root))
  for (const c of configs) {
    if (typeof c?.port !== 'number' || typeof c.runtimeExecutable !== 'string') continue
    if (c.cwd !== undefined && normalizePath(resolve(root, c.cwd)) !== here) continue
    return { name: String(c.name ?? ''), runtimeExecutable: c.runtimeExecutable, runtimeArgs: Array.isArray(c.runtimeArgs) ? c.runtimeArgs.map(String) : [], port: c.port }
  }
  return null
}

async function packageManager(root) {
  if (await exists(join(root, 'pnpm-lock.yaml'))) return 'pnpm'
  if (await exists(join(root, 'yarn.lock'))) return 'yarn'
  if ((await exists(join(root, 'bun.lockb'))) || (await exists(join(root, 'bun.lock')))) return 'bun'
  return 'npm'
}

/** Whether what the project declares is installed: here, or above it, where a workspace and Yarn's PnP keep it. */
async function hasInstalled(root, names) {
  if (!names.length || (await exists(join(root, 'node_modules')))) return true
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    if ((await exists(join(dir, '.pnp.cjs'))) || (await exists(join(dir, 'node_modules', names[0])))) return true
    if (dirname(dir) === dir) return false
  }
}

/** @returns {Promise<{kind: string, packageManager: string|null, script: string|null, scriptText: string|null, packageName: string|null, hasDeps: boolean, launch: object|null}>} */
export async function detectProject(root) {
  const launch = await launchConfig(root)
  const hasPackage = await exists(join(root, 'package.json'))
  const pkg = hasPackage ? await readJsonOrNull(join(root, 'package.json')) : null
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) }
  const hasDeps = await hasInstalled(root, Object.keys(deps))
  const base = { packageManager: hasPackage ? await packageManager(root) : null, script: null, scriptText: null, packageName: null, hasDeps, launch }
  if (!pkg || typeof pkg !== 'object') return { kind: 'static', ...base }

  const scripts = pkg.scripts ?? {}
  // Only `dev` is ever run: `start` is often a production server or something else entirely.
  const script = typeof scripts.dev === 'string' ? 'dev' : null
  const info = { ...base, script, scriptText: script ? scripts[script] : null, packageName: typeof pkg.name === 'string' ? pkg.name : null }

  let kind = 'static'
  if (deps.next) kind = 'next'
  else if (deps.astro) kind = 'astro'
  else if (deps['@sveltejs/kit']) kind = 'sveltekit'
  else if (deps.vite) kind = 'vite'
  else if (script) kind = 'generic'
  if (kind !== 'static' && !script && !launch) kind = 'static'
  return { kind, ...info }
}
