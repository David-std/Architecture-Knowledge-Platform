# Recorrido guiado de la Web: J1–J4 (para el responsable del producto)

Este recorrido dura unos 30 minutos. Sirve para que una persona compruebe con sus propios ojos las cuatro jornadas del producto (J1–J4) en la consola Web, y para que anote lo que no funciona o no se entiende. Las mismas jornadas las recorre de forma automática la prueba de navegador (`scripts/browser-e2e.test.mjs`) en cada pull request; este recorrido añade el juicio de una persona: si las palabras, el orden y lo que se ve tienen sentido.

La correspondencia entre cada paso, su página y la evidencia automática está en el [recorrido del operador J1–J4](../architecture/web-operator-walkthrough.md) (en inglés).

## Antes de empezar (5 minutos)

1. Arranca la infraestructura local, como indica el [runbook de operación local](../runbooks/local-operations.md):

   ```powershell
   docker compose up -d --build --wait postgres minio extractor
   pnpm db:migrate
   ```

2. En tres terminales distintas, arranca la API, el worker y la Web:

   ```powershell
   pnpm --filter @akp/api dev
   pnpm --filter @akp/worker dev
   pnpm --filter @akp/web dev
   ```

3. Abre `http://localhost:3000/login` y entra con tu token de administrador (el de `AKP_API_TOKEN`, con permisos `source:write`, `knowledge:review` y `admin` sobre el espacio).
4. Ten a mano un PDF corto con texto seleccionable (dos o tres páginas bastan) y, si quieres probar OCR, una imagen escaneada (PNG o JPEG) con texto.

**Qué anotar en todo el recorrido:** para cada paso, «OK» o una frase con lo que viste, lo que esperabas y, si puedes, una captura. Anota también cualquier palabra que no entiendas o que parezca pensada solo para agentes.

## J1 · Subir y leer un documento (10 minutos)

1. En el menú, entra en **Añadir fuentes** (`/ingest`).
   - Deberías ver el panel «Subir documentos» con la base de conocimiento, dos casillas («Solo modelos locales…», «Sin proveedores de pago») y el botón **Elegir archivos**.
2. Elige la base de conocimiento, pulsa **Elegir archivos** y selecciona tu PDF.
   - La fila del archivo pasa de «Subiendo…» a «En cola de procesamiento» y aparece el enlace **Ver progreso**.
3. Pulsa **Ver progreso** (también está en **Ingestas y trabajos**, `/jobs`). Espera a que el trabajo termine (unos segundos para un PDF pequeño; recarga la página si hace falta).
   - Deberías ver las etapas del trabajo y, al final, un estado terminado sin errores.
4. Ve a **Fuentes** (`/sources`) y abre tu documento.
   - A la izquierda está el PDF original; a la derecha, «Fragmentos extraídos», cada uno con su tipo y su página («Párrafo · p. 2»).
   - Los fragmentos de un PDF con texto llevan además «región marcada».
5. Pulsa un fragmento con «región marcada».
   - A la izquierda aparece esa página con el pasaje enmarcado en color, y debajo el texto «Resaltado en la página N · …» con la cita.
   - Comprueba que el recuadro cae exactamente sobre el texto del fragmento. **Si cae desplazado o en otra zona, anótalo con una captura**: es el punto principal de esta comprobación.
6. Pulsa **Ver el documento completo en la p. N**.
   - Vuelve el PDF completo, abierto en esa página.
7. Pulsa un fragmento sin «región marcada» (por ejemplo, de un documento Word o de texto).
   - El visor solo cambia de página; no hay recuadro. Es lo esperado cuando el extractor no tiene la posición.
8. Si la base tiene un clasificador configurado, mira el panel **Tipo de conocimiento**.
   - Cada tipo propuesto muestra su pasaje entre comillas, **Ver en el original, p. N** y, si hay posición, **Resaltar el pasaje en la página**. Pulsa este último: la página abre con el pasaje enmarcado, y el pasaje aparece en la lista «Pasajes resaltados».
9. Con el teclado solamente (Tab, Mayús+Tab, Enter), recorre la lista de fragmentos y selecciona uno. Anota si en algún momento pierdes de vista dónde está el foco.
10. Opcional: sube la imagen escaneada y repite los pasos 4–5. Cada línea reconocida por OCR debería poder resaltarse sobre la imagen.

## J2 · Conocimiento compartido (5 minutos)

1. Entra en **Proponer conocimiento** (`/author`), escribe una regla corta y guárdala.
   - Deberías ver que se guarda como borrador.
2. Envíala a revisión y ábrela en **Revisiones** (`/reviews`).
3. Escribe un motivo y pulsa **Aprobar y publicar**.
   - El estado pasa a aprobado.
4. En **Buscar** (`/search`), busca una palabra de tu regla.
   - La regla publicada aparece como resultado. Si un resultado cita una fuente con posición, el enlace de la cita abre la fuente con ese pasaje resaltado.

## J3 · Tarea coordinada con agentes (5 minutos)

1. En **Inicio**, abre una de las sesiones de trabajo activas.
   - Deberías ver las personas e identidades de agente de la sesión, el trabajo reclamado y de quién es el turno.
2. En «Hallazgos, traspasos y bloqueos», revisa si hay traspasos.
3. Si una revisión dice «Propuesta por un agente», ábrela.
   - Debe indicar qué sesión y qué hallazgos la originaron, con un enlace a la sesión.

## J4 · Trabajo externo y revocación (5 minutos)

1. En **Conectores** (`/admin/connectors`), comprueba que cada conector muestra su estado y, si falló, los eventos pendientes, perdidos y reintentados.
2. En **Controles de calidad** (`/admin/assurance`), cambia el estado de un hallazgo.
3. En una sesión, crea un proceso de agente (o usa uno existente). Entra en **Equipo** (`/admin/team`) y localiza su credencial en «Token metadata / revocation».
4. Pulsa **Revoke agent**.
   - La fila pasa a `REVOKED`.
   - Si tienes el token de ese agente a mano, cualquier llamada con él a la API (sesión, reclamar trabajo, buscar) responde 401 o 403.
   - Anota que este botón y el título de la sección siguen en inglés.

## Qué entregar al terminar

Una lista con una línea por paso (J1.1 … J4.4): «OK» o la observación, con capturas cuando el problema sea visual (sobre todo J1.5). Añade al final las tres cosas que más te costó entender.
