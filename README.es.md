# Live View Design

Un plugin para Claude Code. Mira tu web mientras Claude la construye e interviene: comenta un elemento, pausa a Claude o vuelve a un diseño que te gustaba.

[Read in English](README.md)

![La consola: la web en vivo, un comentario a medio escribir sobre un precio y los checkpoints debajo](docs/console-es.png)

## Qué hace

- **Ves la página mientras se escribe.** El HTML y el CSS se pintan mientras Claude todavía los está escribiendo, antes de guardar el archivo. Los componentes (React, Vue, Svelte, Astro) aparecen en cuanto se guardan.
- **Comentas lo que ves.** Elige un elemento y escribe. Claude recibe tus palabras con el selector del elemento, su tamaño, su texto y el archivo del que probablemente sale.
- **Tú decides cuándo sigue Claude.** Páusalo antes de su siguiente paso, páralo o deja que continúe con un comentario.
- **Puedes volver atrás.** Cada turno que cambia la web deja un checkpoint con una captura. Restaurarlo es un clic y una confirmación.
- **También funciona desde el móvil**, en tu propia Wi-Fi.

Se enciende solo cuando Claude escribe un archivo visual. Todo ocurre en tu ordenador.

## Instalar

Necesitas [Claude Code](https://code.claude.com/docs) 2.1.345 o posterior y [Node.js](https://nodejs.org) 20 o posterior.

En una sesión de Claude Code en la terminal:

```
/plugin install live-view-design --marketplace albertomf1979/live-view-design
```

O desde la línea de comandos:

```bash
claude plugin install live-view-design --marketplace albertomf1979/live-view-design
```

Después, abre una sesión nueva. Instalado así, funciona también en la pestaña Code de la app de escritorio.

## Primer uso

1. Abre Claude Code en la carpeta de tu proyecto, o en una vacía.
2. Pide algo que se pueda ver: «Haz una página para un taller de bicis».
3. La vista en vivo se abre sola: en el navegador de la propia app en el escritorio, o en tu navegador si usas la terminal. El panel se abre junto al chat.

Si algo no se abre, por ejemplo el panel en una terminal estrecha, escribe `/live`.

## Cómo funciona

1. Cuando Claude escribe una página, una hoja de estilos o un componente, el plugin arranca un pequeño servidor local para ese proyecto.
2. El HTML suelto se sirve tal cual. Si el proyecto tiene un script `dev`, el plugin lo arranca, o usa el que ya tengas abierto.
3. Mientras Claude escribe, el plugin lee el texto según llega y lo manda a la página. Por eso lo ves antes de que se guarde.
4. Tus comentarios, Pausar y Parar llegan a Claude por el mismo plugin, en la sesión que tienes abierta.

Hay tres sitios desde los que usarlo:

| Sitio | Para qué sirve |
|---|---|
| **Vista en vivo** | Tu web, con un botón para comentar un elemento |
| **Panel**, junto al chat | Lo que se está escribiendo, una caja de comentarios, Pausar y Parar, y los últimos checkpoints |
| **Consola**, en el navegador | Todo junto: la web en tres anchos, comentarios, controles y todos los checkpoints |

## Comentar un elemento

En la vista en vivo o en la consola, pulsa **Comentar un elemento** y elígelo con el ratón, o con las flechas e Intro. Escribe el comentario a su lado. Con Esc se sale.

Si Claude está trabajando, el comentario entra en el turno en marcha. Si no, abre uno nuevo.

El botón de la vista se puede ocultar con su ×. La consola conserva el suyo.

## Pausar, parar y continuar

- **Pausar** retiene lo siguiente que Claude iba a hacer y te dice qué es. Puedes añadir un comentario antes de continuar.
- **Parar** corta el turno al momento. Lo que estaba a medias se guarda, y `/live` te dice dónde.
- **Continuar** sigue donde Claude lo dejó.

## En el móvil

<img src="docs/phone-es.png" alt="La consola en un móvil: Claude está en pausa y la web se ve debajo" width="260">

Pulsa **Abrir en el móvil** en el panel, o escribe `/live movil`. Escanea el código con la cámara del móvil. Desde ahí puedes ver la web, comentar un elemento con el dedo, pausar, parar y continuar.

- El móvil tiene que estar en la misma Wi-Fi que el ordenador. No hay acceso desde fuera.
- Quien tenga el enlace puede ver la web y darle órdenes a Claude. Úsalo solo en una Wi-Fi de confianza: la conexión no va cifrada.
- El acceso se cierra tras 30 minutos sin uso, al terminar la sesión, al cambiar de red o al pulsar **Cerrar acceso**. El enlace viejo deja de valer.

## Checkpoints

Un checkpoint guarda el código de la web tal como está en ese momento, con una captura de la página.

- Se guarda uno cuando Claude acaba un turno que cambió la web. El botón **Checkpoint** guarda uno cuando quieras.
- La consola los enseña todos; el panel junto al chat, los tres últimos. `/live checkpoints` los abre.
- **Restaurar** enseña primero qué archivos vuelven atrás y pide confirmación. Antes de escribir guarda lo que hay, para que puedas volver. Nunca borra un archivo: los creados después se quedan.
- Claude recibe la lista de archivos que han cambiado, para que los lea otra vez antes de editarlos. No se puede restaurar mientras Claude trabaja, en ninguna sesión abierta en la carpeta.
- En una carpeta con varios proyectos, eliges cuáles vuelven atrás.

### Qué no guarda un checkpoint

- Imágenes (salvo SVG), fuentes, vídeo y archivos de datos, como JSON o Markdown. Al restaurar se quedan como están.
- Archivos y carpetas ocultos, como `.env` y `.git`, además de `node_modules`, `dist`, `build`, `out` y `coverage`.
- Archivos de más de 2 MB.
- La conversación con Claude.

En una carpeta con más de 5.000 archivos de código, o 100 MB de código, no hay checkpoints: abre Claude Code en la carpeta del proyecto.

Las capturas necesitan Chrome, Edge o Brave en el ordenador. Sin ninguno, los checkpoints funcionan igual, sin imagen.

### Cuántos se guardan

Los últimos 50 de cada proyecto, hasta 500 MB. Los más antiguos se van primero. Para cambiarlo, añade esto al `project.json` del proyecto, en `~/.live-view-design/projects/<proyecto>/`:

```json
"checkpoints": { "max": 100, "megabytes": 1000 }
```

Se lee cuando Live View Design arranca: `/live stop` y `/live` lo aplican. Todo se guarda en tu ordenador, en esa carpeta.

### En qué se diferencian de `/rewind` y de Git

| | Checkpoints | `/rewind` | Git |
|---|---|---|---|
| Vuelve atrás | El código de la web | El código, la conversación o los dos | Lo que hayas confirmado con un commit |
| Eliges por | Una captura de la página | El mensaje que enviaste | El commit |
| Incluye los cambios hechos fuera de Claude | Sí | No | Sí, si están en un commit |
| Sirve para | Volver a un diseño que te gustó | Deshacer un turno con Claude | La historia del proyecto, compartida |

Los checkpoints no tocan Git: ni commits, ni stashes, ni ramas. Tampoco lo sustituyen.

## Proyectos

| Proyecto | Probado con | Mientras Claude escribe | Al guardar |
|---|---|---|---|
| HTML y CSS sueltos | | Se pinta en directo | Al momento |
| Vite con React | Vite 8.4, React 19.3 | CSS en directo, el código en el panel | Sin recargar |
| Vite con Vue | Vite 8.4, Vue 3.5 | CSS en directo, el código en el panel | Sin recargar |
| Next.js | 16.5 | CSS en directo, el código en el panel | Sin recargar |
| Astro | 7.5 | CSS en directo, el código en el panel | Recarga |
| SvelteKit | 3.5 | CSS en directo, el código en el panel | Sin recargar |
| Cualquier otro con un script `dev` | | CSS en directo, el código en el panel | Recarga |

La última fila funciona, pero `/live` la marca «sin verificar»: abarca demasiadas herramientas para probarlas todas.

Si faltan las dependencias del proyecto, el plugin te avisa y no las instala.

Si paras el `dev` que tenías abierto, el plugin espera diez segundos a que lo vuelvas a abrir y, si no, arranca el suyo. Para abrir el tuyo más tarde en Next.js, que solo admite uno por carpeta, escribe antes `/live stop`.

## Comandos

| Comando | Qué hace |
|---|---|
| `/live` | Muestra el estado y abre la vista. Enciende el plugin si estaba apagado |
| `/live movil` | Abre el acceso para tu móvil |
| `/live checkpoints` | Abre los checkpoints |
| `/live stop` (o `/live parar`) | Lo apaga en esta sesión |
| `/live off` | Deja de encenderse solo en este proyecto |

## Tus archivos y tus datos

- El plugin no escribe nunca en tu proyecto, salvo cuando restauras un checkpoint. Tu script `dev` sí puede hacerlo: Next.js 16 escribe un `AGENTS.md` cada vez que arranca, lo arranque quien lo arranque. Se evita con `agentRules: false` en su configuración.
- No se envía nada a ningún sitio: sin cuenta, sin analítica y sin servicios externos. El servidor escucha solo en `127.0.0.1`, y en tu red local solo mientras tienes abierto el acceso del móvil.
- Los checkpoints, las capturas y los registros se guardan en `~/.live-view-design/`, en tu ordenador.
- El servidor se cierra solo tras dos horas sin que nadie lo use.

## Límites conocidos

- Comprobado a mano en macOS. En Linux y en Windows, solo con las pruebas automáticas.
- En Windows, y en Linux sin `lsof`, puede que el plugin no reconozca un `dev` que ya tengas abierto, o que tome el de otro proyecto si los dos usan el puerto de `launch.json`.
- La consola en el móvil se ha probado en el simulador de iPhone y en Chrome con un dedo emulado, todavía no en un iPhone o un Android de verdad.
- Safari no deja comentar en la web abierta en su propia pestaña: usa la consola, que la enseña dentro.
- Los estilos escritos dentro de archivos `.vue`, `.svelte` y `.astro` se ven al guardarse, no mientras se escriben.
- Si tu organización no permite plugins que cambian la interfaz de Claude Code, la vista y los checkpoints siguen funcionando. El panel, los comentarios y el pintado en directo, no.

## Si algo falla

- `/live` muestra el estado de cada parte: proyecto, vista, servidor de desarrollo y avisos.
- El registro está en `~/.live-view-design/logs/`.
- [Abre una incidencia](https://github.com/albertomf1979/live-view-design/issues) con lo que diga `/live`. Quita antes el enlace de la consola: lleva tu clave.

## Desinstalar

```bash
claude plugin uninstall live-view-design
```

Tus checkpoints se quedan en `~/.live-view-design/`. Borra esa carpeta si no los quieres.

## Para colaborar

```bash
git clone https://github.com/albertomf1979/live-view-design.git
cd live-view-design
npm test
claude plugin test .
claude --plugin-dir .
```

No hay dependencias que instalar. `npm test` cubre el servidor y las páginas, algunas en un navegador de verdad si tienes uno. `claude plugin test .` cubre el panel y los comandos.

## Licencia

[MIT](LICENSE) © Alberto Martín Fernández
