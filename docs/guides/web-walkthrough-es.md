# Recorrido guiado de la consola Web (para el responsable del producto)

Este recorrido dura unos 40 minutos. Sirve para que una persona compruebe con sus propios ojos las cuatro jornadas del producto en la consola Web y anote lo que no funciona o no se entiende:

- **J1** · subir un documento, leerlo junto a su original y ver qué tipo de conocimiento contiene;
- **J2** · convertirlo en conocimiento compartido revisado y preguntarle con citas;
- **J3** · coordinar una tarea con agentes;
- **J4** · gobernar el trabajo externo, las políticas del equipo y la revocación de agentes.

Las mismas jornadas las recorre de forma automática la prueba de navegador (`scripts/browser-e2e.test.mjs`) en cada pull request, incluida una página escaneada leída por OCR, una clasificación hecha por el modelo configurado y la cabecera en una pantalla de 320 px. Este recorrido añade el juicio de una persona: si las palabras, el orden y lo que se ve tienen sentido.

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

3. Arranca AKP; Ctrl+C lo para:

   ```powershell
   pnpm start
   ```

4. Si quieres ver la clasificación (J1.8), arranca Ollama en local con un modelo de instrucciones (por ejemplo `ollama pull qwen2.5:7b-instruct`). Sin modelo, ese paso se salta.
5. Abre `http://localhost:3000/login` y entra con `admin@localhost` y la contraseña del paso 2.
6. Ten a mano un PDF corto con texto seleccionable (dos o tres páginas bastan) y un PDF o una imagen escaneada (sin capa de texto) con un párrafo legible.

**Cómo está organizada la consola.** La barra lateral reúne lo de cada día: Inicio, Revisiones, Decisiones, Historial, Mis agentes y, bajo «Conocimiento», Bases de conocimiento, Fuentes (con Procesamiento dentro), Relaciones, Código y Escribir. **Añadir fuentes** es el botón **+** de arriba. La administración se abre con el botón de ajustes que está junto a tu cuenta, abajo; «Administrar», arriba, vuelve a lo de cada día. En pantallas estrechas todo está en **Menú**. Los identificadores, versiones y registros no ocupan la página: se abren al lado con los botones «Detalles técnicos», y Escape los cierra.

Lo que puede resultar ambiguo se explica en un **?** junto a ello: pasa el ratón, púlsalo o llega con el tabulador.

**Qué anotar en todo el recorrido:** para cada paso, «OK» o una frase con lo que viste, lo que esperabas y, si puedes, una captura. Anota también cualquier palabra que no entiendas o que parezca pensada solo para agentes.

## J1 · Subir y leer un documento (15 minutos)

1. Pulsa **+** («Añadir fuentes») arriba en la barra lateral (`/ingest`).
   - Deberías ver una zona para soltar archivos, la base de conocimiento, dos casillas («Solo modelos locales…», «Sin proveedores de pago») y el botón **Elegir archivos**.
2. Elige la base de conocimiento, pulsa **Elegir archivos** y selecciona tu PDF con texto.
   - La fila del archivo pasa de «Subiendo…» a «En cola de procesamiento» y aparece el enlace **Ver progreso**.
3. Pulsa **Ver progreso** (también está en **Procesamiento**, `/jobs`). Espera a que el trabajo termine; recarga si hace falta.
   - Deberías ver los pasos y, al final, «La propuesta quedó lista para revisar». No es un fallo ni está atascado: espera a que una persona decida.
4. Ve a **Fuentes** (`/sources`), elige tu documento y pulsa **Leer el original**.
   - A la izquierda está el PDF original; a la derecha, «Fragmentos extraídos», cada uno con su tipo y su página («Párrafo, página 2»). Los fragmentos de un PDF con texto llevan además «región marcada».
5. Pulsa un fragmento con «región marcada».
   - A la izquierda aparece esa página con el pasaje enmarcado en color, y debajo «Resaltado en la página N» con la cita.
   - Comprueba que el recuadro cae exactamente sobre el texto del fragmento. **Si cae desplazado o en otra zona, anótalo con una captura**: es el punto principal de esta comprobación.
6. Pulsa **Ver el documento completo en la página N**. Vuelve el PDF completo, abierto en esa página.
7. Sube ahora el documento escaneado y ábrelo cuando termine.
   - «Cómo se leyó» nombra el lector que lo procesó (RapidOCR).
   - Sus fragmentos llevan «región marcada»: pulsa uno y comprueba que el recuadro cae sobre la línea reconocida de la imagen.
8. Si el modelo local está disponible, entra en **Administrar → Modelos**, asigna un modelo al papel **Clasificador de documentos** del espacio y sube un documento corto que tome una decisión (por ejemplo, un registro de decisión de arquitectura). Cuando el worker esté inactivo clasificará las fuentes pendientes.
   - En la fuente, el panel **Tipo de conocimiento** muestra «Propuesto, pendiente de revisión», cada tipo con su porcentaje («Decisión 90 %»), el modelo que lo propuso y el pasaje entre comillas.
   - Pulsa **Resaltar el pasaje en la página** cuando aparezca: la página abre con el pasaje enmarcado. Anota si el tipo propuesto te parece razonable para el documento.
9. Con el teclado solamente (Tab, Mayús+Tab, Enter), recorre la lista de fragmentos y selecciona uno. Anota si en algún momento pierdes de vista dónde está el foco.

## J2 · Conocimiento compartido y respuestas citadas (8 minutos)

1. Entra en **Escribir** (`/author`), pon un título, elige qué es y escribe una regla corta y guárdala. Se guarda como borrador.
2. Envíala a revisión y ábrela en **Revisiones** (`/reviews`).
   - El texto leído de un original aparece sobre un fondo propio, página a página; lo que añade AKP queda fuera de ese fondo.
3. Escribe un motivo y pulsa **Aprobar y publicar**. El estado pasa a aprobado.
4. Con **Buscar** (arriba en la barra, o Ctrl K), busca una palabra de tu regla.
   - La regla publicada aparece como resultado. Si un resultado cita una fuente con posición, el enlace de la cita abre la fuente con ese pasaje resaltado.
   - Búscala otra vez con una errata: encima de los resultados dice qué corrigió y deja buscar exactamente lo escrito.
5. En **Preguntar** (`/ask`), haz una pregunta que tu regla responda.
   - La respuesta cita la regla; cada cita abre el pasaje exacto. Si la base no sabe la respuesta, debe decirlo en vez de inventarla.
6. Abre **Bases de conocimiento**, entra en tu base y luego en su configuración.
   - Cambia un ajuste (por ejemplo, el peso de las palabras exactas) y usa **Probar antes de guardar** con una pregunta: deberías ver los resultados actuales y los nuevos uno al lado del otro. Un documento revisado no es lo mismo que una respuesta comprobada: la comparación dice cuántos pasajes se comprobaron y qué recibirá un agente si ninguno lo está.

## J3 · Tarea coordinada con agentes (5 minutos)

1. En **Inicio**, abre la sesión que aparece en «En marcha».
   - Primero se lee el último traspaso: lo hecho, lo que falta y las preguntas. Al lado, «Quién tiene qué ahora» y quién participa, con su nombre.
2. Comprueba que las preguntas del traspaso y las que alguien anotó aparte aparecen separadas, y que la página no da ninguna por resuelta si no consta.
3. Si una revisión dice «Propuesta por un agente», ábrela.
   - Debe indicar qué sesión y qué hallazgos la originaron, con un enlace a la sesión.
4. En **Mis agentes** (`/agents`), comprueba que ves solo tus agentes y sus credenciales.
5. En **Historial** (`/history`), mira qué se hizo en la base y por qué. Lo escriben los asistentes al trabajar, y también puedes escribirlo tú; sus decisiones van a revisión, no se aprueban solas.

## J4 · Gobierno, políticas y revocación (7 minutos)

1. En **Administrar → Conexiones** (`/admin/connectors`), conecta GitHub, Linear o Jira con un token siguiendo los pasos de la página, elige qué se lee y comprueba que dice si está al día, qué falla y qué hacer.
2. En **Controles de calidad** (`/admin/assurance`), cambia el estado de un hallazgo.
3. En **Políticas del equipo** (`/admin/team-policies`), busca, en «Revisiones», las dos reglas de autoaprobación:
   - «Un agente aprueba propuestas de su propio lado» muestra una advertencia.
   - «Una persona aprueba sus propias propuestas» está en «Permitir (por defecto)» y explica qué pasa antes de denegarla.
   - La primera viene en «Denegar (por defecto)». Cámbiala a **Permitir**, guarda y comprueba que el ajuste actual pasa a «Permitir». Pulsa **Volver al valor por defecto** para dejarla como estaba.
4. En **Equipo** (`/admin/team`), localiza un agente en «Agentes» y pulsa **Revocar agente**.
   - La pregunta nombra al agente y avisa de que no se puede deshacer. **Cancelar** lo deja activo.
   - Tras **Sí, revocar**, el agente pasa a la línea de los que ya no funcionan. Cualquier llamada con el token de ese agente a la API responde 401 o 403.
5. Reduce la ventana del navegador al ancho de un teléfono (unos 320 px) y recorre Inicio, Revisiones y Políticas del equipo.
   - La cabecera cabe sin barra de desplazamiento horizontal, y el botón **Menú** abre la navegación.

## Qué entregar al terminar

Una lista con una línea por paso (J1.1 … J4.5): «OK» o la observación, con capturas cuando el problema sea visual (sobre todo J1.5 y J1.7). Añade al final las tres cosas que más te costó entender y si apruebas el producto para su publicación.
