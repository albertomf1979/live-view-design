// What the console works out from the server's answers, outside the browser.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activityOf, canRestore, folderCounts, restoreGroups, stateOf, viewScale } from '../client/console-logic.mjs'

test('viewScale fits the site in what there is, and never makes it bigger', () => {
  assert.equal(viewScale(700, 1440), 700 / 1440)
  assert.equal(viewScale(1440, 390), 1)
  assert.equal(viewScale(0, 1440), 1) // hidden: nothing to fit it in yet
})

test('canRestore says no while Claude works, and only then', () => {
  assert.equal(canRestore({ listening: true, working: true }), 'working')
  assert.equal(canRestore({ listening: true, working: true, paused: { action: 'x' } }), 'working')
  assert.equal(canRestore({ listening: true, working: false }), 'yes')
  assert.equal(canRestore({ listening: false, working: true }), 'yes') // the session went away without a word
  assert.equal(canRestore(null), 'yes')
})

const DIFF = { back: ['taller/index.html', 'taller/css/a.css', 'cuenta/app.js', 'suelto.html'], recreated: ['cuenta/b.js'], newer: ['taller/salidas.html'], folders: ['.', 'cuenta', 'taller'], folder: 'taller' }

test('restoreGroups lists what goes back, what is created again and what stays, without empty ones', () => {
  assert.deepEqual(restoreGroups({ back: ['a.html'], recreated: [], newer: ['b.html'], folders: null }), [{ key: 'restore.back', files: ['a.html'] }, { key: 'restore.newer', files: ['b.html'] }])
  assert.deepEqual(restoreGroups({ back: [], recreated: [], newer: [], folders: null }), [])
  // With several projects, only the folders that are ticked.
  assert.deepEqual(restoreGroups(DIFF, ['taller']).map(g => [g.key, g.files]), [['restore.back', ['taller/index.html', 'taller/css/a.css']], ['restore.newer', ['taller/salidas.html']]])
  assert.deepEqual(restoreGroups(DIFF, ['.', 'cuenta']).map(g => [g.key, g.files]), [['restore.back', ['cuenta/app.js', 'suelto.html']], ['restore.recreated', ['cuenta/b.js']]])
  assert.deepEqual(restoreGroups(DIFF, []), [])
})

test('folderCounts says how many files of each folder go back', () => {
  assert.deepEqual(folderCounts(DIFF), [{ folder: '.', count: 1 }, { folder: 'cuenta', count: 2 }, { folder: 'taller', count: 2 }])
})

test('a project one folder down has its own files, and the loose ones beside it theirs', () => {
  const diff = { back: ['trabajo/uno/a.css', 'trabajo/dos/a.css', 'trabajo/nota.css'], recreated: [], newer: ['trabajo/uno/b.css'], folders: ['trabajo', 'trabajo/dos', 'trabajo/uno'] }
  assert.deepEqual(folderCounts(diff).map(f => f.count), [1, 1, 1])
  assert.deepEqual(restoreGroups(diff, ['trabajo/uno']).map(g => g.files), [['trabajo/uno/a.css'], ['trabajo/uno/b.css']])
  assert.deepEqual(restoreGroups(diff, ['trabajo']).map(g => g.files), [['trabajo/nota.css']])
})

test('stateOf says what Claude is doing', () => {
  const s = (control, live = []) => { const { mark, key, more } = stateOf(control, live); return [mark, key, more?.key ?? null, more?.vars ?? null] }
  assert.deepEqual(s(null), ['none', 'status.claude.none', 'console.siteStays', {}])
  assert.deepEqual(s({ listening: false, working: true }), ['none', 'status.claude.none', 'console.siteStays', {}])
  assert.deepEqual(s({ listening: true, working: true }, [{ path: 'css/a.css', kind: 'edit' }]), ['working', 'status.claude.working', 'panel.phase.editing', { file: 'css/a.css' }])
  assert.deepEqual(s({ listening: true, working: true }, [{ path: 'a.html', kind: 'write' }, { path: 'b.html', kind: 'write' }]), ['working', 'status.claude.working', 'panel.writers', { count: 2 }])
  assert.deepEqual(s({ listening: true, working: true, pauseArmed: true }), ['working', 'status.claude.working', 'panel.pauseArmed', {}])
  assert.deepEqual(s({ listening: true, working: true, paused: { action: 'Write · a.css' } }), ['paused', 'panel.state.paused', 'panel.next', { action: 'Write · a.css' }])
  assert.deepEqual(stateOf({ listening: true, working: false, stoppedAt: 5 }, []), { mark: 'stopped', key: 'panel.state.stopped', vars: { time: 5 }, more: null })
  assert.deepEqual(s({ listening: true, working: false }), ['idle', 'status.claude.idle', null, null])
})

test('activityOf puts together what is being written, what was saved and the comments that got in, newest first', () => {
  const status = {
    live: [{ path: 'css/a.css', kind: 'write' }],
    session: { saved: [{ path: 'a.html', at: 10 }, { path: 'b.html', at: 30 }] },
    control: { comments: [{ id: '1', text: 'x', at: 20, state: 'inTurn' }, { id: '2', text: 'y', at: 25, state: 'waiting' }, { id: '3', text: 'z', at: 40, state: 'newTurn' }] },
  }
  assert.deepEqual(activityOf(status), [
    { at: null, key: 'panel.phase.writing', vars: { file: 'css/a.css' } },
    { at: 40, key: 'activity.newTurn', vars: {} },
    { at: 30, key: 'activity.saved', vars: { file: 'b.html' } },
    { at: 20, key: 'activity.inTurn', vars: {} },
    { at: 10, key: 'activity.saved', vars: { file: 'a.html' } },
  ])
  assert.deepEqual(activityOf({}), [])
  // When the session went, or its turn was cut, is not folded away with the project's details.
  const cut = { state: 'ended', startedAt: 5, endedAt: 50, endReason: 'clear', lastCut: { at: 45, reason: 'error' } }
  assert.deepEqual(activityOf({ session: cut, partials: [{ path: 'c.html', at: 44 }] }).map(a => [a.at, a.key, a.vars]), [[50, 'activity.ended', { reason: 'clear' }], [45, 'activity.cut', { reason: 'error' }], [44, 'panel.phase.cut', { file: 'c.html' }]])
  assert.deepEqual(activityOf({ session: { state: 'lost', startedAt: 5, endedAt: 9, lastCut: { at: 3, reason: 'error' } } }).map(a => a.key), ['activity.lost']) // the cut was another session's
  const many = Array.from({ length: 30 }, (_, i) => ({ path: `${i}.html`, at: i }))
  assert.equal(activityOf({ session: { saved: many } }).length, 8)
})
