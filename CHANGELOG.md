# Changelog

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
