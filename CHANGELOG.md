# Changelog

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
