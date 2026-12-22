// The phone's access in the panel and in /live movil.
import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

import { t } from '../shared/strings.mjs'
import { OPEN_DOOR, PHONE_LINK, PROJECT_JSON, SERVER, SERVER_JSON, START, world } from './test-world'
import type { WorldOptions } from './test-world'

const pane = (surface: 'terminal' | 'desktop' | 'vscode' | 'mobile', bodyColumns = 60) => ({
  plugin: 'live-view-design',
  component: 'Pane',
  requestId: 'live-view-design',
  surface,
  props: { title: 'Live View Design', isFocused: false, bodyColumns, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const)
const LINKED = { [SERVER_JSON]: SERVER, [PROJECT_JSON]: JSON.stringify({ root: '/p', enabled: true }) }
const RUN = (args: string) => ({ command: 'live', args, origin: { kind: 'composer' } as const, presentation: { isFullscreen: false, columns: 80 } })
const es = (key: string) => t('es', key)
const NOTES = ['mobile.sameWifi', 'mobile.trust', 'mobile.expires'].map(es)

async function linked($: Engine, on: On, options: WorldOptions = {}) {
  const w = world(on, { files: LINKED, language: 'español', ...options })
  await $.session.start(START)
  await w.clock.settle()
  return w
}

type World = Awaited<ReturnType<typeof linked>>
/** The door changed on the server's side, and the sessions are told to ask again. */
async function changes(w: World, now: Record<string, unknown>) {
  w.door.now = now
  w.queueAction({ id: `m${Math.random()}`, kind: 'mobile' })
  await w.clock.advance(300)
}
const asked = (w: World) => w.posts.filter(p => p.path === '/__lvd/api/mobile').map(p => p.body)

test('the button opens it and the panel shows the code, the link and the three notes', async ($, on) => {
  const w = await linked($, on)
  for (const surface of ['desktop', 'vscode'] as const) {
    const ui = await $.ui.mount(pane(surface))
    expect(await ui.find({ type: 'Text', text: es('mobile.title') })).toBeUndefined()
    await ui.press({ key: 'mobile' })
    expect(asked(w).at(-1)).toEqual({ on: true })
    const code = await ui.find({ type: 'Svg' })
    expect(code?.props.source).toBe(OPEN_DOOR.svg)
    expect(code?.props.alt).toBe(es('mobile.qrAlt'))
    for (const text of [es('mobile.title'), es('mobile.scan'), PHONE_LINK, ...NOTES, es('mobile.waiting')]) {
      const found = await ui.findAll({ type: 'Text', text })
      expect(found.length).toBe(1)
      expect(found[0]?.props.dimColor).toBeFalsy()
    }
    expect(await ui.find({ type: 'Button', text: es('mobile.open') })).toBeUndefined() // one thing at a time
    await ui.press({ key: 'mobile-close' })
    expect(asked(w).at(-1)).toEqual({ on: false })
    expect(await ui.find({ type: 'Text', text: PHONE_LINK })).toBeUndefined()
    expect(await ui.find({ type: 'Button', text: es('mobile.open') })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Acceso del móvil cerrado/ })).toBeUndefined() // they closed it themselves
    await ui.unmount()
  }
})

test('in a terminal the code is written in black on white, and only where it fits', async ($, on) => {
  await linked($, on, { surfaces: ['terminal'] })
  const wide = await $.ui.mount(pane('terminal'))
  await wide.press({ key: 'mobile' })
  for (const line of OPEN_DOOR.text) expect((await wide.find({ type: 'Text', text: line }))?.props).toMatchObject({ color: '#000000', backgroundColor: '#ffffff' })
  expect(await wide.find({ type: 'Text', text: PHONE_LINK })).toBeDefined()
  await wide.unmount()
  const narrow = await $.ui.mount(pane('terminal', 44))
  expect(await narrow.find({ type: 'Text', text: OPEN_DOOR.text[0] })).toBeUndefined()
  expect(await narrow.find({ type: 'Text', text: es('mobile.scan') })).toBeUndefined() // there is no code to scan
  expect(await narrow.find({ type: 'Text', text: PHONE_LINK })).toBeDefined()
  await narrow.unmount()
})

test('on the phone itself the panel gives the link: nobody scans their own screen', async ($, on) => {
  await linked($, on)
  const ui = await $.ui.mount(pane('mobile'))
  await ui.press({ key: 'mobile' })
  expect(await ui.find({ type: 'Svg' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: PHONE_LINK })).toBeDefined()
  await ui.unmount()
})

test('the panel follows the phone', async ($, on) => {
  const w = await linked($, on)
  const ui = await $.ui.mount(pane('desktop'))
  await ui.press({ key: 'mobile' })
  await changes(w, { ...OPEN_DOOR, phones: 1 })
  expect(await ui.find({ type: 'Text', text: es('mobile.connected.one') })).toBeDefined()
  expect(await ui.find({ type: 'Svg' })).toBeUndefined() // the code has done its work; the link stays, for another
  for (const text of [PHONE_LINK, es('mobile.trust')]) expect(await ui.find({ type: 'Text', text })).toBeDefined()
  for (const text of [es('mobile.scan'), es('mobile.sameWifi'), es('mobile.expires')]) expect(await ui.find({ type: 'Text', text })).toBeUndefined()
  await changes(w, { ...OPEN_DOOR, phones: 2 })
  expect(await ui.find({ type: 'Text', text: '2 dispositivos conectados' })).toBeDefined()
  await changes(w, OPEN_DOOR)
  expect(await ui.find({ type: 'Text', text: es('mobile.waiting') })).toBeDefined()
  expect(await ui.find({ type: 'Svg' })).toBeDefined()
  await ui.unmount()
})

test('it says why it closed', async ($, on) => {
  const w = await linked($, on)
  const ui = await $.ui.mount(pane('desktop'))
  for (const [why, says] of [['idle', 'mobile.closed.idle'], ['network', 'mobile.closed.network'], ['session', null], ['stop', null]] as const) {
    await ui.press({ key: 'mobile' })
    await changes(w, { open: false, closed: why })
    expect((await ui.findAll({ type: 'Text', text: /móvil/ })).map(found => found.text)).toEqual(says ? [es(says)] : [])
    expect(await ui.find({ type: 'Button', text: es('mobile.open') })).toBeDefined()
  }
  await ui.unmount()
})

test('a session that never had it open does not tell why it closed, and one that starts with it open shows it', async ($, on) => {
  const w = await linked($, on)
  const ui = await $.ui.mount(pane('desktop'))
  await changes(w, { open: false, closed: 'idle' })
  expect(await ui.find({ type: 'Text', text: es('mobile.closed.idle') })).toBeUndefined()
  await changes(w, OPEN_DOOR) // another session of the project opened it
  expect(await ui.find({ type: 'Text', text: PHONE_LINK })).toBeDefined()
  await ui.unmount()
})

test('without a network it says so', async ($, on) => {
  const w = await linked($, on)
  const ui = await $.ui.mount(pane('desktop'))
  for (const [refuses, says] of [['no-network', 'mobile.noNetwork'], ['failed', 'mobile.failed']] as const) {
    w.door.refuses = refuses
    await ui.press({ key: 'mobile' })
    expect(await ui.find({ type: 'Text', text: es(says) })).toBeDefined()
    expect(await ui.find({ type: 'Button', text: es('mobile.open') })).toBeDefined()
  }
  w.door.refuses = undefined
  await ui.press({ key: 'mobile' })
  expect(await ui.find({ type: 'Text', text: es('mobile.failed') })).toBeUndefined()
  await ui.unmount()
})

test('a server that does not answer is not said to have closed it', async ($, on) => {
  const w = await linked($, on)
  const ui = await $.ui.mount(pane('desktop'))
  w.net.down = true
  await ui.press({ key: 'mobile' })
  expect(await ui.find({ type: 'Text', text: es('mobile.failed') })).toBeDefined()
  w.net.down = false
  await ui.press({ key: 'mobile' })
  w.net.down = true
  await ui.press({ key: 'mobile-close' })
  expect(w.toasts.at(-1)).toBe(es('console.down'))
  expect(await ui.find({ type: 'Text', text: PHONE_LINK })).toBeDefined()
  await ui.unmount()
})

test('/live movil and /live mobile open it, and the conversation never holds the link', async ($, on) => {
  const appended: string[] = []
  on('session.append', (_, e) => {
    appended.push(JSON.stringify(e))
    return { value: { uuid: 'u1' } } as never
  })
  const w = await linked($, on)
  for (const word of ['movil', 'móvil', 'mobile', ' MOVIL ']) {
    const before = asked(w).length
    const { text } = await $.command.run(RUN(word))
    expect(text).toBe(es('mobile.said'))
    expect(asked(w).slice(before)).toEqual([{ on: true }])
    expect(w.opens.at(-1)?.id).toBe('live-view-design')
  }
  const ui = await $.ui.mount(pane('desktop'))
  expect(await ui.find({ type: 'Text', text: PHONE_LINK })).toBeDefined()
  await ui.unmount()
  await w.clock.advance(500)
  const told = [...appended, ...w.submits.map(s => s.text), ...w.toasts].join('\n')
  expect(told).not.toContain('192.168.1.33')
  await $.command.run(RUN(''))
  expect((await $.command.run(RUN(''))).text).not.toContain('192.168.1.33')
})

test('/live movil starts the server when there is none, and says why it cannot open', async ($, on) => {
  const w = world(on, { language: 'español', onRun: (_, disk) => { disk[SERVER_JSON] = SERVER } })
  await $.session.start(START)
  w.door.refuses = 'no-network'
  const { text } = await $.command.run(RUN('movil'))
  expect(text).toContain(es('live.starting'))
  expect(text).toContain(es('mobile.noNetwork'))
  expect(text).not.toContain(es('mobile.said'))
})
