// What the console works out from what the server says, apart from how it is drawn. Texts by their key.

const ACTIVITY = 8
const GROUPS = [['restore.back', 'back'], ['restore.recreated', 'recreated'], ['restore.newer', 'newer']]
const GOT_IN = { inTurn: 'activity.inTurn', newTurn: 'activity.newTurn' }

/** How much the site shrinks to fit: never made bigger. With no room yet (not drawn), as it is. */
export const viewScale = (available, width) => (available > 0 ? Math.min(1, available / width) : 1)

/** Restoring waits while Claude works; a session that went away works no more. */
export const canRestore = control => (control?.listening && control.working ? 'working' : 'yes')

/** Which of the folders to choose from a file is in: the closest one, as a project may be inside another folder. */
function folderOf(path, folders) {
  const around = (folders ?? []).filter(folder => path.startsWith(`${folder}/`)).sort((a, b) => b.length - a.length)
  return around[0] ?? (path.includes('/') ? path.slice(0, path.indexOf('/')) : '.')
}

/** The files of each kind, of the folders chosen when there are several projects; the kinds with none are left out. */
export function restoreGroups(diff, chosen = diff.folders) {
  const isIn = path => !diff.folders || chosen.includes(folderOf(path, diff.folders))
  return GROUPS.map(([key, kind]) => ({ key, files: diff[kind].filter(isIn) })).filter(group => group.files.length)
}

/** How many files would change in each folder. */
export function folderCounts(diff) {
  const changed = [...diff.back, ...diff.recreated].map(path => folderOf(path, diff.folders))
  return (diff.folders ?? []).map(folder => ({ folder, count: changed.filter(f => f === folder).length }))
}

/** What Claude is doing, as far as the session listening says: a mark, a text and what goes with it. */
export function stateOf(control, live = []) {
  const says = (mark, key, vars = {}, more = null) => ({ mark, key, vars, more: more && { vars: {}, ...more } })
  if (!control?.listening) return says('none', 'status.claude.none', {}, { key: 'console.siteStays' })
  if (control.paused) return says('paused', 'panel.state.paused', {}, { key: 'panel.next', vars: { action: control.paused.action } })
  if (!control.working) return control.stoppedAt === undefined ? says('idle', 'status.claude.idle') : says('stopped', 'panel.state.stopped', { time: control.stoppedAt })
  if (control.pauseArmed) return says('working', 'status.claude.working', {}, { key: 'panel.pauseArmed' })
  if (live.length > 1) return says('working', 'status.claude.working', {}, { key: 'panel.writers', vars: { count: live.length } })
  return says('working', 'status.claude.working', {}, live.length ? writing(live[0]) : null)
}
const writing = ({ path, kind }) => ({ key: kind === 'edit' ? 'panel.phase.editing' : 'panel.phase.writing', vars: { file: path } })

/** What has happened, newest first; what is being written now has no time yet. The end of a session is here too. */
export function activityOf({ live = [], partials = [], session = {}, control = {} } = {}) {
  const past = [
    ...(session.saved ?? []).map(({ path, at }) => ({ at, key: 'activity.saved', vars: { file: path } })),
    ...partials.map(({ path, at }) => ({ at, key: 'panel.phase.cut', vars: { file: path } })),
    ...(control?.comments ?? []).filter(c => GOT_IN[c.state]).map(c => ({ at: c.at, key: GOT_IN[c.state], vars: {} })),
    ...(session.lastCut && session.lastCut.at >= (session.startedAt ?? 0) ? [{ at: session.lastCut.at, key: 'activity.cut', vars: { reason: session.lastCut.reason } }] : []),
    ...(session.state === 'ended' ? [{ at: session.endedAt, key: 'activity.ended', vars: { reason: session.endReason } }] : []),
    ...(session.state === 'lost' ? [{ at: session.endedAt, key: 'activity.lost', vars: {} }] : []),
  ].sort((a, b) => b.at - a.at)
  return [...live.map(call => ({ at: null, ...writing(call) })), ...past].slice(0, ACTIVITY)
}
