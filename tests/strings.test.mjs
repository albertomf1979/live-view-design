import { test } from 'node:test'
import assert from 'node:assert/strict'
import { STRINGS, checkpointTime, formatClock, formatSize, sessionLine, t } from '../shared/strings.mjs'

const at = () => '10:30'

test('a turn cut shows its time, reason and last file until something is saved again', () => {
  const s = { state: 'active', startedAt: 1, lastCut: { at: 50, reason: 'aborted' }, lastFile: { path: 'index.html', at: 40 } }
  // «Interrupted» is the line's own word: the reason is not said twice; another reason is said.
  assert.equal(sessionLine('es', s, at), 'Turno interrumpido a las 10:30 · último archivo: index.html')
  assert.equal(sessionLine('en', s, at), 'Turn interrupted at 10:30 · last file: index.html')
  const error = sessionLine('es', { ...s, lastCut: { at: 50, reason: 'error' } }, at)
  assert.ok(error.includes(t('es', 'reason.error')) && error.includes('index.html'), error)
  assert.equal(sessionLine('es', { ...s, lastFile: { path: 'b.css', at: 60 } }, at), t('es', 'status.session.active'))
  assert.equal(sessionLine('es', { ...s, startedAt: 70 }, at), t('es', 'status.session.active'))
})

test('an ended session shows its time, reason and last file', () => {
  const line = sessionLine('en', { state: 'ended', endedAt: 5, endReason: 'clear', lastFile: { path: 'a.html', at: 1 } }, at)
  assert.ok(line.includes('10:30') && line.includes(t('en', 'reason.clear')) && line.includes('a.html'), line)
})

test('formatSize writes bytes the way each language does', () => {
  assert.equal(formatSize('es', 3277), '3,2 KB')
  assert.equal(formatSize('en', 3277), '3.2 KB')
  assert.equal(formatSize('es', 512), '512 B')
  assert.equal(formatSize('en', 2.5 * 1024 * 1024), '2.5 MB')
})

test("the styles-phase notices say what they should", () => {
  assert.equal(t('es', 'page.writingStyles', { size: '3,2 KB' }), 'Escribiendo estilos · 3,2 KB')
  assert.equal(t('en', 'page.writingStyles', { size: '3.2 KB' }), 'Writing styles · 3.2 KB')
  assert.equal(t('es', 'page.writingStylesOf', { file: 'nueva.html' }), 'Escribiendo los estilos de nueva.html')
  assert.equal(t('en', 'page.writingStylesOf', { file: 'nueva.html' }), 'Writing the styles of nueva.html')
  assert.equal(t('es', 'page.writingStylesNew', { size: '3,2 KB', rules: 12 }), '3,2 KB · 12 reglas')
  assert.equal(t('en', 'page.writingStylesNew', { size: '3.2 KB', rules: 12 }), '3.2 KB · 12 rules')
  assert.equal(t('es', 'page.jumped', { file: 'nueva.html' }), 'Claude está escribiendo nueva.html')
  assert.equal(t('en', 'page.jumped', { file: 'nueva.html' }), 'Claude is writing nueva.html')
})

test('the broken-code notice says what it should: the file in the sentence, the message apart', () => {
  const v = { file: 'src/App.jsx:12:3' }
  assert.equal(t('es', 'page.codeError', v), 'Hay un error en src/App.jsx:12:3. Se ve la última versión que funcionó.')
  assert.equal(t('en', 'page.codeError', v), "There's an error in src/App.jsx:12:3. Showing the last version that worked.")
  assert.equal(t('es', 'page.codeErrorBare', v), 'Hay un error en src/App.jsx:12:3.')
  assert.equal(t('en', 'page.codeErrorBare', v), "There's an error in src/App.jsx:12:3.")
  assert.deepEqual([t('es', 'page.showError'), t('en', 'page.showError')], ['Ver el error', 'Show the error'])
})

test('the panel and the band say what they should', () => {
  assert.equal(t('es', 'panel.phase.idle'), 'Esperando a que Claude escriba')
  assert.equal(t('en', 'panel.phase.idle'), 'Waiting for Claude to write')
  assert.equal(t('es', 'panel.phase.discarded', { file: 'a.html' }), 'No se guardó a.html')
  assert.equal(t('en', 'panel.phase.discarded', { file: 'a.html' }), "a.html wasn't saved")
  assert.equal(t('es', 'panel.phase.saved', { file: 'a.html', time: '10:37' }), 'Guardado a.html · 10:37')
  assert.equal(t('en', 'panel.phase.saved', { file: 'a.html', time: '10:37' }), 'Saved a.html · 10:37')
  assert.equal(t('es', 'band.writing', { phase: 'Escribiendo a.html' }), 'Live View Design · Escribiendo a.html')
  assert.equal(t('en', 'band.writing', { phase: 'Writing a.html' }), 'Live View Design · Writing a.html')
})

test('formatClock writes the local time as hours and minutes', () => {
  assert.equal(formatClock(new Date(2026, 11, 14, 9, 5).getTime()), '09:05')
  assert.equal(formatClock(new Date(2026, 11, 14, 22, 37).getTime()), '22:37')
})

test('checkpointTime says the day only when it is not today', () => {
  const at = new Date(2026, 11, 19, 9, 5).getTime()
  assert.equal(checkpointTime('es', at, new Date(2026, 11, 19, 23, 0).getTime()), '09:05')
  assert.equal(checkpointTime('es', at, new Date(2026, 11, 20, 0, 1).getTime()), '19 dic, 09:05')
  assert.equal(checkpointTime('en', at, new Date(2026, 11, 20, 0, 1).getTime()), 'Dec 19, 09:05')
})

test('the copy of the half-written row', () => {
  assert.equal(t('es', 'status.partial'), 'A medias')
  assert.equal(t('en', 'status.partial'), 'Half-written')
  assert.equal(t('es', 'status.partial.item', { path: 'index.html', size: '3,2 KB', time: '10:04' }), 'index.html · 3,2 KB · 10:04')
  assert.equal(t('en', 'status.partial.item', { path: 'index.html', size: '3.2 KB', time: '10:04' }), 'index.html · 3.2 KB · 10:04')
  assert.equal(t('es', 'status.noPartial'), 'Nada')
  assert.equal(t('en', 'status.noPartial'), 'None')
})

test("the copy of the phone's access, in both languages", () => {
  const table = {
    'mobile.open': ['Abrir en el móvil', 'Open on your phone'],
    'mobile.title': ['En el móvil', 'On your phone'],
    'mobile.scan': ['Escanea el código con la cámara del móvil o abre el enlace.', "Scan the code with your phone's camera, or open the link."],
    'mobile.sameWifi': ['El móvil tiene que estar en la misma Wi-Fi que este ordenador.', 'The phone must be on the same Wi-Fi as this computer.'],
    'mobile.trust': ['Quien tenga el enlace puede ver la web y darle órdenes a Claude. Úsalo solo en una Wi-Fi de confianza.', 'Anyone with the link can see the site and give Claude orders. Use it only on a Wi-Fi you trust.'],
    'mobile.expires': ['Se cierra tras 30 minutos sin uso o al terminar la sesión.', 'It closes after 30 minutes unused, or when the session ends.'],
    'mobile.waiting': ['Esperando al móvil', 'Waiting for the phone'],
    'mobile.connected.one': ['Móvil conectado', 'Phone connected'],
    'mobile.connected.many': ['{count} dispositivos conectados', '{count} devices connected'],
    'mobile.close': ['Cerrar acceso', 'Close access'],
    'mobile.closed.idle': ['Acceso del móvil cerrado: 30 minutos sin uso.', 'Phone access closed: 30 minutes unused.'],
    'mobile.closed.network': ['Acceso del móvil cerrado: ha cambiado la red. Ábrelo otra vez para tener un enlace nuevo.', 'Phone access closed: the network changed. Open it again to get a new link.'],
    'mobile.noNetwork': ['No hay red local. Conecta este ordenador a la Wi-Fi y vuelve a intentarlo.', 'There is no local network. Connect this computer to the Wi-Fi and try again.'],
    'mobile.failed': ['No se pudo abrir el acceso del móvil. Vuelve a intentarlo.', 'Phone access could not be opened. Try again.'],
    'mobile.qrAlt': ['Código QR con el enlace para el móvil', 'QR code with the link for the phone'],
    'mobile.said': ['El enlace y el código QR están en el panel.', 'The link and the QR code are in the panel.'],
    'mobile.lost': ['Sin conexión con el ordenador. Si se ha cerrado el acceso, ábrelo otra vez desde el panel.', 'No connection to the computer. If access was closed, open it again from the panel.'],
    'pick.hint.touch': ['Toca un elemento para comentarlo. Arrastra para mover la página.', 'Tap an element to comment on it. Drag to move the page.'],
    'page.codeErrorNoFile': ['Hay un error en el código. Se ve la última versión que funcionó.', "There's an error in the code. Showing the last version that worked."],
  }
  for (const [key, [es, en]] of Object.entries(table)) assert.deepEqual([STRINGS.es[key], STRINGS.en[key]], [es, en], key)
})

test("the copy of Pause, Stop and the comments, in both languages", () => {
  const table = {
    'panel.state.paused': ['En pausa', 'Paused'],
    'panel.state.stopped': ['Parado a las {time}', 'Stopped at {time}'],
    'panel.next': ['Iba a: {action}', 'About to: {action}'],
    'panel.pauseArmed': ['Pausa pedida: Claude se detendrá antes de su siguiente herramienta', 'Pause requested: Claude stops before its next tool'],
    'panel.pause': ['Pausar', 'Pause'],
    'panel.stop': ['Parar', 'Stop'],
    'panel.continue': ['Continuar', 'Continue'],
    'panel.comment': ['Comentario para Claude', 'Comment for Claude'],
    'panel.send': ['Enviar', 'Send'],
    'panel.answerThere': ['Responde en el diálogo de pausa', 'Answer in the pause dialog'],
    'comment.sent': ['Enviado', 'Sent'],
    'comment.inTurn': ['Recibido en el turno', 'Received in this turn'],
    'comment.newTurn': ['Abrió un turno nuevo', 'Started a new turn'],
    'comment.waiting': ['En espera del siguiente turno', 'Waiting for the next turn'],
    'comment.retry': ['No se pudo enviar; se reintenta al acabar el turno', "Couldn't be sent; retrying when the turn ends"],
    'pause.title': ['En pausa', 'Paused'],
    'pause.continue': ['Continuar', 'Continue'],
    'pause.stop': ['Parar aquí', 'Stop here'],
    'pause.comment': ['Comentario al continuar (opcional)', 'Comment when continuing (optional)'],
    'pause.chatHint': ['Lo que escribas en el chat entrará cuando continúes', 'What you type in the chat goes in when you continue'],
    'action.tool': ['{tool} · {target}', '{tool} · {target}'],
    'band.paused': ['Live View Design · En pausa · {action}', 'Live View Design · Paused · {action}'],
    'msg.comment': ['[Live View Design] Comentario: «{text}»', '[Live View Design] Comment: "{text}"'],
    'msg.continue': ['[Live View Design] Continúa donde lo dejaste.', '[Live View Design] Continue where you left off.'],
    'msg.continueComment': ['[Live View Design] Comentario: «{text}». Después, continúa donde lo dejaste.', '[Live View Design] Comment: "{text}". Then continue where you left off.'],
    'msg.pausedComment': ['[Live View Design] La persona te pausó antes de esta herramienta y comenta: «{text}». No se ejecutó: tenlo en cuenta y sigue.', '[Live View Design] The person paused you before this tool and says: "{text}". It did not run: take it into account and go on.'],
    'msg.stoppedHere': ['[Live View Design] La persona paró aquí.', '[Live View Design] The person stopped here.'],
    'toast.notWorking': ['Claude no está trabajando ahora.', "Claude isn't working right now."],
    'status.claude': ['Claude', 'Claude'],
    'status.claude.working': ['Trabajando', 'Working'],
    'status.claude.idle': ['Parado', 'Idle'],
    'status.claude.paused': ['En pausa · {action}', 'Paused · {action}'],
    'status.claude.none': ['Sin sesión conectada', 'No session connected'],
    'status.comments': ['Comentarios', 'Comments'],
    'console.notConnected': ['Claude Code no está conectado. Tu comentario sigue aquí.', "Claude Code isn't connected. Your comment is still here."],
    'console.answerThere': ['Responde en Claude Code: el diálogo de pausa está allí.', 'Answer in Claude Code: the pause dialog is there.'],
    'console.noKey': ['Abre la consola con el enlace de /live para poder actuar.', 'Open the console from the link in /live to act.'],
  }
  for (const [key, [es, en]] of Object.entries(table)) {
    assert.equal(STRINGS.es[key], es, key)
    assert.equal(STRINGS.en[key], en, key)
  }
  assert.equal(t('es', 'msg.comment', { text: 'más aire arriba' }), '[Live View Design] Comentario: «más aire arriba»')
})

test('the section tells Claude that a tool denied with the prefix is the person', () => {
  assert.match(STRINGS.es['section.text'], /Si una herramienta se deniega con ese prefijo, es la persona: léelo y sigue\./)
  assert.match(STRINGS.en['section.text'], /If a tool is denied with that prefix, it's the person: read it and go on\./)
  for (const lang of ['es', 'en']) assert.ok(STRINGS[lang]['section.text'].length < 800)
})
