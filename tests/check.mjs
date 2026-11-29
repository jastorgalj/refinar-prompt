/**
 * Regresión del plugin refinar-prompt: caminos (stateless vs con contexto), rondas y panel.
 *
 * Cómo correr:   node ~/.hermes/desktop-plugins/refinar-prompt/tests/check.mjs
 *
 * Carga el plugin.js REAL (le quita los imports del SDK, que no resuelven fuera del app, y los
 * reemplaza por stubs) y ejerce la lógica sin abrir la app. Cubre, entre otros:
 *   - el default es STATELESS (`llm.oneshot`): la conversación no viaja, solo el borrador
 *   - `prompt.btw` (con contexto) solo cuando se pide o cuando no hay borrador
 *   - que una idea nueva NO se mezcle con el refinado anterior
 *   - que la ronda se cierre sola cuando el refinador no preguntó nada
 *   - que "vaciar contexto" limpie rondas y última respuesta
 * Sale con código 1 si algún check falla.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const PLUGIN_PATH = path.join(import.meta.dirname, '..', 'plugin.js')

const src = fs
  .readFileSync(PLUGIN_PATH, 'utf8')
  .replace(/import \{[\s\S]*?\} from '@hermes\/plugin-sdk'/m, '')
  .replace(/import \{ jsx, jsxs \} from 'react\/jsx-runtime'/m, '')
  .replace('export default {', 'const PLUGIN = {')

// Los class strings del plugin, ya extraídos: el check de "sin utilidades arbitrarias de geometría"
// corre DENTRO del script generado, que no ve esta variable.
const pluginClassValues = [...src.matchAll(/(?:className|class)\s*:\s*(?:cn\(\s*)?'([^']*)'/g)].map(m => m[1])

const stubs = `
const mem = new Map()
const PLUGIN_CLASS_VALUES = ${JSON.stringify(pluginClassValues)}
const listeners = {}
const notifications = []
const calls = []
const draftWrites = []
let draft = ''
let nextAnswer = ''
let seq = 0
const registered = []
let focusedId = 'sess-1'

const atom = init => { let v = init; return { get: () => v, set: n => { v = n } } }
const useValue = a => (a && typeof a.get === 'function' ? a.get() : a)
const jsx = (type, props) => ({ type, props })
const jsxs = (type, props) => ({ type, props })
const Button = () => null
const CopyButton = () => null
const Codicon = () => null
const Popover = () => null
const PopoverContent = () => null
const PopoverTrigger = () => null
const Textarea = () => null
const cn = (...a) => a.filter(Boolean).join(' ')
const haptic = () => {}
const KEYBINDS_AREA = 'keybinds'
const PALETTE_AREA = 'palette'
const COMPOSER_AREAS = { underside: 'composer.underside' }

const host = {
  state: { focusedSessionId: { get: () => focusedId }, activeSessionId: { get: () => focusedId } },
  composer: {
    getDraft: async () => draft,
    setDraft: async (sessionId, text) => { draftWrites.push({ sessionId, text }); return true }
  },
  request: async (method, params) => {
    calls.push({ method, params })
    return method === 'llm.oneshot' ? { text: nextAnswer } : { task_id: 't' + (++seq) }
  },
  notify: n => notifications.push(n.message)
}
const ctx = {
  storage: { get: (k, f) => (mem.has(k) ? JSON.parse(mem.get(k)) : f), set: (k, v) => mem.set(k, JSON.stringify(v)) },
  onEvent: (type, fn) => { listeners[type] = fn; return () => {} },
  register: c => { registered.push(c); return () => {} },
  registerMany: cs => { registered.push(...cs); return () => {} }
}
`

const tests = `
PLUGIN.register(ctx)

const checks = []
const assert = (label, cond) => checks.push([label, Boolean(cond)])
const lastCall = () => calls[calls.length - 1]
const complete = (taskId, text) => listeners['btw.complete']({ payload: { task_id: taskId, text }, session_id: 'sess-1' })
const round = () => readRounds()['sess-1']
const ANSWER = 'PROMPT REFINADO (copiar el bloque de abajo)\\n\\n\`\`\`text\\nQuiero que arregles el formateo del monto en clientes.\\n\`\`\`\\n\\nSUPUESTOS: nada, es simple.'
const ANSWER_Q = ANSWER + '\\n\\nME FALTAN DATOS:\\n1) en clientes o en packs?\\n2) solo Chile?'

// 1) default con borrador = STATELESS: nada de la conversación viaja
draft = 'arreglame el formato del monto, esta raro'
nextAnswer = ANSWER
await refine()
assert('default con borrador usa llm.oneshot (stateless)', lastCall().method === 'llm.oneshot')
assert('stateless manda el borrador como input', lastCall().params.input.includes('arreglame el formato del monto'))
assert('stateless NO tiene la conversación en el contexto', /NO tenés la conversación/.test(lastCall().params.instructions))

// 2) la respuesta se guarda, se abre el panel y el bloque se separa del resto
const lastOf = id => $lasts.get()[id] || null
assert('guarda el prompt sin las vallas del bloque', (lastOf('sess-1')?.prompt || '').startsWith('Quiero que arregles el formateo'))
assert('guarda SUPUESTOS aparte, fuera del prompt', /SUPUESTOS/.test(lastOf('sess-1')?.rest || '') && !/SUPUESTOS/.test(lastOf('sess-1')?.prompt || ''))
assert('abre el panel con la respuesta', $panel.get() === true)
assert('sin ME FALTAN DATOS la ronda no queda abierta', round() === undefined)

// 3) idea nueva: no arrastra la anterior
draft = 'el telefono del cliente acepta el prefijo +'
nextAnswer = ANSWER
await refine()
assert('idea nueva no arrastra el refinado anterior', !lastCall().params.input.includes('formateo') && !lastCall().params.input.includes('Borrador original'))

// 4) ronda en el camino stateless: pregunta -> respuestas -> cierra
nextAnswer = ANSWER_Q
await refine()
assert('con ME FALTAN DATOS la ronda espera respuestas', Boolean(round()?.questions))
draft = '1) en clientes  2) solo Chile'
nextAnswer = ANSWER
await refine()
assert('ronda 2 sigue siendo stateless y manda borrador + preguntas + respuestas',
  lastCall().method === 'llm.oneshot' && lastCall().params.input.includes('Borrador original') && lastCall().params.input.includes('solo Chile'))
assert('despues de la ronda 2 el estado queda limpio', round() === undefined)

// 5) sin borrador (ni en el composer ni en el panel) -> con contexto (prompt.btw):
//    es el único modo de ver el último mensaje del chat
forgetRounds()
draft = ''
$draft.set('')
await refine()
assert('sin borrador usa prompt.btw (con contexto)', lastCall().method === 'prompt.btw')
const btwTask = round()?.taskId
assert('el camino con contexto guarda el task_id de la ronda', Boolean(btwTask))
complete(btwTask, ANSWER_Q)
assert('con contexto, ME FALTAN DATOS deja la ronda abierta', Boolean(round()?.questions))

// 6) pedido explícito de contexto -> prompt.btw aunque haya borrador
forgetRounds()
draft = 'otra idea cualquiera'
await refine({ useContext: true })
assert('useContext fuerza prompt.btw', lastCall().method === 'prompt.btw')
assert('el brief con contexto limita el uso de la conversación', /SOLO referencia/.test(lastCall().params.text))

// 7) panel, cambio de conversación y vaciado (todo POR CONVERSACIÓN)
assert('el chip quedó registrado en la statusbar', registered.some(c => c.area === 'statusBar.right'))
draft = 'idea para el panel'
nextAnswer = ANSWER
await refine()
assert('hay última respuesta guardada para copiar', Boolean(lastOf('sess-1')?.text))

draft = 'idea de la conversacion 2'
nextAnswer = ANSWER
focusedId = 'sess-2'
await refine()
assert('el refinado en otra conversación se guarda aparte', Boolean(lastOf('sess-2')?.text) && focusedId === 'sess-2')
focusedId = 'sess-1'
assert('al volver, la conversación 1 conserva su respuesta', Boolean(lastOf('sess-1')?.text))

// vaciar en la conversación 1 no toca la 2
forgetRounds()
assert('vaciar limpia solo la conversación enfocada', lastOf('sess-1') === null && !readRounds()['sess-1'])
assert('la otra conversación conserva su estado', Boolean(lastOf('sess-2')?.text))
assert('vaciar contexto borra rondas y última respuesta de esta conversación', Object.keys(readRounds()).length === 0 && lastOf('sess-1') === null)

// 8) Etapa 1: original guardado, composer limpio, Devolver, Usar en el chat, Responder en el panel
forgetRounds()
draftWrites.length = 0
draft = 'idea original para el panel'
nextAnswer = ANSWER
await refine()
assert('al refinar, el composer queda limpio', draftWrites.some(w => w.sessionId === 'sess-1' && w.text === ''))
assert('el original queda guardado para la sección "Tu idea"', lastOf('sess-1')?.draft === 'idea original para el panel')

draftWrites.length = 0
await toComposer('sess-1', lastOf('sess-1').draft, 'Tu texto original')
assert('"Devolver al composer" escribe el original', draftWrites.some(w => w.text === 'idea original para el panel'))

draftWrites.length = 0
await toComposer('sess-1', lastOf('sess-1').prompt, 'El prompt refinado')
assert('"Usar en el chat" escribe el prompt refinado', draftWrites.some(w => w.text.startsWith('Quiero que arregles el formateo')))

// responder las preguntas DESDE el panel, sin tocar el composer
forgetRounds()
draft = 'idea con preguntas'
nextAnswer = ANSWER_Q
await refine()
assert('queda esperando respuestas', Boolean(round()?.questions))
assert('el original guardado es la idea del usuario', lastOf('sess-1')?.draft === 'idea con preguntas')

draft = 'texto que nadie debe tocar en el composer'
draftWrites.length = 0
nextAnswer = ANSWER
await refine({ answers: '1) en clientes  2) solo Chile' })
assert('responder desde el panel manda las respuestas a la ronda', lastCall().params.input.includes('solo Chile') && lastCall().params.input.includes('Borrador original'))
assert('responder desde el panel NO limpia el composer', draftWrites.length === 0)
assert('el "original" del panel sigue siendo tu idea, no las respuestas', lastOf('sess-1')?.draft === 'idea con preguntas')

// re-refinar el original del panel (el composer quedó limpio al refinar)
draftWrites.length = 0
nextAnswer = ANSWER
await refine({ again: lastOf('sess-1').draft })
assert('"Refinar de nuevo" usa el original del panel, no el composer',
  lastCall().params.input.includes('idea con preguntas') && !lastCall().params.input.includes('texto que nadie debe tocar'))
assert('re-refinar tampoco toca el composer', draftWrites.length === 0)

// 9) icono del chip según estado (sparkle → question → loading → sparkle-filled)
const iconsIn = node => {
  const out = []
  const walk = n => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) { n.forEach(walk); return }
    if (n.type === Codicon) out.push(n.props?.name)
    walk(n.props?.children)
  }
  walk(node)
  return out
}
const renderChip = registered.find(c => c.area === 'statusBar.right').render
// render() devuelve el elemento del componente; aca lo invocamos nosotros (no hay React).
const chipTree = () => {
  const element = renderChip()
  return element?.type ? element.type(element.props || {}) : element
}

forgetRounds()
assert('chip sin estado usa sparkle', iconsIn(chipTree()).includes('sparkle'))

draft = 'idea que genera preguntas'
nextAnswer = ANSWER_Q
await refine()
assert('chip esperando respuestas usa question', iconsIn(chipTree()).includes('question'))

draftWrites.length = 0
nextAnswer = ANSWER
await refine({ answers: 'es en clientes' })
assert('chip con resultado usa sparkle-filled', iconsIn(chipTree()).includes('sparkle-filled'))

$busy.set(true)
assert('chip refinando usa loading (girando)', iconsIn(chipTree()).includes('loading'))
$busy.set(false)
assert('al terminar vuelve a sparkle-filled', iconsIn(chipTree()).includes('sparkle-filled'))

// 10) instrucciones editables (dos campos: sin contexto y con contexto)
forgetRounds()
setRules({ open: 'REGLA CUSTOM DEL USUARIO', context: 'REGLA CUSTOM CON CONTEXTO' })
draft = 'idea con reglas custom'
nextAnswer = ANSWER
await refine()
assert('el refinado usa las instrucciones editadas', lastCall().params.instructions === 'REGLA CUSTOM DEL USUARIO')
assert('las instrucciones se persisten', JSON.parse(mem.get('rules')).open === 'REGLA CUSTOM DEL USUARIO')
assert('el detalle de ⌘K avisa que hay instrucciones editadas', rulesEdited() === true)

await refine({ useContext: true })
assert('el camino con contexto usa su propia instrucción', lastCall().params.text.startsWith('REGLA CUSTOM CON CONTEXTO'))

resetRules()
nextAnswer = ANSWER
draft = 'otra idea'
await refine()
assert('restaurar vuelve a las instrucciones de fábrica', lastCall().params.instructions.includes('El ÚNICO material es el borrador'))
assert('restaurar limpia el aviso de "editadas"', rulesEdited() === false)

// en la ronda 2 se agrega sola la nota de cierre, sin tocar la instrucción editada
setRules({ open: 'REGLA CUSTOM DEL USUARIO' })
nextAnswer = ANSWER_Q
draft = 'idea que pregunta'
await refine()
nextAnswer = ANSWER
await refine({ answers: 'respuesta' })
assert('la instrucción editada se mantiene en la ronda 2', lastCall().params.instructions.startsWith('REGLA CUSTOM DEL USUARIO'))
assert('la ronda 2 agrega la nota de cierre', lastCall().params.instructions.includes('devolvé el prompt FINAL'))
resetRules()

// 11) el campo del panel: al abrir trae el composer, se puede editar y manda
forgetRounds()
draft = 'texto que está en el composer'
$draft.set('')
await syncDraftFromComposer()
assert('al abrir el panel, el texto del composer aparece en el campo editable', $draft.get() === 'texto que está en el composer')

$draft.set('texto editado en el panel')
draft = ''
nextAnswer = ANSWER
await refine()
assert('si el composer está vacío se refina lo editado en el panel', lastCall().params.input.includes('texto editado en el panel'))

draft = 'idea nueva escrita en el composer'
nextAnswer = ANSWER
await refine()
assert('si el composer tiene texto nuevo, gana el composer', lastCall().params.input.includes('idea nueva escrita en el composer'))
assert('y ese texto pasa a ser el del panel', $draft.get() === 'idea nueva escrita en el composer')

// la geometría del frame va por STYLE inline: las utilidades arbitrarias de Tailwind (corchetes) NO
// se generan para el plugin (vive fuera del árbol que escanea la app), así que una clase de alto no
// aplicaba y el popover crecía con el contenido hasta salirse de la pantalla.
const popoverContent = (() => {
  let found = null
  const walk = node => {
    if (!node || typeof node !== 'object' || found) return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.type === PopoverContent) { found = node; return }
    walk(node.props?.children)
  }
  walk(chipTree())
  return found
})()
const frameStyle = popoverContent?.props?.style || {}
assert('el panel acota el alto a 25% de la ventana (style inline)', frameStyle.height === 'clamp(220px, 25vh, 416px)')
assert('el panel acota el ancho por style inline', frameStyle.width === 'min(38rem, 50vw)' && frameStyle.maxWidth === 'calc(100vw - 1.5rem)')
assert('el frame recorta lo que sobra (overflow hidden)', frameStyle.overflow === 'hidden')
assert('el panel monta la vista del refinador', typeof popoverContent?.props?.children?.type === 'function')


// 12) historial corto + pill de estado
forgetRounds()
const hist = () => readHistory('sess-1')

// un refinado cerrado entra al historial
draft = 'primera idea'
$draft.set('primera idea')
nextAnswer = ANSWER
await refine()
assert('un refinado cerrado va al historial', hist().length === 1 && hist()[0].draft === 'primera idea')
assert('el item del historial guarda el prompt sin las vallas', hist()[0].prompt.startsWith('Quiero que arregles'))

// el intermedio de una ronda NO entra (solo el cerrado)
forgetRounds()
nextAnswer = ANSWER_Q
await refine()
assert('el intermedio con ME FALTAN DATOS no ensucia el historial', hist().length === 0)
nextAnswer = ANSWER
await refine({ answers: 'respuesta' })
assert('el cierre de la ronda SÍ entra al historial', hist().length === 1)

// tope de 5, más nuevo primero
forgetRounds()
for (let i = 1; i <= 6; i++) {
  $draft.set('idea ' + i)
  nextAnswer = ANSWER
  await refine({ again: 'idea ' + i })
}
assert('el historial se corta en 5', hist().length === 5)
assert('el historial queda con el más nuevo primero', hist()[0].draft === 'idea 6' && hist()[4].draft === 'idea 2')

// elegir uno viejo del historial y volver al último
const older = hist()[3]
$shownId.set(older.id)
assert('se puede mirar un refinado viejo del historial', shownItem('sess-1', $shownId.get())?.draft === older.draft)
assert('cada refinado del historial tiene id propio', new Set(hist().map(i => i.id)).size === hist().length)
$shownId.set(null)
assert('sin selección se muestra el último', shownItem('sess-1', null)?.draft === 'idea 6')

// vaciar contexto también vacía el historial de esa conversación
forgetRounds()
assert('vaciar contexto limpia el historial', hist().length === 0)

// pill: registrado en el composer y visible solo con algo pendiente
assert('el pill quedó registrado bajo el composer', registered.some(c => c.area === COMPOSER_AREAS.underside))
assert('sin nada pendiente el pill no se muestra', RefinarPill() === null)
nextAnswer = ANSWER_Q
$draft.set('idea que pregunta')
await refine()
assert('esperando respuestas el pill se muestra', RefinarPill()?.props?.['data-hermes-refinar-pill'] === '1')
assert('el pill dice que espera tu respuesta', /espera tu respuesta/.test(String(RefinarPill()?.props?.children)))
forgetRounds()
assert('al vaciar, el pill vuelve a esconderse', RefinarPill() === null)

// 13) las preguntas: en SU sección, UNA sola vez y sin el encabezado del prompt refinado
assert('questionsOnly saca el encabezado "PROMPT REFINADO (…)"',
  !/PROMPT REFINADO/.test(questionsOnly(ANSWER_Q)) && /ME FALTAN DATOS/.test(questionsOnly(ANSWER_Q)))

forgetRounds()
$draft.set('idea que pregunta')
nextAnswer = ANSWER_Q
await refine()
const stringsIn = node => {
  const out = []
  const walk = n => {
    if (typeof n === 'string') { out.push(n); return }
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) { n.forEach(walk); return }
    walk(n.props?.children)
  }
  walk(node)
  return out
}
const labels = stringsIn(RefinarPanel())
assert('las preguntas tienen su propia sección', labels.includes('Preguntas del refinador'))
assert('el encabezado "PROMPT REFINADO (…)" no se le muestra al usuario', !labels.some(s => /PROMPT REFINADO/.test(s)))
assert('las preguntas se muestran UNA sola vez (sin la caja duplicada)', labels.filter(s => /ME FALTAN DATOS/.test(s)).length === 1)
forgetRounds()

// 14) D1/D2/D3: cajas por style, stepper de pasos y etiqueta del botón
const nodesOf = node => {
  const out = []
  const walk = n => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) { n.forEach(walk); return }
    out.push(n)
    walk(n.props?.children)
  }
  walk(node)
  return out
}
const panelTree = () => RefinarPanel()
const panelLabels = () => stringsIn(panelTree())
const stepNow = () => {
  const found = nodesOf(panelTree()).find(n => n.props?.['data-hermes-refinar-step'] !== undefined)
  return found ? Number(found.props['data-hermes-refinar-step']) : null
}

// (a) PRIMERA vez con el campo lleno (lo llenó el composer): "Refinar ahora", no "de nuevo"
forgetRounds()
draft = ''
$draft.set('una idea que todavía no se refinó')
$busy.set(false)
assert('el encabezado ya no dice "sin contexto en esta conversación"',
  panelLabels().includes('nunca se refinó en esta conversación') && !panelLabels().some(s => /sin contexto en esta conversación/.test(s)))
assert('primer refinado con texto en el campo dice "Refinar ahora"',
  panelLabels().includes('Refinar ahora') && !panelLabels().includes('↻ Refinar de nuevo'))

// (b) el mismo texto ya refinado ⇒ "Refinar de nuevo"
draft = 'una idea que todavía no se refinó'
nextAnswer = ANSWER
await refine()
assert('el texto que ya se refinó dice "Refinar de nuevo"',
  panelLabels().includes('↻ Refinar de nuevo') && !panelLabels().includes('Refinar ahora'))

// (c) el stepper marca el paso: 1 sin refinar, 2 esperando respuestas, 3 con resultado
forgetRounds()
$draft.set('idea sin refinar para el stepper')
assert('sin refinar el stepper está en el paso 1', stepNow() === 1)
assert('el paso 1 dice qué hacer ahora', panelLabels().includes('escribí o pegá tu idea y refiná'))
assert('el stepper muestra los tres pasos',
  panelLabels().includes('1 Tu idea') && panelLabels().includes('2 Respuestas') && panelLabels().includes('3 Prompt'))

nextAnswer = ANSWER_Q
$draft.set('idea que pregunta para el stepper')
await refine()
assert('con ronda abierta el stepper está en el paso 2', stepNow() === 2)
assert('el paso 2 dice qué hacer ahora', panelLabels().includes('respondé las preguntas y apretá Responder'))
assert('en el paso 2 el primario es Responder y NO refinar de nuevo',
  panelLabels().includes('Responder') && !panelLabels().includes('↻ Refinar de nuevo') && !panelLabels().includes('Refinar ahora'))

nextAnswer = ANSWER
$draft.set('respondo las preguntas para el stepper')
await refine({ answers: 'es en clientes' })
assert('con resultado el stepper está en el paso 3', stepNow() === 3)
assert('el paso 3 dice qué hacer ahora', panelLabels().includes('copiá el prompt o usalo en el chat'))
assert('con ronda respondida el paso 2 NO se marca "no hizo falta"',
  !panelLabels().some(s => /no hizo falta/.test(s)))
assert('con ronda respondida el item queda marcado como respondido (answered)',
  shownItem('sess-1', null)?.answered === true)

// el mismo paso 3 pero SIN ronda de por medio: ahí sí consta que el refinador no preguntó
forgetRounds()
nextAnswer = ANSWER
$draft.set('idea que se refina directo, sin preguntas')
await refine()
assert('refinado directo (sin ronda) llega al paso 3', stepNow() === 3)
assert('sin preguntas de por medio el paso 2 queda como "no hizo falta"',
  panelLabels().includes('2 Respuestas · no hizo falta'))
assert('sin ronda el item queda answered=false', shownItem('sess-1', null)?.answered === false)

// un item viejo (guardado antes de este cambio, sin el campo) no afirma nada sobre el paso 2
writeLast('sess-1', { ...readLast('sess-1'), answered: undefined })
assert('si el dato no se conoce el paso 2 no se marca',
  stepNow() === 3 && !panelLabels().some(s => /no hizo falta/.test(s)))

// refinando: el panel lo avisa en el header (antes no daba ninguna señal)
$busy.set(true)
assert('mientras refina el panel lo dice en el header', panelLabels().includes('Refinando…'))
$busy.set(false)
assert('sin refinado en vuelo el header vuelve a "Refinador"', panelLabels().includes('Refinador'))

// las cajas: alto por style, nunca por una clase arbitraria
forgetRounds()
$draft.set('idea sin refinar para las cajas')
const panelNodes = nodesOf(panelTree())
const textareas = panelNodes.filter(n => n.type === Textarea)
const textBoxes = panelNodes.filter(n => /whitespace-pre-wrap/.test(String(n.props?.className)))
assert('la caja editable fija su alto por style', textareas.length === 1 && textareas[0].props.style?.height === '4.5rem')
assert('la caja del prompt fija su alto por style', textBoxes.length === 1 && textBoxes[0].props.style?.height === '4.5rem')
assert('ninguna caja usa una clase de alto con corchetes',
  ![...textareas, ...textBoxes].some(n => /(?:h|max-h|w)-\\[/.test(String(n.props?.className))))
const bodyNode = panelNodes.find(n => n.props?.['data-hermes-refinar-body'])
assert('el bloque del medio es el que scrollea (el frame no cambia)',
  /overflow-auto/.test(String(bodyNode?.props?.className)) && /min-h-0/.test(String(bodyNode?.props?.className)) && /flex-1/.test(String(bodyNode?.props?.className)))

// (d) red de seguridad: ninguna utilidad arbitraria de GEOMETRÍA en los class strings del plugin
const GEO_ARBITRARY = /(?:^|[\\s"])(?:h|w|max-h|max-w|min-h|min-w|size|basis)-\\[/
assert('el plugin tiene class strings que revisar', PLUGIN_CLASS_VALUES.length > 10)
assert('no quedan utilidades arbitrarias de geometría en los class strings',
  !PLUGIN_CLASS_VALUES.some(value => GEO_ARBITRARY.test(value)))
forgetRounds()

// 15) superficie: con una ronda abierta el único que inicia trabajo es Responder; con un refinado en
// vuelo, ninguno. Antes, "Con contexto del chat" (visible en el paso 2) sobrescribía la entrada de la
// ronda, "Vaciar contexto" la borraba, Responder vacío caía al borrador y la borraba, y con $busy en
// true todo seguía clickeable (dos requests que se pisan).
const buttonNodes = () => nodesOf(panelTree()).filter(n => n.type === Button)
const buttonNode = label => buttonNodes().find(n => n.props?.children === label)
const buttonLabelsNow = () => buttonNodes().map(n => String(n.props?.children))
const tick = () => new Promise(resolve => setTimeout(resolve, 10))

forgetRounds()
$busy.set(false)
$draft.set('idea con ronda para la superficie')
nextAnswer = ANSWER_Q
await refine()
const questionsBefore = round()?.questions
assert('con ronda abierta NO se ofrece "Con contexto del chat"', !buttonLabelsNow().includes('Con contexto del chat'))
assert('con ronda abierta NO se ofrece "Vaciar contexto"', !buttonLabelsNow().includes('Vaciar contexto'))

// (b) Responder vacío: no manda nada y no borra la ronda
$answers.set('')
const emptyResponder = buttonNode('Responder')
assert('(b) con el campo de respuestas vacío, Responder está deshabilitado',
  Boolean(emptyResponder) && emptyResponder.props.disabled === true)
calls.length = 0
if (emptyResponder) emptyResponder.props.onClick()
assert('(b) Responder vacío no manda ningún request', calls.length === 0)
assert('(b) Responder vacío no borra la ronda abierta', round()?.questions === questionsBefore)

// y con texto sí cierra la ronda (el camino bueno sigue vivo)
$answers.set('1) en clientes  2) solo Chile')
nextAnswer = ANSWER
const filledResponder = buttonNode('Responder')
assert('(b) con respuestas escritas Responder se habilita',
  Boolean(filledResponder) && filledResponder.props.disabled === false)
calls.length = 0
if (filledResponder) filledResponder.props.onClick()
await tick()
assert('(b) Responder con texto manda las respuestas y cierra la ronda',
  lastCall()?.method === 'llm.oneshot' && /solo Chile/.test(lastCall().params.input) && round() === undefined)

// sin ronda, los dos controles vuelven
forgetRounds()
$draft.set('idea sin ronda')
assert('sin ronda vuelven "Con contexto del chat" y "Vaciar contexto"',
  buttonLabelsNow().includes('Con contexto del chat') && buttonLabelsNow().includes('Vaciar contexto'))

// (e) ⌘K y el atajo llaman refine() directo (sin pasar por el panel): tampoco sobrescriben la ronda
forgetRounds()
$draft.set('idea con ronda desde la paleta')
nextAnswer = ANSWER_Q
await refine()
const questionsFromPalette = round()?.questions
calls.length = 0
await refine({ useContext: true })
await refine()
await refine({ again: 'idea con ronda desde la paleta' })
assert('(e) con ronda abierta la paleta/el atajo no inician otro refinado', calls.length === 0)
assert('(e) y la ronda sigue abierta con sus preguntas', round()?.questions === questionsFromPalette)

// (d) refinado en vuelo: nada inicia trabajo
forgetRounds()
$busy.set(true)
const busyPrimary = buttonNode('Refinar ahora') || buttonNode('↻ Refinar de nuevo')
assert('(d) mientras refina el primario está deshabilitado', Boolean(busyPrimary) && busyPrimary.props.disabled === true)
assert('(d) mientras refina no se ofrece "Con contexto del chat"', !buttonLabelsNow().includes('Con contexto del chat'))
calls.length = 0
await refine()
if (busyPrimary) busyPrimary.props.onClick()
await tick()
assert('(d) mientras refina nada inicia otro trabajo', calls.length === 0)
$busy.set(false)
forgetRounds()

// (f) el cierre de una entrada que venía de una ronda (camino prompt.btw) no afirma nada del paso 2
//     — el dato viaja por hadRound, separado de answering (que borraría la ronda)
forgetRounds()
writeRounds({ 'sess-1': { draft: 'idea con ronda sin responder', at: Date.now(), taskId: 'ronda-x', hadQuestions: true } })
complete('ronda-x', ANSWER)
assert('(f) un cierre con ronda de por medio NO queda como answered=false', readLast('sess-1')?.answered === undefined)
assert('(f) el paso 2 no dice "no hizo falta" en ese caso',
  stepNow() === 3 && !panelLabels().some(s => /no hizo falta/.test(s)))

// y el mismo camino cuando consta que NO hubo ronda: ahí sí se marca
forgetRounds()
$draft.set('idea con contexto sin ronda')
draft = ''
nextAnswer = ANSWER
await refine({ useContext: true })
assert('el camino con contexto sin ronda registra que no hubo ronda', round()?.hadQuestions === false)
const ctxTask = round()?.taskId
complete(ctxTask, ANSWER)
assert('ese cierre sí consta como "no hizo falta"',
  readLast('sess-1')?.answered === false && panelLabels().includes('2 Respuestas · no hizo falta'))
forgetRounds()

console.log(checks.map(([l, ok]) => (ok ? 'PASS  ' : 'FAIL  ') + l).join('\\n'))
const failed = checks.filter(([, ok]) => !ok).length
console.log('\\n' + failed + ' fallos de ' + checks.length + ' checks')
process.exit(failed ? 1 : 0)
`

const out = path.join(os.tmpdir(), 'refinar-prompt-check.mjs')
fs.writeFileSync(out, stubs + '\n' + src + '\n' + tests)
await import(pathToFileURL(out).href)
