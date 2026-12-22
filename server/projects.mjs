// Which projects a folder holds: with Claude Code open in Documents, going back must not undo the others. A
// folder is a project when it has its own Git, its package.json or its index.html; a page of another name makes it one
// only if there is nothing better around it.
const PROJECT = 2
const PAGE = 1
const DEPTH = 3 // how far down a folder may be a project of its own: Documents/work/client/site

/** What the names in a folder say of it. */
export function markOf(names) {
  if (names.some(name => name === '.git' || name === 'package.json' || /^index\.html?$/i.test(name))) return PROJECT
  return names.some(name => /\.html?$/i.test(name)) ? PAGE : 0
}

/** The projects of a folder that holds several, or null when it is one itself. `marks`: folder ('' is the top one) → its mark. */
export function projectsIn(marks) {
  const top = { mark: 0, inside: new Map() }
  for (const [dir, mark] of marks) {
    let at = top
    for (const name of dir ? dir.split('/') : []) {
      if (!at.inside.has(name)) at.inside.set(name, { mark: 0, inside: new Map() })
      at = at.inside.get(name)
    }
    at.mark = Math.max(at.mark, mark)
  }
  // `sure`: a project by its own marks, not just a folder with some page in it.
  const find = ({ mark, inside }, dir, depth) => {
    if (mark === PROJECT) return [{ dir, sure: true }]
    const below = [...inside].flatMap(([name, folder]) => find(folder, dir ? `${dir}/${name}` : name, depth + 1))
    const sure = below.filter(p => p.sure).length
    if (depth === 0 || (sure > 1 && depth < DEPTH)) return below
    return mark || below.length ? [{ dir, sure: sure > 0 }] : []
  }
  const found = find(top, '', 0)
  if (top.mark === PROJECT || (top.mark ? found.filter(p => p.sure) : found).length < 2) return null
  return found.map(p => p.dir)
}

/** The choice a file belongs to: its project, or else the first folder on its way ('.' for one in the top folder itself). */
export function folderOf(path, projects) {
  return projects.find(dir => path.startsWith(`${dir}/`)) ?? (path.includes('/') ? path.slice(0, path.indexOf('/')) : '.')
}

/** The project of the page on screen, if it is one of them. */
export function projectOfPage(page, projects) {
  try {
    const path = decodeURIComponent(page).replace(/^\/+/, '')
    return projects.find(dir => path === dir || path.startsWith(`${dir}/`)) ?? null
  } catch {
    return null
  }
}
