# refinar-prompt

A Hermes Desktop plugin that rewrites your messy draft into a clear, complete prompt —
**before** you send it, and without touching the conversation.

Plugin de escritorio para Hermes: ordena y enriquece tu borrador **antes** de mandarlo, sin
ensuciar el chat ni el contexto del modelo.

## Qué hace

Escribís tu idea enredada en el composer (sin enviarla) → `Ctrl/Windows + Alt + Q` (o ⌘K →
*Refinar prompt*). Al abrir el panel, lo que tenés en el composer **se trae a un campo editable**;
el panel tiene dos secciones y mide siempre lo mismo:

- **Tu idea (editable)** — editás ahí mismo · `Copiar` · `↩ Devolver al composer`
- **Prompt refinado** — `Copiar` · `➜ Usar en el chat` (lo deja en el input, lo enviás vos)
- **Historial (5)** — los últimos refinados cerrados de esa conversación: volvés a ver o copiar uno
  anterior, y `← volver al último`.
- **Pill bajo el composer** — el estado a la vista sin abrir el panel: aparece solo mientras refina
  o mientras espera tu respuesta (click = abre el panel).

Al refinar, el original **sale del composer** (no queda colgado en el input) y el campo del panel
queda como fuente de verdad: si el composer tiene texto **nuevo** gana el composer; si está vacío,
se refina lo que escribiste en el panel. Si el refinador necesita un dato, devuelve `ME FALTAN DATOS`
y se responde **dentro del panel**: eso abre una 2ª ronda, máximo dos.

Alcance (lo que hace y lo que no): **enriquece el pedido** — objetivo, sistema, paths, alcance,
restricciones, cómo se verifica — pero **no lo resuelve**: no da la solución, el diseño ni los
pasos. Preguntar solo cuando no se entiende lo que se quiso decir.

## Cómo funciona por dentro

- Camino default: `llm.oneshot` — llamada **stateless**: el único material es tu borrador. La
  conversación no viaja, así que no puede arrastrar temas viejos.
- Camino con contexto: `prompt.btw` (side question sobre un snapshot de la sesión, sin tocar el
  historial ni el prompt cache). Se usa cuando el composer está vacío o cuando lo pedís a
  propósito (⌘K → *Refinar prompt: con el contexto del chat*).
- Las **instrucciones que se le mandan al modelo son editables** desde el panel (dos campos:
  refinado normal y con contexto), se guardan solas y hay *Restaurar por defecto*.
- Todo el estado es **por conversación** (rondas y última respuesta). El panel no se abre solo
  con una respuesta de otra conversación.

## Instalación

El app carga plugins desde `${HERMES_HOME}/desktop-plugins/<id>/plugin.js`. Para desarrollar
este repo **en el lugar** (sin copiar nada), linkealo:

```bash
ln -s "$(pwd)" ~/.hermes/desktop-plugins/refinar-prompt
```

El app resuelve el symlink (hace `stat` sobre los symlinks del root) y **hot-reloadea al guardar**:
editás acá y el plugin se recarga solo. Después: ⌘K → *Reload desktop plugins*.

## Tests

```bash
node tests/check.mjs      # o: npm test
```

Carga el `plugin.js` real con stubs del SDK (no necesita el app abierto) y verifica la máquina de
rondas, que una idea nueva no se mezcle con el refinado anterior, el panel, el composer limpiado,
las instrucciones editables y el icono del chip. Termina con código 1 si algo falla.

## Licencia

MIT — ver [LICENSE](LICENSE).
