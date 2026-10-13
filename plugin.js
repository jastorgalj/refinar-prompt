/**
 * refinar-prompt — panel + atajo para ordenar la idea ANTES de mandarla.
 *
 * Flujo (Etapa 1):
 *   1. Escribís tu idea enredada en el composer (SIN enviarla) → Windows/Ctrl+Alt+Q
 *      (o ⌘K → "Refinar prompt").
 *   2. **Default sin contexto**: la llamada es `llm.oneshot` (stateless) — el ÚNICO material es
 *      tu borrador. La conversación NO viaja, así que es imposible que arrastre temas viejos.
 *      El original SALE del composer (no queda colgado en el input del chat) y aparece en el panel:
 *        · "Tu idea (original)"  → [Copiar] [↩ Devolver al composer]
 *        · "Prompt refinado"     → [Copiar] [➜ Usar en el chat]   (lo pone en el input, lo mandás vos)
 *      El panel se abre solo; nada de esto entra al historial del modelo.
 *   3. Si el refinador devuelve "ME FALTAN DATOS", se responden EN EL PANEL (campo + Responder):
 *      no hay que ir al composer. Máximo 2 rondas.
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
    const saved = store?.get('rules', null)
    $rules.set(saved && typeof saved === 'object' ? { ...DEFAULT_RULES, ...saved } : { ...DEFAULT_RULES })
  } catch {
    $rounds.set({})
    $lasts.set({})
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

/** Guarda la respuesta del refinador: última respuesta + estado de la ronda. */
function recordAnswer(sessionId, base, text, { openPanel = false, answering = false } = {}) {
  const clean = String(text || '').trim()
  if (!clean) return
  writeLast(sessionId, {
    text: clean,
    ...splitAnswer(clean),
    draft: base?.draft || '',
    at: Date.now()
  })
  const rounds = readRounds()
  // Si el refinador no pidió datos no hay nada que responder: la ronda se cierra sola.
  if (answering || !/ME FALTAN DATOS/i.test(clean)) delete rounds[sessionId]
  else rounds[sessionId] = { ...base, at: Date.now(), questions: clean }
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
  const ids = targetSessions()
  if (!ids.length) {
    host.notify({ kind: 'error', message: 'Refinar: no hay sesión activa.' })
    return
  }

  const sessionId = ids[0]
  const fromPanel = typeof answers === 'string' && answers.trim().length > 0
  const retry = typeof again === 'string' && again.trim().length > 0
  const draft = fromPanel ? answers.trim() : retry ? again.trim() : await composerDraft(ids)
  const round = openRound(sessionId)
  // Solo es "respuesta a la ronda" si la ronda PREGUNTÓ algo (ME FALTAN DATOS) y hay respuestas
  // (escritas en el panel, o el composer con texto distinto al borrador original).
  const answering = Boolean(round && round.questions && draft && !retry && (fromPanel || draft !== round.draft))
  // Sin borrador no hay nada que mirar: para refinar el último mensaje del chat hace falta el contexto.
  const withContext = useContext || !draft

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
        else rounds[target] = base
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
    recordAnswer(sessionId, base, result?.text || '', { answering, openPanel: true })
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
    recordAnswer(sessionId, round, text, { openPanel: true })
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
  } else {
    writeRounds({})
    $lasts.set({})
  }
  host.notify({ kind: 'info', message: 'Refinar: contexto vaciado — el próximo refinado arranca de cero.' })
}

// ── UI: chip en la barra de estado + pantallita ─────────────────────────────────────────

function ago(ts) {
  const secs = Math.max(0, Math.round((Date.now() - (ts || 0)) / 1000))
  if (secs < 60) return `hace ${secs}s`
  const mins = Math.round(secs / 60)
  return mins < 60 ? `hace ${mins} min` : `hace ${Math.round(mins / 60)} h`
}

// Los recuadros de texto: se ajustan al ancho del panel (nunca un ancho fijo propio, que era lo
// que se salía del borde del popover) y scrollean por dentro cuando el contenido es largo.
const PREVIEW =
  'max-h-44 overflow-auto whitespace-pre-wrap rounded-md border border-(--ui-stroke-secondary) p-2 text-xs leading-4'

/** Una sección del panel: título + acciones a la derecha + el recuadro de texto. */
function section(title, actions, body) {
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
      jsx('div', { className: PREVIEW, children: body })
    ]
  })
}

const tiny = (label, onClick, variant = 'ghost') =>
  jsx(Button, { size: 'micro', variant, onClick, children: label })

function RefinarPanel() {
  const focused = useValue(host.state.focusedSessionId)
  const rounds = useValue($rounds)
  useValue($lasts) // re-render cuando llega / se borra una respuesta
  const answers = useValue($answers)
  const rules = useValue($rules)
  const rulesOpen = useValue($rulesOpen)
  const round = focused ? rounds[focused] : null
  const last = readLast(focused)
  const original = last?.draft || round?.draft || ''
  const refined = last?.prompt || last?.text || ''
  const waiting = Boolean(round?.questions)
  const edited = rulesEdited()

  return jsxs('div', {
    // `--radix-popover-content-available-height` lo setea Radix: si el panel no entra en la
    // ventana, scrollea entero en vez de cortarse.
    className:
      'flex w-full max-h-[var(--radix-popover-content-available-height)] flex-col gap-3 overflow-auto text-sm',
    children: [
      jsxs('div', {
        className: 'flex items-center justify-between gap-2',
        children: [
          jsx('div', { className: 'font-medium', children: 'Refinador' }),
          jsx('div', {
            className: 'text-[0.6875rem] text-(--ui-text-tertiary)',
            children: waiting
              ? 'esperando tus respuestas'
              : last
                ? `listo · ${ago(last.at)}`
                : 'sin contexto en esta conversación'
          })
        ]
      }),

      // 1) el texto original del usuario (lo que había en el composer al refinar)
      section(
        'Tu idea (original)',
        [
          jsx(CopyButton, {
            text: () => original,
            label: 'Copiar tu texto original',
            buttonSize: 'micro',
            buttonVariant: 'ghost',
            children: 'Copiar'
          }),
          tiny('↩ Devolver al composer', () => void toComposer(focused, original, 'Tu texto original'), 'outline')
        ],
        original || '(nada guardado todavía: escribí tu idea en el composer y apretá Refinar)'
      ),

      // 2) el prompt refinado
      section(
        'Prompt refinado',
        [
          jsx(CopyButton, {
            text: () => refined,
            label: 'Copiar el prompt refinado (solo el texto, sin las vallas del bloque)',
            buttonSize: 'micro',
            buttonVariant: 'ghost',
            children: 'Copiar'
          }),
          tiny('➜ Usar en el chat', () => void toComposer(focused, refined, 'El prompt refinado'), 'outline')
        ],
        refined || '(todavía sin refinar)'
      ),

      last?.rest ? jsx('div', { className: PREVIEW, children: last.rest }) : null,

      // 3) las preguntas del refinador se responden ACÁ, sin ir al composer
      waiting
        ? jsxs('div', {
            className: 'flex flex-col gap-1',
            children: [
              jsx('div', {
                className: 'text-[0.6875rem] text-(--ui-text-tertiary)',
                children: 'El refinador necesita saber'
              }),
              jsx(Textarea, {
                className: 'min-h-16 text-xs',
                onChange: event => $answers.set(event.target.value),
                placeholder: 'Respondé acá (numerá si son varias) y apretá Responder',
                value: answers
              }),
              jsx(Button, {
                size: 'xs',
                variant: 'secondary',
                onClick: () => void refine({ answers: $answers.get() }),
                children: 'Responder'
              })
            ]
          })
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
      }),

      jsxs('div', {
        className: 'flex flex-wrap items-center gap-2',
        children: [
          // Si ya hay un original en el panel, el botón principal re-refina ESE texto (el composer
          // quedó vacío al refinar). Sin nada refinado todavía, refina lo que haya en el composer.
          jsx(Button, {
            size: 'xs',
            variant: 'secondary',
            onClick: () => (last?.draft ? void refine({ again: last.draft }) : void refine()),
            children: last?.draft ? '↻ Refinar de nuevo' : 'Refinar ahora'
          }),
          tiny('Con contexto del chat', () => void refine({ useContext: true }), 'outline'),
          tiny('Vaciar contexto', () => forgetRounds(), 'outline')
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
    onOpenChange: value => $panel.set(value),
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
      // El ancho va acá (el default del PopoverContent es w-72 = 288px, y el contenido se salía
      // del recuadro). Con max-w clamp el panel nunca se sale de la ventana, aunque sea chica.
      jsx(PopoverContent, {
        align: 'end',
        side: 'top',
        sideOffset: 10,
        collisionPadding: 12,
        className: 'w-[38rem] max-w-[calc(100vw-1.5rem)] p-3',
        children: jsx(RefinarPanel, {})
      })
    ]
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
          run: () => $panel.set(true)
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
