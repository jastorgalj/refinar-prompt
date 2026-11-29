# Changelog

## 0.2.2

- **El panel ya no se desborda.** La causa era que las utilidades arbitrarias de Tailwind del plugin
  (`h-[28rem]`, `h-[8rem]`, `w-[38rem]`, `max-h-[5.5rem]`…) **no existen en el CSS compilado de la
  app**: el plugin vive en `~/.hermes/desktop-plugins`, fuera del árbol que escanea Tailwind, así que
  esas clases no aplicaban y el popover caía al default del SDK (alto automático) y crecía con el
  contenido hasta salirse de la pantalla. Ahora **toda la geometría va por `style` inline**: el frame
  mide `clamp(220px, 25vh, 416px)` de alto (25% de la ventana) y `min(38rem, 50vw)` de ancho; header,
  stepper y footer quedan fijos y **el bloque del medio es el único que scrollea**, así que nada del
  contenido estira el panel. Las cajas fijan su alto por `style`, no por clase.
- **Stepper de pasos:** `1 Tu idea → 2 Respuestas → 3 Prompt`, con el paso actual resaltado y una
  línea de qué hacer ahora (`escribí o pegá tu idea y refiná` / `respondé las preguntas y apretá
  Responder` / `copiá el prompt o usalo en el chat`). Con una ronda abierta el botón primario es
  `Responder` y `↻ Refinar de nuevo` desaparece: apretarlo mandaba `again` y borraba las preguntas.
  Si el refinador no preguntó nada, al llegar el resultado el paso 2 queda como `no hizo falta`; si
  hubo ronda y el usuario la respondió, el paso 2 se ve cumplido (la respuesta guarda `answered`, y
  con items viejos sin ese dato no se afirma nada).
- **El panel avisa mientras refina** ("Refinando…" en el header, suscrito a `$busy`): antes, si
  refinabas desde el panel, no daba ninguna señal.
- **"Refinar de nuevo" solo si ESTE texto ya se refinó.** La etiqueta dependía de que hubiera texto en
  el campo, que se llena solo desde el composer al abrir el panel: la primera vez ya decía "de nuevo".
- **Con una ronda abierta el único control que inicia trabajo es `Responder`; con un refinado en vuelo,
  ninguno.** `Con contexto del chat` y `Vaciar contexto` se esconden en esos dos estados (antes el
  primero sobrescribía la entrada de la ronda y las preguntas desaparecían, y el segundo las borraba),
  `Responder` queda deshabilitado con el campo de respuestas vacío (apretarlo así caía al borrador del
  panel y borraba las preguntas), el primario se deshabilita mientras refina, y `refine()` ignora
  cualquier disparo con un request en vuelo o con una ronda abierta sin responder — eso cubre también
  ⌘K y el atajo, que no pasan por el panel. Salida de una ronda colgada: ⌘K «nueva idea (vaciar
  contexto)» o el TTL de 30 min.
- **El paso 2 no afirma nada que no sepa.** `recordAnswer` recibe `hadRound` (había ronda pero no se
  respondió) separado de `answering`, y lo guarda como `answered: undefined`: el cierre de una entrada
  con ronda de por medio (el camino `prompt.btw`) ya no dice `no hizo falta`.
- El encabezado ya no dice `sin contexto en esta conversación` (se leía como un defecto): ahora dice
  `nunca se refinó en esta conversación`.
- Regresión nueva: el test falla si vuelve a aparecer una utilidad arbitraria de **geometría**
  (`h-[…]`, `w-[…]`, `max-h-[…]`) en los class strings del plugin; cubre el stepper en los tres
  estados, la etiqueta del botón, el aviso de "Refinando…" y las cuatro rutas de superficie
  (`Con contexto`, `Vaciar`, `Responder` vacío, doble disparo en vuelo).

## 0.2.1

- Las preguntas del refinador (`ME FALTAN DATOS`) viven en **su propia sección** (`Preguntas del
  refinador`), con el campo de respuesta y el botón `Responder` al lado. Antes se veían DOS veces:
  la caja "Prompt refinado" caía al texto crudo cuando la respuesta no traía bloque de código, y el
  resto salía además en una caja gris sin título.
- El encabezado `PROMPT REFINADO (copiar el bloque de abajo)` ya no se le muestra al usuario.
- Las notas (`SUPUESTOS`) van con título: `Notas del refinador`.

## 0.2.0

- Panel con altura FIJA (`h-[28rem]`): ya no se estira cuando llega la respuesta; cada caja y el
  bloque del medio scrollean por dentro, y las acciones quedan fijas abajo.
- Campo **editable** en el panel: al abrirlo se trae el texto del composer. Al refinar gana el
  composer si tiene texto nuevo; si está vacío, se refina lo editado en el panel.
- **Historial corto** por conversación (5 refinados cerrados): ver, copiar uno anterior y volver al
  último. Los intermedios de una ronda no lo ensucian.
- **Pill bajo el composer**: el estado sin abrir el panel, solo cuando hay algo pendiente.
- Cada refinado del historial tiene id propio (dos refinados en el mismo milisegundo ya no se
  confunden entre sí).

## 0.1.0

- Panel con dos secciones: original (copiar / devolver al composer) y prompt refinado
  (copiar / usar en el chat).
- Refinado default **stateless** (`llm.oneshot`): el único material es el borrador, la
  conversación no viaja. Modo con contexto (`prompt.btw`) a pedido.
- Al refinar, el original sale del composer; el panel lo guarda y lo puede reponer.
- `ME FALTAN DATOS` se responde dentro del panel (máximo 2 rondas).
- Instrucciones editables desde el panel (dos campos) + restaurar por defecto.
- Chip con icono según estado: `sparkle` → `loading` → `question` → `sparkle-filled`.
- Estado por conversación: rondas y última respuesta keyed por sesión.
- Regresión sin el app abierto: `node tests/check.mjs`.
