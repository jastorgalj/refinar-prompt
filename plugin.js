/**
 * refinar-prompt — panel + atajo para ordenar la idea ANTES de mandarla.
 *
 * Flujo (Etapa 1):
 *   1. Escribís tu idea enredada en el composer (SIN enviarla) → Windows/Ctrl+Alt+Q
 *      (o ⌘K → "Refinar prompt").
 *   2. **Default sin contexto**: la llamada es `llm.oneshot` (stateless) — el ÚNICO material es
 *      tu borrador. La conversación NO viaja, así que es imposible que arrastre temas viejos.
 *      Al abrir el panel se trae lo que hay en el composer a un CAMPO EDITABLE, y al refinar el
 *      original sale del composer (no queda colgado en el input del chat):
 *        · "Tu idea (editable)"  → [Copiar] [↩ Devolver al composer]
 *        · "Prompt refinado"     → [Copiar] [➜ Usar en el chat]   (lo pone en el input, lo mandás vos)
 *      Quién manda al refinar: si el composer tiene texto NUEVO gana el composer; si está vacío,
 *      se refina lo que quedó escrito en el campo del panel. El panel mide SIEMPRE lo mismo
 *      (altura fija, lo que crece scrollea adentro); nada de esto entra al historial del modelo.
 *   3. Si el refinador devuelve "ME FALTAN DATOS", se responden EN EL PANEL (campo + Responder):
 *      no hay que ir al composer. Máximo 2 rondas. Las preguntas viven en SU PROPIA sección con
 *      el campo de respuesta al lado (antes se veían DOS veces: la caja "Prompt refinado" caía al
 *      texto crudo cuando no había bloque de código, y la otra era una caja sin título).
 *   3b. Cada refinado CERRADO queda en el **historial corto** de esa conversación (5 por chat):
 *      desde el panel podés volver a ver/copiar uno anterior y "volver al último".
 *   3c. El **pill bajo el composer** (`composer.underside`) muestra el estado sin abrir el panel:
 *      aparece solo mientras refina o mientras espera tu respuesta, y abre el panel al clickear.
 *   4. ⌘K → "Refinar prompt: con el contexto del chat" es el camino con `prompt.btw`: la
 *      conversación viaja, pero limitada a resolver nombres/paths que el borrador mencione.
 *      También es el camino automático cuando el composer está vacío (refinar el último mensaje
 *      del chat, que sin contexto no se puede ver).
 *
 * Panel (chip "refinar" en la barra de estado → popover): muestra si hay contexto anterior
 * (borrador guardado + respuesta del refinador), deja copiar la última respuesta y vaciar el
 * contexto. Es la pantallita para no adivinar por qué el próximo refinado salía mezclado.
 *
 * Estado de la máquina de rondas (por sesión, en el storage del plugin):
 *   - Ronda 1: guarda { draft, taskId, at }.
 *   - Al llegar la respuesta, si NO dice "ME FALTAN DATOS" la ronda se CIERRA sola (no hay nada
 *     que responder). Esto era el bug: la ronda quedaba abierta y el texto siguiente se mandaba
 *     como "respuestas", mezclando el refinado anterior con la idea nueva.
 *   - Si dice "ME FALTAN DATOS" queda esperando respuestas; el composer con texto distinto al
 *     borrador guardado = respuestas (ronda 2), y ahí se cierra.
 *   - TTL 30 min y botón/⌘K "olvidar la ronda" por si quedó algo colgado.
 *
 * Nada de esto entra al historial del modelo: cada ronda es un `prompt.btw` (side question)
 * respondido desde un snapshot de la sesión, sin escrituras ni prompt cache roto. El gateway
 * NO guarda las rondas — las guarda el plugin en su propio storage, atadas al id de sesión.
 *
 * PITFALL (verificado en vivo): `host.state.activeSessionId` es el runtime id del pane PRINCIPAL,
 * no el de la conversación que estás mirando. Con otra sesión en el pane principal, el btw se
 * entregaba en ESA conversación (la respuesta aparecía allá y acá nada, solo el toast). Por eso
 * se usa `focusedSessionId` (el tile interactuado, o el primario) — el SDK lo documenta como
 * "prefer this over activeSessionId".
 *
 * Save as ~/.hermes/desktop-plugins/refinar-prompt/plugin.js (folder name == id).
 */

import {
  atom,
  Button,
  cn,
  Codicon,
  COMPOSER_AREAS,
  CopyButton,
  haptic,
  host,
  KEYBINDS_AREA,
  PALETTE_AREA,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Textarea,
  useValue
} from '@hermes/plugin-sdk'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'refinar-prompt'
const ACTION_ID = 'refinar-prompt.run'
const FORGET_ID = 'refinar-prompt.forgetRound'
const PANEL_ID = 'refinar-prompt.openPanel'
const RULES_ID = 'refinar-prompt.editRules'
const CONTEXT_ID = 'refinar-prompt.withContext'
const ROUND_TTL_MS = 30 * 60 * 1000 // una ronda vieja se ignora: no secuestra un refinado nuevo

// Reglas para el fork de la side question: no carga skills ni tiene tools, así que van acá.
// DUPLICADAS en la skill `refinar-prompt` (SKILL.md): si cambia el contrato de salida o el
// alcance, cambiar los dos lados. Corto a propósito — el gateway devuelve este texto como
// `question` y el desktop lo pinta en el encabezado `[btw "..."]` de la respuesta.
const SCOPE_RULES = [
  'Sos un editor de prompts: devolvés el pedido del usuario ENRIQUECIDO y mejor redactado. Enriquecer es el trabajo.',
  'SÍ agregá lo que hace falta para que el pedido se entienda completo y ejecutable: objetivo, sistema/proyecto,',
  'paths y nombres reales, alcance (qué incluye y qué no), restricciones, y cómo se verificará / criterio de aceptación.',
  'NO resuelvas el pedido: no des la solución, el diseño, el fix ni los pasos de implementación; no ejecutes nada',
  '(no toques archivos, no corras comandos, no uses herramientas).',
  'NO cambies el objetivo ni agregues pedidos nuevos que el usuario no pidió.',
  'Preguntá SOLO si no se entiende lo que quiso decir (máx 3, en ME FALTAN DATOS). Si se entiende, no preguntes:',
  'completá lo que falte y declaralo en SUPUESTOS.',
  'Español neutro chileno.'
].join(' ')

const FORMAT_RULES = [
  'Formato EXACTO: una línea "PROMPT REFINADO (copiar el bloque de abajo)", después UN ÚNICO bloque de',
  'código con el prompt (nada más dentro del bloque), y después —solo si hace falta— "SUPUESTOS:" (máx 3',
  'líneas) y/o "ME FALTAN DATOS:" con hasta 3 preguntas numeradas (se responden en el composer; NO van en',
  'el prompt).',
  'PROHIBIDO un segundo bloque de código, una variante, una "opción B" o repetir el prompt: el usuario no',
  'sabe cuál copiar.'
].join(' ')

// ── INSTRUCCIONES (editables desde el panel) ────────────────────────────────────────────
// El camino CON contexto viaja con un snapshot de la conversación: esta regla lo limita a
// resolver nombres/paths que el borrador mencione, en vez de reencuadrar el pedido.
const CONTEXT_RULES =
  'La conversación de arriba es SOLO referencia para resolver nombres, paths o sistemas que el BORRADOR mencione explícitamente: no la resumas, no la cites, no importes acuerdos, decisiones ni temas anteriores, y NO armes un bloque de "contexto ya cerrado" dentro del prompt. El pedido refinado habla SOLO de lo que dice el borrador.'

// Default del camino SIN contexto: `llm.oneshot` stateless, el único material es el borrador.
const DEFAULT_RULES_OPEN = `${SCOPE_RULES} El ÚNICO material es el borrador de abajo: NO tenés la conversación a la vista. No inventes sistemas, repos, paths ni antecedentes que no estén en el borrador. ${FORMAT_RULES}`

// Default del camino CON contexto: `prompt.btw` (snapshot de la conversación).
const DEFAULT_RULES_CONTEXT = `${SCOPE_RULES} ${CONTEXT_RULES} ${FORMAT_RULES}`

// Se agrega en la 2ª ronda (cuando el usuario ya respondió ME FALTAN DATOS).
const CLOSE_NOTE =
  'El usuario ya respondió tus ME FALTAN DATOS: devolvé el prompt FINAL y no vuelvas a preguntar (lo que siga faltando va en SUPUESTOS).'

const DEFAULT_RULES = { open: DEFAULT_RULES_OPEN, context: DEFAULT_RULES_CONTEXT }

// ── estado (espejo reactivo del storage, para que el panel se actualice solo) ───────────
const $rounds = atom({}) // { [sessionId]: { draft, taskId, questions, at } }
const $lasts = atom({}) // { [sessionId]: { text, prompt, rest, draft, at } } — por conversación
const $panel = atom(false) // popover abierto
const $answers = atom('') // respuestas a "ME FALTAN DATOS" escritas DENTRO del panel
const $busy = atom(false) // hay un refinado en vuelo (para el icono girando del chip)
const $rules = atom({ ...DEFAULT_RULES }) // instrucciones editables { open, context }
const $rulesOpen = atom(false) // editor de instrucciones desplegado en el panel
const $draft = atom('') // el texto editable del panel: lo que se refina (sale del composer o se edita acá)
const $history = atom({}) // { [sessionId]: [ {id, draft, prompt, rest, text, at} ] } — refinados CERRADOS, más nuevo primero
const $shownId = atom(null) // `id` del refinado del historial que se está mirando (null = el último)
const $historyOpen = atom(false) // lista de historial desplegada en el panel
const HISTORY_MAX = 5 // refinados guardados por conversación
let store = null // ctx.storage, capturado en register()

/** Instrucciones activas (una vacía cae al default: nunca se manda un brief en blanco). */
const getRules = () => {
  const rules = $rules.get() || {}
  return {
    open: String(rules.open || '').trim() || DEFAULT_RULES_OPEN,
    context: String(rules.context || '').trim() || DEFAULT_RULES_CONTEXT
  }
}

function setRules(patch) {
  const next = { ...getRules(), ...patch }
  $rules.set(next)
  try {
    store?.set('rules', next)
  } catch {
    /* sin storage, las instrucciones duran la sesión */
  }
}

function resetRules() {
  $rules.set({ ...DEFAULT_RULES })
  try {
    store?.set('rules', { ...DEFAULT_RULES })
  } catch {
    /* idem */
  }
}

/** ¿Las instrucciones activas difieren de las de fábrica? */
const rulesEdited = () => {
  const rules = $rules.get() || {}
  return rules.open !== DEFAULT_RULES_OPEN || rules.context !== DEFAULT_RULES_CONTEXT
}

function hydrate() {
  try {
    $rounds.set(store?.get('rounds', {}) || {})
    $lasts.set(store?.get('lasts', {}) || {})
    $history.set(store?.get('history', {}) || {})
    const saved = store?.get('rules', null)
    $rules.set(saved && typeof saved === 'object' ? { ...DEFAULT_RULES, ...saved } : { ...DEFAULT_RULES })
  } catch {
    $rounds.set({})
    $lasts.set({})
    $history.set({})
    $rules.set({ ...DEFAULT_RULES })
  }
}

const readRounds = () => ({ ...$rounds.get() })

function writeRounds(rounds) {
  $rounds.set(rounds)
  try {
    store?.set('rounds', rounds)
  } catch {
    /* sin storage se pierde la ronda, pero el refinado se envía igual */
  }
}

function writeLast(sessionId, last) {
  const lasts = { ...$lasts.get() }
  if (last) lasts[sessionId] = last
  else delete lasts[sessionId]
  $lasts.set(lasts)
  try {
    store?.set('lasts', lasts)
  } catch {
    /* idem */
  }
}

/** Última respuesta de esa conversación (null si nunca se refinó ahí). */
const readLast = sessionId => (sessionId ? $lasts.get()[sessionId] || null : null)

/** Historial de refinados CERRADOS de esa conversación (más nuevo primero). */
const readHistory = sessionId => (sessionId ? $history.get()[sessionId] || [] : [])

// Id propio por refinado: `at` NO alcanza como identidad (dos refinados en el mismo milisegundo
// compartían timestamp y el historial mostraba el equivocado).
let itemSeq = 0
const nextItemId = () => 'r' + Date.now().toString(36) + '-' + ++itemSeq

/**
 * El refinado que hay que mostrar: el elegido en el historial (`shownId`) o el último.
 * Un `shownId` que ya no existe (se vació el historial) cae al último, sin romper nada.
 */
function shownItem(sessionId, shownId) {
  const last = readLast(sessionId)
  if (!shownId) return last
  return readHistory(sessionId).find(item => item.id === shownId) || last
}

function pushHistory(sessionId, item) {
  const all = { ...$history.get() }
  all[sessionId] = [item, ...(all[sessionId] || [])].slice(0, HISTORY_MAX)
  $history.set(all)
  $shownId.set(null) // un refinado nuevo se mira solo (si estabas viendo uno viejo, volvés al último)
  try {
    store?.set('history', all)
  } catch {
    /* sin storage, el historial dura la sesión */
  }
}

function clearHistory(sessionId) {
  const all = { ...$history.get() }
  delete all[sessionId]
  $history.set(all)
  $shownId.set(null)
  try {
    store?.set('history', all)
  } catch {
    /* idem */
  }
}

/** Ronda abierta de esa sesión, o null si no hay / venció. */
function openRound(sessionId) {
  const round = readRounds()[sessionId]
  if (!round || Date.now() - (round.at || 0) > ROUND_TTL_MS) return null
  return round
}

/** Sesiones candidatas en orden: la conversación enfocada primero, el pane principal después. */
function targetSessions() {
  const ids = [host.state.focusedSessionId.get(), host.state.activeSessionId.get()]
  return [...new Set(ids.filter(Boolean))]
}

const short = id => String(id).slice(-6)

async function composerDraft(ids) {
  // `null` = el composer que el usuario está usando; el id de sesión es el respaldo.
  try {
    return String((await host.composer.getDraft(null)) || (await host.composer.getDraft(ids[0])) || '').trim()
  } catch {
    return ''
  }
}

/** Trae al panel el texto que hay AHORA en el composer (se llama al abrir el panel). */
async function syncDraftFromComposer() {
  const ids = targetSessions()
  if (!ids.length) return
  const text = await composerDraft(ids)
  if (text) $draft.set(text)
}

function roundText(round, answers) {
  const parts = []
  if (round.draft) parts.push(`Borrador original (lo que quiero decir):\n-----\n${round.draft}\n-----`)
  parts.push(
    round.questions
      ? `Preguntas que me hiciste:\n${round.questions}`
      : 'No tengo el texto de tus preguntas: inferí los datos que faltan desde mis respuestas.'
  )
  parts.push(`Mis respuestas:\n-----\n${answers}\n-----`)
  return parts.join('\n\n')
}

/** Separa el bloque de código del prompt del resto (SUPUESTOS / ME FALTAN DATOS). */
function splitAnswer(text) {
  const raw = String(text || '')
  const match = raw.match(/```[a-zA-Z]*\n([\s\S]*?)```/)
  if (!match) return { prompt: '', rest: raw.trim() }
  return {
    prompt: match[1].trim(),
    rest: (raw.slice(0, match.index) + raw.slice(match.index + match[0].length)).trim()
  }
}

/** Las preguntas sin la línea de encabezado ("PROMPT REFINADO (copiar el bloque de abajo)"):
 *  es lo que se muestra arriba del campo, para que se lea como preguntas y no como un prompt. */
function questionsOnly(text) {
  return String(text || '')
    .replace(/^[^\n]*PROMPT REFINADO[^\n]*\n?/i, '')
    .trim()
}

/**
 * Guarda la respuesta del refinador: última respuesta + estado de la ronda.
 *   answering — la respuesta salió de una ronda con `ME FALTAN DATOS` que el usuario respondió.
 *   hadRound  — había una ronda abierta cuando se pidió este refinado (no se respondió). Distinto de
 *               `answering`: no cierra nada, solo evita afirmar que el paso 2 "no hizo falta".
 */
function recordAnswer(sessionId, base, text, { openPanel = false, answering = false, hadRound } = {}) {
  const clean = String(text || '').trim()
  if (!clean) return
  const split = splitAnswer(clean)
  const item = {
    id: nextItemId(),
    text: clean,
    prompt: split.prompt,
    rest: split.rest,
    draft: base?.draft || '',
    // Paso 2 del stepper: `true` si esta respuesta vino de una ronda respondida, `false` si CONSTA
    // que no hubo ronda, `undefined` si hubo ronda y no se respondió (o el dato no se conoce): en ese
    // caso no se afirma nada. Antes bastaba "llegué al paso 3" y una ronda respondida se anunciaba
    // como "no hizo falta".
    answered: answering ? true : hadRound === false ? false : undefined,
    at: Date.now()
  }
  writeLast(sessionId, item)
  const rounds = readRounds()
  // Si el refinador no pidió datos no hay nada que responder: la ronda se cierra sola.
  if (answering || !/ME FALTAN DATOS/i.test(clean)) {
    delete rounds[sessionId]
    // Al historial va solo el refinado CERRADO (el intermedio de una ronda no ensucia la lista).
    pushHistory(sessionId, item)
  } else {
    // La ronda sigue abierta con preguntas: queda registrado que hubo ronda, así el cierre de esta
    // entrada (si nunca se responde) no puede afirmar que el paso 2 "no hizo falta".
    rounds[sessionId] = { ...base, at: Date.now(), hadQuestions: true, questions: clean }
  }
  writeRounds(rounds)
  // El panel se abre solo únicamente si seguís en esa conversación: si te cambiaste, el estado
  // queda guardado para cuando vuelvas y no aparece un popover de otro chat.
  if (openPanel && sessionId === host.state.focusedSessionId.get()) $panel.set(true)
}

/** Manda texto al composer (para "Devolver al composer" / "Usar en el chat"). */
async function toComposer(sessionId, text, label) {
  try {
    const ok = await host.composer.setDraft(sessionId, text)
    host.notify({
      kind: ok ? 'info' : 'error',
      message: ok ? `${label}: está en el composer (revisá y enviá vos).` : `${label}: no hay composer visible para esta conversación.`
    })
  } catch (error) {
    host.notify({ kind: 'error', message: `${label}: ${error?.message || error}` })
  }
}

/**
 * Refina el pedido.
 *   answers  — texto de "ME FALTAN DATOS" escrito en el panel (no toca el composer).
 *   again    — re-refinar un texto guardado (el original del panel), sin leer el composer.
 *   useContext — camino con el contexto del chat (prompt.btw) en vez del stateless.
 */
async function refine({ useContext = false, answers = null, again = null } = {}) {
  // Un refinado en vuelo manda: otro disparo (panel, ⌘K o el atajo) mandaría un segundo request y
  // las dos respuestas se pisarían.
  if ($busy.get()) return
  const ids = targetSessions()
  if (!ids.length) {
    host.notify({ kind: 'error', message: 'Refinar: no hay sesión activa.' })
    return
  }

  const sessionId = ids[0]
  const fromPanel = typeof answers === 'string' && answers.trim().length > 0
  const retry = typeof again === 'string' && again.trim().length > 0
  const composerText = fromPanel || retry ? '' : await composerDraft(ids)
  const panelText = String($draft.get() || '').trim()
  // Quién manda: si el composer tiene texto NUEVO (distinto al que ya está en el panel) gana el
  // composer; si está vacío, se refina lo que quedó escrito/editado en el panel.
  const draft = fromPanel
    ? answers.trim()
    : retry
      ? again.trim()
      : composerText && composerText !== panelText
        ? composerText
        : panelText || composerText
  if (!fromPanel && draft) $draft.set(draft)
  const round = openRound(sessionId)
  // Solo es "respuesta a la ronda" si la ronda PREGUNTÓ algo (ME FALTAN DATOS) y hay respuestas
  // (escritas en el panel, o el composer con texto distinto al borrador original).
  const answering = Boolean(round && round.questions && draft && !retry && (fromPanel || draft !== round.draft))
  // Sin borrador no hay nada que mirar: para refinar el último mensaje del chat hace falta el contexto.
  const withContext = useContext || !draft

  // Con una ronda abierta el único camino es responderla. Cualquier otro refinado (⌘K, el atajo,
  // "con el contexto del chat") sobrescribe la entrada de la ronda: las preguntas que el usuario
  // está viendo desaparecen y el resultado llega sin poder cerrarse.
  if (round?.questions && !answering) {
    host.notify({
      kind: 'info',
      message: 'Refinar: hay preguntas esperando respuesta — respondelas, o vaciá el contexto (⌘K) para empezar de cero.'
    })
    return
  }

  const body = answering
    ? roundText(round, draft)
    : draft
      ? `Borrador (es lo que quiero decir):\n-----\n${draft}\n-----`
      : 'No hay borrador: refiná mi último mensaje de la conversación.'

  haptic('tap')
  host.notify({
    kind: 'info',
    message: answering
      ? `Cerrando el refinado… (ronda 2 · ${short(sessionId)})`
      : withContext
        ? `Refinando con el contexto del chat… (${short(sessionId)})`
        : `Refinando el borrador… (${short(sessionId)})`
  })

  // `base.draft` es SIEMPRE el texto original del usuario: si veníamos de responder las
  // preguntas en el panel, el "original" sigue siendo su idea (no las respuestas), para que la
  // sección "Tu idea" no se pise.
  const base = { draft: fromPanel ? round?.draft || draft : draft, at: Date.now(), taskId: null }
  let lastError = null
  // Instrucciones ACTIVAS (editables desde el panel) + la nota de cierre en la 2ª ronda.
  const rules = getRules()
  const brief = `${withContext ? rules.context : rules.open}${answering ? ` ${CLOSE_NOTE}` : ''}`
  $busy.set(true)

  if (withContext) {
    for (const target of ids) {
      try {
        const result = await host.request('prompt.btw', {
          session_id: target,
          text: `${brief}\n\n${body}`
        })
        $busy.set(false)
        // La respuesta llega por `btw.complete` (watchCompletions la registra).
        const rounds = readRounds()
        base.taskId = result?.task_id || null
        if (answering) delete rounds[target]
        // `hadQuestions`: si ya había preguntas en pantalla, este resultado no es una respuesta del
        // usuario, así que el stepper no puede afirmar que el paso 2 "no hizo falta".
        else rounds[target] = { ...base, hadQuestions: Boolean(round?.questions) }
        writeRounds(rounds)
        return
      } catch (error) {
        $busy.set(false)
        lastError = error
      }
    }
    host.notify({ kind: 'error', message: `Refinar falló: ${lastError?.message || lastError}` })
    return
  }

  // Sin contexto: una sola llamada stateless. La respuesta NO pasa por el chat (no hay evento):
  // vuelve acá y se muestra en el panel, que se abre solo.
  try {
    const result = await host.request('llm.oneshot', {
      session_id: sessionId,
      instructions: brief,
      input: body,
      max_tokens: 4000,
      temperature: 0.3
    })
    // El original queda en el panel (sección "Tu idea") y sale del composer: no queda colgado
    // en el input del chat. "Devolver al composer" lo trae de vuelta.
    if (!answering && !fromPanel && !retry && draft) {
      try {
        await host.composer.setDraft(sessionId, '')
      } catch {
        /* sin composer visible el original igual queda guardado en el panel */
      }
    }
    if (fromPanel) $answers.set('')
    $busy.set(false)
    recordAnswer(sessionId, base, result?.text || '', {
      answering,
      hadRound: Boolean(round?.questions),
      openPanel: true
    })
  } catch (error) {
    $busy.set(false)
    host.notify({ kind: 'error', message: `Refinar falló: ${error?.message || error}` })
  }
}

/**
 * Captura lo que el refinador respondió en la ronda abierta, desde `btw.complete`.
 * Es el único lugar donde esas preguntas existen: el side question no se persiste.
 * Usa `ctx.onEvent` (no `host.onEvent`): queda atado al ciclo de vida del plugin.
 */
function watchCompletions(ctx) {
  ctx.onEvent('btw.complete', event => {
    const payload = event?.payload || {}
    const taskId = payload.task_id
    const text = String(payload.text || '').trim()
    if (!taskId || !text) return

    const rounds = readRounds()
    // Match exacto por task_id (lo devuelve el RPC): un /btw escrito a mano en el mismo chat
    // no puede pisar las preguntas de esta ronda.
    const entry = Object.entries(rounds).find(([, round]) => round?.taskId === taskId)
    if (!entry) return

    const [sessionId, round] = entry
    // `hadRound` va por separado de `answering`: este cierre no responde nada, pero si la entrada
    // venía de una ronda (o ya tenía preguntas) el paso 2 no puede decir "no hizo falta".
    recordAnswer(sessionId, round, text, { openPanel: true, hadRound: round?.hadQuestions })
  })
}

/** Reset manual: vacía el contexto del refinador de ESTA conversación (⌘K, o el botón del panel). */
function forgetRounds() {
  const sessionId = targetSessions()[0] || null
  if (sessionId) {
    const rounds = readRounds()
    delete rounds[sessionId]
    writeRounds(rounds)
    writeLast(sessionId, null)
    clearHistory(sessionId)
  } else {
    writeRounds({})
    $lasts.set({})
    $history.set({})
  }
  host.notify({ kind: 'info', message: 'Refinar: contexto vaciado — ronda e historial de esta conversación.' })
}

// ── UI: chip en la barra de estado + pantallita ─────────────────────────────────────────

function ago(ts) {
  const secs = Math.max(0, Math.round((Date.now() - (ts || 0)) / 1000))
  if (secs < 60) return `hace ${secs}s`
  const mins = Math.round(secs / 60)
  return mins < 60 ? `hace ${mins} min` : `hace ${Math.round(mins / 60)} h`
}

// Recuadros de altura fija: el panel no cambia de tamaño según el contenido (cada caja scrollea por
// dentro). La geometría va por STYLE INLINE: las utilidades arbitrarias de Tailwind (las que se
// escriben con corchetes) NO existen en el CSS compilado de la app — el plugin vive en
// `~/.hermes/desktop-plugins`, fuera del árbol que escanea Tailwind — así que la clase no aplicaba y
// el panel crecía con el contenido hasta salirse de la pantalla. El ancho lo pone el popover.
const BOX_TEXT =
  'w-full overflow-auto whitespace-pre-wrap rounded-md border border-(--ui-stroke-secondary) p-2 text-xs leading-4'
const BOX_EDIT =
  'w-full overflow-auto rounded-md border border-(--ui-stroke-secondary) p-2 text-xs leading-4'
const BOX_HEIGHT = '4.5rem' // cajas de lectura / edición (72 px)
const BOX_SHORT_MAX_HEIGHT = '3.5rem' // cajas cortas: notas del refinador y preguntas
const BOX_STYLE = { height: BOX_HEIGHT }
const BOX_EDIT_STYLE = { height: BOX_HEIGHT, resize: 'none' }
const BOX_SHORT_STYLE = { maxHeight: BOX_SHORT_MAX_HEIGHT }

/** Una sección del panel: título + acciones a la derecha + el nodo que le pases (caja o textarea). */
function section(title, actions, bodyNode) {
  return jsxs('div', {
    className: 'flex flex-col gap-1',
    children: [
      jsxs('div', {
        className: 'flex items-center justify-between gap-2',
        children: [
          jsx('div', { className: 'text-[0.6875rem] text-(--ui-text-tertiary)', children: title }),
          jsxs('div', { className: 'flex items-center gap-1', children: actions })
        ]
      }),
      bodyNode
    ]
  })
}

const tiny = (label, onClick, variant = 'ghost') =>
  jsx(Button, { size: 'micro', variant, onClick, children: label })

// ── pasos del panel: 1 Tu idea → 2 Respuestas → 3 Prompt ────────────────────────────────
const STEPS = [
  { n: 1, label: 'Tu idea' },
  { n: 2, label: 'Respuestas' },
  { n: 3, label: 'Prompt' }
]

/**
 * Paso actual + qué hacer ahora. Se DERIVA del estado, no se guarda: ronda abierta con preguntas →
 * 2; hay prompt refinado → 3; si no → 1. `answered` viene del resultado mostrado: `true` si salió
 * de una ronda respondida, `false` si consta que el refinador no preguntó, `undefined` si el dato no
 * se conoce (items guardados antes de este cambio) — en ese caso el paso 2 no se marca.
 */
function panelStep({ waiting, hasResult, answered }) {
  if (waiting) return { current: 2, answered, hint: 'respondé las preguntas y apretá Responder' }
  if (hasResult) return { current: 3, answered, hint: 'copiá el prompt o usalo en el chat' }
  return { current: 1, answered, hint: 'escribí o pegá tu idea y refiná' }
}

/**
 * Etiqueta del botón primario: "↻ Refinar de nuevo" SOLO si ESTE texto ya se refinó (hay un
 * resultado anterior cuyo borrador es el mismo). Antes dependía de "haber texto", y como el campo se
 * llena solo desde el composer al abrir el panel, la PRIMERA vez ya decía "Refinar de nuevo".
 */
function refineLabel(draftText, last) {
  const text = String(draftText || '').trim()
  const refined = String(last?.draft || '').trim()
  return text && text === refined ? '↻ Refinar de nuevo' : 'Refinar ahora'
}

/** Barra de pasos: el paso actual resaltado, los demás apagados, y la línea de qué hacer ahora. */
function stepper(step) {
  const items = []
  STEPS.forEach((s, index) => {
    const current = s.n === step.current
    // El paso 2 sólo se marca "no hizo falta" cuando CONSTA que el refinador no preguntó
    // (`answered === false`). Si hay ronda respondida (`true`) se dio por cumplido, y si el dato no
    // se conoce (`undefined`, items viejos) no se afirma nada.
    const skipped = s.n === 2 && step.current === 3 && step.answered === false
    items.push(
      jsx('span', {
        key: `step-${s.n}`,
        className: cn(
          'rounded-full border px-1.5',
          current
            ? 'border-(--ui-accent) font-medium text-(--ui-accent)'
            : 'border-(--ui-stroke-secondary) text-(--ui-text-tertiary)'
        ),
        children: `${s.n} ${s.label}${skipped ? ' · no hizo falta' : ''}`
      })
    )
    if (index < STEPS.length - 1) {
      items.push(jsx('span', { key: `sep-${s.n}`, className: 'text-(--ui-text-tertiary)', children: '→' }))
    }
  })
  return jsxs('div', {
    'data-hermes-refinar-step': String(step.current),
    className: 'flex shrink-0 flex-col gap-1',
    children: [
      jsx('div', { className: 'flex flex-wrap items-center gap-1 text-[0.6875rem]', children: items }),
      jsx('div', {
        'data-hermes-refinar-hint': '1',
        className: 'text-[0.6875rem] text-(--ui-text-secondary)',
        children: step.hint
      })
    ]
  })
}

function RefinarPanel() {
  const focused = useValue(host.state.focusedSessionId)
  const rounds = useValue($rounds)
  useValue($lasts) // re-render cuando llega / se borra una respuesta
  const answers = useValue($answers)
  const answersText = String(answers || '').trim()
  const rules = useValue($rules)
  const rulesOpen = useValue($rulesOpen)
  const round = focused ? rounds[focused] : null
  const last = readLast(focused)
  const busy = useValue($busy)
  const allHistory = useValue($history)
  const history = focused ? allHistory[focused] || [] : []
  const shownId = useValue($shownId)
  const historyOpen = useValue($historyOpen)
  const shown = shownItem(focused, shownId)
  // Solo el bloque de código es "el prompt refinado". Si el refinador todavía no lo devolvió
  // (solo hizo preguntas), la caja NO cae al texto crudo: eso duplicaba las preguntas.
  const refined = shown?.prompt || ''
  const questions = questionsOnly(round?.questions || '')
  const waiting = Boolean(round?.questions)
  const edited = rulesEdited()
  const draftText = useValue($draft)
  const step = panelStep({ waiting, hasResult: Boolean(shown), answered: shown?.answered })

  return jsxs('div', {
    // Geometría: el alto lo pone el PopoverContent (style inline) y acá solo se reparte. Header,
    // stepper y footer no se mueven (`flex: 0 0 auto`); el bloque del medio es el único que crece y
    // scrollea, así que nada del contenido puede estirar el frame.
    style: { height: '100%' },
    className: 'flex w-full flex-col gap-2 text-sm',
    children: [
      jsxs('div', {
        style: { flex: '0 0 auto' },
        className: 'flex items-center justify-between gap-2',
        children: [
          // Mientras refina, el panel lo dice: antes no daba ninguna señal al refinar desde acá.
          jsx('div', { className: 'font-medium', children: busy ? 'Refinando…' : 'Refinador' }),
          jsx('div', {
            className: 'text-[0.6875rem] text-(--ui-text-tertiary)',
            children: waiting
              ? 'esperando tus respuestas'
              : busy
                ? 'esperando la respuesta del modelo'
                : last
                  ? `listo · ${ago(last.at)}`
                  : 'nunca se refinó en esta conversación'
          })
        ]
      }),

      // Stepper fijo: en qué paso vas y qué toca ahora.
      stepper(step),

      jsxs('div', {
        'data-hermes-refinar-body': '1',
        className: 'flex min-h-0 flex-1 flex-col gap-3 overflow-auto pr-1',
        children: [
          // 1) tu idea: EDITABLE acá mismo (al abrir el panel se trae lo que hay en el composer)
          section(
            'Tu idea (editable)',
            [
              jsx(CopyButton, {
                text: () => draftText,
                label: 'Copiar tu texto',
                buttonSize: 'micro',
                buttonVariant: 'ghost',
                children: 'Copiar'
              }),
              tiny('↩ Devolver al composer', () => void toComposer(focused, draftText, 'Tu texto'), 'outline')
            ],
            jsx(Textarea, {
              className: BOX_EDIT,
              style: BOX_EDIT_STYLE,
              onChange: event => $draft.set(event.target.value),
              placeholder: 'Escribí o pegá tu idea acá (lo que tengas en el composer viene solo al abrir el panel)',
              value: draftText
            })
          ),

          // 2) el prompt refinado (el último, o el que elegiste del historial)
          section(
            shownId ? `Prompt refinado · ${ago(shown?.at)}` : 'Prompt refinado',
            [
              shownId ? tiny('← volver al último', () => $shownId.set(null), 'outline') : null,
              jsx(CopyButton, {
                text: () => refined,
                label: 'Copiar el prompt refinado (solo el texto, sin las vallas del bloque)',
                buttonSize: 'micro',
                buttonVariant: 'ghost',
                children: 'Copiar'
              }),
              tiny('➜ Usar en el chat', () => void toComposer(focused, refined, 'El prompt refinado'), 'outline')
            ],
            jsx('div', {
              className: BOX_TEXT,
              style: BOX_STYLE,
              children:
                refined ||
                (waiting ? '(sin prompt todavía: el refinador necesita datos)' : '(todavía sin refinar)')
            })
          ),

          // 2b) historial corto: los últimos refinados CERRADOS de esta conversación
          history.length
            ? jsxs('div', {
                className: 'flex shrink-0 flex-col gap-1',
                children: [
                  jsxs('div', {
                    className: 'flex items-center justify-between gap-2',
                    children: [
                      jsx('button', {
                        className: 'text-left text-[0.6875rem] text-(--ui-text-tertiary) hover:text-foreground',
                        onClick: () => $historyOpen.set(!historyOpen),
                        type: 'button',
                        children: `${historyOpen ? '▾' : '▸'} Historial (${history.length})`
                      }),
                      historyOpen ? tiny('Vaciar historial', () => clearHistory(focused), 'outline') : null
                    ]
                  }),
                  historyOpen
                    ? jsx('div', {
                        className: 'flex flex-col gap-1',
                        children: history.map(item =>
                          jsxs(
                            'div',
                            {
                              className: cn(
                                'flex items-center gap-2 rounded-md border px-2 py-1',
                                item.id === shown?.id
                                  ? 'border-(--ui-accent)'
                                  : 'border-(--ui-stroke-secondary)'
                              ),
                              key: item.id,
                              children: [
                                jsx('button', {
                                  className:
                                    'min-w-0 flex-1 truncate text-left text-[0.6875rem] text-(--ui-text-secondary) hover:text-foreground',
                                  onClick: () => $shownId.set(item.id),
                                  title: item.draft || item.prompt,
                                  type: 'button',
                                  children: `${ago(item.at)} · ${(item.draft || item.prompt || '').slice(0, 70)}`
                                }),
                                jsx(CopyButton, {
                                  text: () => item.prompt || item.text,
                                  label: 'Copiar este prompt',
                                  buttonSize: 'micro',
                                  buttonVariant: 'ghost',
                                  children: 'Copiar'
                                })
                              ]
                            }
                          )
                        )
                      })
                    : null
                ]
              })
            : null,

          // Las notas (SUPUESTOS / lo que faltó) van con TÍTULO: antes eran una caja gris sin
          // encabezado, imposible de leer. Mientras se esperan respuestas las preguntas tienen
          // su propia sección más abajo, así que acá no se repiten.
          shown?.rest && !waiting
            ? section(
                'Notas del refinador',
                [],
                jsx('div', { className: BOX_TEXT, style: BOX_SHORT_STYLE, children: shown.rest })
              )
            : null,

          // 3) las preguntas del refinador: SU sección, con el campo de respuesta debajo. El botón
          // `Responder` es el primario del paso 2 y vive en el footer (siempre a la vista).
          waiting
            ? section(
                'Preguntas del refinador',
                [],
                jsxs('div', {
                  className: 'flex flex-col gap-1',
                  children: [
                    jsx('div', { className: BOX_TEXT, style: BOX_SHORT_STYLE, children: questions }),
                    jsx(Textarea, {
                      className: 'min-h-16 w-full text-xs',
                      onChange: event => $answers.set(event.target.value),
                      placeholder: 'Respondé acá (numerá si son varias): no hace falta ir al composer',
                      value: answers
                    })
                  ]
                })
              )
            : null,

      // 4) instrucciones editables (lo que se le manda al modelo)
      jsxs('div', {
        className: 'flex flex-col gap-1',
        children: [
          jsxs('div', {
            className: 'flex items-center justify-between gap-2',
            children: [
              jsx('button', {
                className: 'text-left text-[0.6875rem] text-(--ui-text-tertiary) hover:text-foreground',
                onClick: () => $rulesOpen.set(!rulesOpen),
                type: 'button',
                children: `${rulesOpen ? '▾' : '▸'} Instrucciones${edited ? ' · editadas' : ''}`
              }),
              rulesOpen ? tiny('Restaurar por defecto', () => resetRules(), 'outline') : null
            ]
          }),
          rulesOpen
            ? jsxs('div', {
                className: 'flex flex-col gap-1',
                children: [
                  jsx('div', {
                    className: 'text-[0.6875rem] text-(--ui-text-tertiary)',
                    children: 'Refinado normal (sin contexto)'
                  }),
                  jsx(Textarea, {
                    className: 'min-h-24 font-mono text-[0.6875rem] leading-4',
                    onChange: event => setRules({ open: event.target.value }),
                    value: rules.open
                  }),
                  jsx('div', {
                    className: 'text-[0.6875rem] text-(--ui-text-tertiary)',
                    children: 'Refinado con el contexto del chat'
                  }),
                  jsx(Textarea, {
                    className: 'min-h-24 font-mono text-[0.6875rem] leading-4',
                    onChange: event => setRules({ context: event.target.value }),
                    value: rules.context
                  }),
                  jsx('div', {
                    className: 'text-[0.6875rem] text-(--ui-text-tertiary)',
                    children:
                      'Se guarda al escribir y se usa en el próximo refinado. En la 2ª ronda se agrega sola la nota de cierre.'
                  })
                ]
              })
            : null
        ]
      })
        ]
      }),

      jsxs('div', {
        style: { flex: '0 0 auto' },
        className: 'flex flex-wrap items-center gap-2',
        children: [
          // Paso 2: el primario es `Responder`, y sólo con texto: apretarlo vacío caía al borrador
          // del panel, `answering=false`, y `recordAnswer` borraba las preguntas abiertas.
          // Si no hay ronda: el campo de arriba es la fuente de verdad; la etiqueta dice "de nuevo"
          // solo si ESTE texto ya se refinó.
          waiting
            ? jsx(Button, {
                size: 'xs',
                variant: 'secondary',
                disabled: !answersText,
                onClick: () => {
                  if (answersText) void refine({ answers: answersText })
                },
                children: 'Responder'
              })
            : jsx(Button, {
                size: 'xs',
                variant: 'secondary',
                disabled: busy,
                onClick: () => (draftText ? void refine({ again: draftText }) : void refine()),
                children: refineLabel(draftText, last)
              }),
          // Con una ronda abierta o un refinado en vuelo estos dos sólo pueden romper lo que está en
          // curso: `withContext` sobrescribe la entrada de la ronda y `Vaciar` la borra. Se esconden
          // mientras tanto (la salida de una ronda colgada sigue por ⌘K "nueva idea (vaciar
          // contexto)" y por el TTL de 30 min).
          waiting || busy
            ? null
            : tiny('Con contexto del chat', () => void refine({ useContext: true }), 'outline'),
          waiting || busy ? null : tiny('Vaciar contexto', () => forgetRounds(), 'outline')
        ]
      })
    ]
  })
}

function RefinarChip() {
  const rounds = useValue($rounds)
  const focused = useValue(host.state.focusedSessionId)
  const open = useValue($panel)
  const busy = useValue($busy)
  const lasts = useValue($lasts)
  const round = focused ? rounds[focused] : null
  const last = focused ? lasts[focused] || null : null
  const waiting = Boolean(round?.questions)
  // "trabajando" = el request en vuelo, o una ronda que todavía no devolvió respuesta.
  const working = busy || Boolean(round && !round.questions)

  const icon = working
    ? jsx(Codicon, { className: 'text-[13px]', name: 'loading', spinning: true })
    : jsx(Codicon, { className: 'text-[13px]', name: waiting ? 'question' : last ? 'sparkle-filled' : 'sparkle' })

  const label = working
    ? 'Refinando…'
    : waiting
      ? 'El refinador espera tus respuestas'
      : last
        ? `Prompt refinado · ${ago(last.at)} · clic para ver o copiar`
        : 'Refinar prompt (Windows/Ctrl+Alt+Q)'

  return jsxs(Popover, {
    open,
    onOpenChange: value => {
      $panel.set(value)
      // Al abrir, se trae lo que hay AHORA en el composer para poder editarlo acá adentro.
      if (value) void syncDraftFromComposer()
    },
    children: [
      jsx(PopoverTrigger, {
        asChild: true,
        children: jsx('button', {
          'aria-label': label,
          className: cn(
            'inline-flex h-full items-center px-1.5 transition-colors',
            working || waiting || last
              ? 'text-(--ui-accent)'
              : 'text-(--ui-text-tertiary) hover:bg-(--chrome-action-hover) hover:text-foreground'
          ),
          title: label,
          type: 'button',
          children: icon
        })
      }),
      // Geometría por STYLE INLINE. Las utilidades arbitrarias de Tailwind (las de corchetes) NO se
      // generan para este plugin — está fuera del árbol que escanea la app — así que el popover caía
      // al default del SDK (`w-72`, alto automático) y crecía con el contenido hasta salirse de la
      // pantalla. Tope del usuario: 25% del alto de la ventana (`clamp` deja un mínimo usable).
      jsx(PopoverContent, {
        align: 'end',
        side: 'top',
        sideOffset: 10,
        collisionPadding: 12,
        className: 'p-3',
        style: {
          height: 'clamp(220px, 25vh, 416px)',
          maxHeight: 'calc(100vh - 5rem)',
          width: 'min(38rem, 50vw)',
          maxWidth: 'calc(100vw - 1.5rem)',
          overflow: 'hidden'
        },
        children: jsx(RefinarPanel, {})
      })
    ]
  })
}

/**
 * Pill bajo el composer (`composer.underside`): aparece SOLO cuando hay algo pendiente —
 * refinando o esperando tus respuestas. Con el resultado listo no se muestra (el panel ya se
 * abrió solo; un cartel permanente sería ruido).
 */
function RefinarPill() {
  const rounds = useValue($rounds)
  const focused = useValue(host.state.focusedSessionId)
  const busy = useValue($busy)
  const round = focused ? rounds[focused] : null
  const waiting = Boolean(round?.questions)
  const working = busy || Boolean(round && !round.questions)
  if (!working && !waiting) return null

  return jsx('button', {
    'data-hermes-refinar-pill': '1',
    children: working ? '⟳ Refinando…' : '✦ El refinador espera tu respuesta',
    className: cn(
      'pointer-events-auto inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1',
      'border-(--ui-stroke-secondary) bg-(--ui-bg-elevated) text-[0.6875rem] text-(--ui-text-secondary)',
      'hover:text-foreground'
    ),
    onClick: () => {
      void syncDraftFromComposer()
      $panel.set(true)
    },
    title: 'Abrir el refinador',
    type: 'button'
  })
}

export default {
  id: ID, // must match the folder name
  name: 'Refinar Prompt',
  register(ctx) {
    store = ctx.storage
    hydrate()
    watchCompletions(ctx)

    ctx.register({
      id: 'chip',
      area: 'statusBar.right',
      order: 132,
      render: () => jsx(RefinarChip, {})
    })

    // Pill bajo el composer: el estado a la vista sin abrir el panel (solo si hay algo pendiente).
    ctx.register({
      id: 'pill',
      area: COMPOSER_AREAS.underside,
      render: () => jsx(RefinarPill, {})
    })

    ctx.registerMany([
      {
        id: PANEL_ID,
        area: PALETTE_AREA,
        data: {
          id: PANEL_ID,
          label: 'Refinar prompt: abrir panel',
          keywords: ['refinar', 'panel', 'contexto', 'copiar', 'vaciar', 'ronda'],
          detail: () =>
            Object.keys(readRounds()).length ? 'hay contexto anterior guardado' : 'sin contexto anterior',
          run: () => {
            void syncDraftFromComposer()
            $panel.set(true)
          }
        }
      },
      {
        id: RULES_ID,
        area: PALETTE_AREA,
        data: {
          id: RULES_ID,
          label: 'Refinar prompt: editar instrucciones',
          keywords: ['refinar', 'instrucciones', 'reglas', 'prompt', 'system', 'editar', 'ajustar'],
          detail: () => (rulesEdited() ? 'hay instrucciones editadas' : 'usando las de fábrica'),
          run: () => {
            $rulesOpen.set(true)
            $panel.set(true)
          }
        }
      },
      {
        id: CONTEXT_ID,
        area: PALETTE_AREA,
        data: {
          id: CONTEXT_ID,
          label: 'Refinar prompt: con el contexto del chat',
          keywords: ['refinar', 'contexto', 'conversacion', 'chat', 'btw'],
          detail: () => 'la conversación viaja solo para resolver nombres/paths del borrador (la respuesta llega al chat)',
          run: () => void refine({ useContext: true })
        }
      },
      {
        id: FORGET_ID,
        area: PALETTE_AREA,
        data: {
          id: FORGET_ID,
          label: 'Refinar prompt: nueva idea (vaciar contexto)',
          keywords: ['refinar', 'reset', 'olvidar', 'ronda', 'reiniciar', 'contexto', 'vaciar'],
          detail: () => 'borra el contexto del refinador para que el próximo refinado no se mezcle',
          run: () => forgetRounds()
        }
      },
      {
        id: ACTION_ID,
        area: PALETTE_AREA,
        data: {
          id: ACTION_ID,
          action: ACTION_ID, // hace que ⌘K muestre el atajo al lado
          label: 'Refinar prompt',
          keywords: ['refinar', 'prompt', 'ordenar', 'idea', 'btw'],
          detail: () => 'ronda 1 refina el borrador; con tus respuestas en el composer, cierra el refinado',
          run: () => void refine()
        }
      },
      {
        id: ACTION_ID,
        area: KEYBINDS_AREA,
        data: {
          id: ACTION_ID,
          category: 'view', // 'composer' es read-only; 'view' permite rebindearlo en Settings
          label: 'Refinar prompt',
          // En Linux el parser pliega Meta a `mod` (lib/keybinds/combo.ts:146-152 y el test
          // combo.test.ts:41: metaKey+alt+KeyK -> 'mod+alt+k'), asi que un literal 'meta+alt+…'
          // NUNCA matchea: la tecla Windows se escribe con el token `mod`.
          // Verificacion de choques: NO alcanza con ~/.config/kglobalshortcutsrc — los globales
          // tambien se declaran en el .desktop con X-KDE-Shortcuts y ahi no aparecen. Meta+Alt+R
          // (probado y descartado) es de Spectacle: /usr/share/applications/org.kde.spectacle.desktop
          // X-KDE-Shortcuts=Meta+Alt+R = "grabar pantalla". Buscar en .desktop + /etc/xdg + ~/.config.
          // Ocupados por globales: Meta+Alt+K/L/P/S/U/D + flechas. Ocupados por la app: mod+alt+t
          // (tab strip), mod+alt+v (dictado), mod+alt+1..9 (perfiles 10-18).
          // Default: Windows+Alt+Q = 'mod+alt+q' ("Q" de question), libre en todo lo revisado.
          defaults: ['mod+alt+q'],
          run: () => void refine()
        }
      }
    ])
  }
}
