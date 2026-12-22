# Recorrido guiado de la consola Web (para el responsable del producto)

Este recorrido dura unos 40 minutos. Sirve para que una persona compruebe con sus propios ojos las cuatro jornadas del producto en la consola Web y anote lo que no funciona o no se entiende:

- **J1** · subir un documento, leerlo junto a su original y ver qué tipo de conocimiento contiene;
- **J2** · convertirlo en conocimiento compartido revisado y preguntarle con citas;
- **J3** · coordinar una tarea con agentes;
- **J4** · gobernar el trabajo externo, las políticas del equipo y la revocación de agentes.

Las mismas jornadas las recorre de forma automática la prueba de navegador (`scripts/browser-e2e.test.mjs`) en cada pull request, incluida una página escaneada leída por OCR, una clasificación hecha por el modelo configurado y la cabecera en una pantalla de 320 px. Este recorrido añade el juicio de una persona: si las palabras, el orden y lo que se ve tienen sentido.

La correspondencia entre cada paso, su página y la evidencia automática está en el [recorrido del operador J1–J4](../architecture/web-operator-walkthrough.md) (en inglés).

## Antes de empezar (5 minutos)

1. Arranca la infraestructura local como indica el [runbook de operación local](../runbooks/local-operations.md):

   ```powershell
   docker compose up -d --build --wait postgres minio extractor
   pnpm build
   pnpm akp-operator db migrate
   ```

2. Pon una contraseña a la cuenta de administrador local (la orden la pide dos veces sin mostrarla; mínimo 12 caracteres):

   ```powershell
   pnpm akp-operator user set-password --email admin@localhost
   ```

3. En tres terminales distintas, arranca la API, el worker y la Web:

   ```powershell
   pnpm --filter @akp/api dev
   pnpm --filter @akp/worker dev
   pnpm --filter @akp/web dev
   ```

4. Si quieres ver la clasificación (J1.8), arranca Ollama en local con un modelo de instrucciones (por ejemplo `ollama pull qwen2.5:7b-instruct`). Sin modelo, ese paso se salta.
5. Abre `http://localhost:3000/login` y entra con `admin@localhost` y la contraseña del paso 2.
6. Ten a mano un PDF corto con texto seleccionable (dos o tres páginas bastan) y un PDF o una imagen escaneada (sin capa de texto) con un párrafo legible.

**Qué anotar en todo el recorrido:** para cada paso, «OK» o una frase con lo que viste, lo que esperabas y, si puedes, una captura. Anota también cualquier palabra que no entiendas o que parezca pensada solo para agentes.

## J1 · Subir y leer un documento (15 minutos)

1. Abre el menú con el botón **Menú** (en pantallas estrechas) o desde la barra lateral, y entra en **Procesos → Añadir fuentes** (`/ingest`).
   - Deberías ver el panel «Subir documentos» con la base de conocimiento, dos casillas («Solo modelos locales…», «Sin proveedores de pago») y el botón **Elegir archivos**.
2. Elige la base de conocimiento, pulsa **Elegir archivos** y selecciona tu PDF con texto.
   - La fila del archivo pasa de «Subiendo…» a «En cola de procesamiento» y aparece el enlace **Ver progreso**.
3. Pulsa **Ver progreso** (también está en **Ingestas y trabajos**, `/jobs`). Espera a que el trabajo termine; recarga si hace falta.
   - Deberías ver las etapas del trabajo y, al final, un estado terminado sin errores.
4. Ve a **Fuentes** (`/sources`) y abre tu documento.
   - A la izquierda está el PDF original; a la derecha, «Fragmentos extraídos», cada uno con su tipo y su página («Párrafo · p. 2»). Los fragmentos de un PDF con texto llevan además «región marcada».
5. Pulsa un fragmento con «región marcada».
   - A la izquierda aparece esa página con el pasaje enmarcado en color, y debajo «Resaltado en la página N · …» con la cita.
   - Comprueba que el recuadro cae exactamente sobre el texto del fragmento. **Si cae desplazado o en otra zona, anótalo con una captura**: es el punto principal de esta comprobación.
6. Pulsa **Ver el documento completo en la p. N**. Vuelve el PDF completo, abierto en esa página.
7. Sube ahora el documento escaneado y ábrelo cuando termine.
   - El encabezado del visor nombra el extractor que lo leyó (Tesseract OCR).
   - Sus fragmentos llevan «región marcada»: pulsa uno y comprueba que el recuadro cae sobre la línea reconocida de la imagen.
8. Si el modelo local está disponible, entra en **Administración → Modelos**, asigna un modelo al papel **Clasificador de documentos** del espacio y sube un documento corto que tome una decisión (por ejemplo, un registro de decisión de arquitectura). Cuando el worker esté inactivo clasificará las fuentes pendientes.
   - En la fuente, el panel **Tipo de conocimiento** muestra «Propuesto, pendiente de revisión», cada tipo con su porcentaje («decision 90 %»), el modelo que lo propuso y el pasaje entre comillas.
   - Pulsa **Resaltar el pasaje en la página** cuando aparezca: la página abre con el pasaje enmarcado. Anota si el tipo propuesto te parece razonable para el documento.
9. Con el teclado solamente (Tab, Mayús+Tab, Enter), recorre la lista de fragmentos y selecciona uno. Anota si en algún momento pierdes de vista dónde está el foco.

## J2 · Conocimiento compartido y respuestas citadas (8 minutos)

1. Entra en **Conocimiento → Proponer conocimiento** (`/author`), escribe una regla corta y guárdala. Se guarda como borrador.
2. Envíala a revisión y ábrela en **Revisiones** (`/reviews`).
3. Escribe un motivo y pulsa **Aprobar y publicar**. El estado pasa a aprobado.
4. En **Buscar** (`/search`), busca una palabra de tu regla.
   - La regla publicada aparece como resultado. Si un resultado cita una fuente con posición, el enlace de la cita abre la fuente con ese pasaje resaltado.
5. En **Preguntar** (`/ask`), haz una pregunta que tu regla responda.
   - La respuesta cita la regla; cada cita abre el pasaje exacto. Si la base no sabe la respuesta, debe decirlo en vez de inventarla.
6. Abre **Bases de conocimiento**, entra en tu base y luego en su configuración.
   - Cambia un ajuste (por ejemplo, el peso de las palabras exactas) y usa **Probar antes de guardar** con una pregunta: deberías ver los resultados actuales y los nuevos uno al lado del otro.

## J3 · Tarea coordinada con agentes (5 minutos)

1. En **Inicio**, abre una de las sesiones de trabajo activas.
   - Deberías ver las personas e identidades de agente de la sesión, el trabajo reclamado y de quién es el turno.
2. En «Hallazgos, traspasos y bloqueos», revisa si hay traspasos.
3. Si una revisión dice «Propuesta por un agente», ábrela.
   - Debe indicar qué sesión y qué hallazgos la originaron, con un enlace a la sesión.
4. En **Mis agentes** (`/agents`), comprueba que ves solo tus agentes y sus credenciales.

## J4 · Gobierno, políticas y revocación (7 minutos)

1. En **Administración → Conectores** (`/admin/connectors`), comprueba que cada conector muestra su estado y, si falló, los eventos pendientes, perdidos y reintentados.
2. En **Controles de calidad** (`/admin/assurance`), cambia el estado de un hallazgo.
3. En **Políticas del equipo** (`/admin/team-policies`), elige la base de conocimiento y busca, en «Revisiones», las dos reglas de autoaprobación:
   - «Un agente aprueba propuestas de su propio lado» muestra una advertencia.
   - «Una persona aprueba sus propias propuestas» está en «Permitir (por defecto)» y explica qué pasa antes de denegarla.
   - La primera viene en «Denegar (por defecto)». Cámbiala a **Permitir**, guarda y comprueba que el ajuste actual pasa a «Permitir». Pulsa **Volver al valor por defecto** para dejarla como estaba.
4. En **Equipo** (`/admin/team`), localiza la credencial de un agente en «Credenciales y revocación» y pulsa **Revocar agente**.
   - La fila pasa a `REVOKED`. Cualquier llamada con el token de ese agente a la API responde 401 o 403.
5. Reduce la ventana del navegador al ancho de un teléfono (unos 320 px) y recorre Inicio, Revisiones y Políticas del equipo.
   - La cabecera cabe sin barra de desplazamiento horizontal, y el botón **Menú** abre la navegación.

## Qué entregar al terminar

Una lista con una línea por paso (J1.1 … J4.5): «OK» o la observación, con capturas cuando el problema sea visual (sobre todo J1.5 y J1.7). Añade al final las tres cosas que más te costó entender y si apruebas el producto para su publicación.
