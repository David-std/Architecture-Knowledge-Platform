# Web operator walk-through of J1–J4 (2026-12-09)

The four product journeys are defined in the [execution specification](core-redesign-execution-spec.md). This walk-through maps each one to the operator Web pages that serve it and to the evidence that proves it. "Browser" means the critical browser E2E (`scripts/browser-e2e.test.mjs`), which runs in CI on every pull request; every passing step now saves a screenshot, and step 10 scans thirteen operator pages for WCAG 2.2 AA (axe, serious and critical violations fail the run). Screenshots and `accessibility.json` are in the uploaded CI diagnostics (`reports/ci/browser-e2e`). "API" means an integration test against a real database.

All operator pages read in Spanish, in words a person uses; values that only matter to an agent (context packet ids, hashes, corpus versions) sit under collapsed "Ver identificadores técnicos" sections.

## J1 Ingest and read

| Step                                                                         | Web page                                    | Evidence                                                                                                                                                                                            |
| ---------------------------------------------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Upload a PDF, DOCX, image or Markdown file, optionally local-only or no-paid | Añadir fuentes (`/ingest`)                  | API: `source-upload.integration.test.ts`; Browser: step "J1 upload panel" (knowledge base, both boundary checkboxes and the file button, reached and toggled by keyboard), page scanned for WCAG    |
| Follow extraction and OCR                                                    | Ingestas y trabajos (`/jobs`, `/jobs/{id}`) | API: `document-intelligence.integration.test.ts`; Browser: page scanned                                                                                                                             |
| Read the original next to its fragments, with page locators                  | Fuente (`/sources/{id}`)                    | API: `source-upload.integration.test.ts`; Browser: step "J1 source page" opens a PDF source                                                                                                         |
| See proposed kinds, each label's verified passage and its PDF page           | Fuente, panel de clasificación              | API: `classification-evidence-page.test.ts`, `source-upload.integration.test.ts`; Browser: step "J1 source page" (proposed kind, its passage, and the link "Ver en el original, p. 2" to `#page=2`) |
| Ask and get an answer citing the exact passage                               | Preguntar (`/ask`)                          | API: `answer-route`, raw-file QA development and held-out packs; Browser: page scanned                                                                                                              |

Browser step "J1 uploaded PDF is extracted and its passage highlighted on its page" (2026-12-14) uploads a generated two-page PDF through the panel's file chooser into the stack's raw store (MinIO), drains the worker so the stack's extractor processes it, opens the extracted source, selects the page-2 passage and checks the rendered page: two line boxes at the text's position, a caption quoting the passage, and a button back to the full PDF at that page.

**Gap:** the classification proposal is still read from the seeded J1 source (the E2E runs no classifier model), and OCR of a scanned upload is proven through the extractor tests and the API OCR job, not in the browser. A person's walk-through: [recorrido guiado de la Web](../guides/web-walkthrough-es.md) (Spanish).

## J2 Shared knowledge

| Step                                                           | Web page                                         | Evidence                                                  |
| -------------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------- |
| Propose a rule or decision, saved as a Git draft               | Proponer conocimiento (`/author`)                | Browser: steps 2a (autosave survives a Git failure) and 2 |
| Review and approve it into managed Git                         | Revisiones (`/reviews/{id}`)                     | Browser: step 3                                           |
| A reader without review permission cannot approve              | Revisiones, as a reader                          | Browser: step 4                                           |
| A withdrawn or superseded decision does not reappear active    | Grafo, as-of view                                | Browser: steps 6 and 6b                                   |
| A stale graph or a session on an old revision is shown as such | Grafo; sesión ("Versión del conocimiento usada") | Browser: steps 5a and 1                                   |

## J3 Coordinated task

| Step                                                                         | Web page                                                      | Evidence                                                                                                                                |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| A session with its people and agent identities, work claimed and its turn    | Sesión de trabajo con agentes (`/sessions/{id}`)              | Browser: steps 1 and 7                                                                                                                  |
| Agent A hands off; agent B resumes; the old turn fails                       | Sesión: "Hallazgos, traspasos y bloqueos"                     | Browser: step 7; API: `collaborative-journey.integration.test.ts` (PR #136), `workspace-coordination`                                   |
| The finding becomes a promotion, a person approves, the next session sees it | Revisión (`/reviews/{id}`): "Propuesta por un agente"; Buscar | Browser: step J3 (approved with the keyboard only); API: `collaborative-journey.integration.test.ts` (PR #136), `governed-product-flow` |

The browser walks the promotion and the next session (step J3). A run with two live model-driven agents was measured on 2026-12-09 against a shared-folder workflow (S3.10, recorded on the RAG answer-quality branch). **Remaining gap:** search titles a document without frontmatter `title` with its file name rather than its first heading.

## J4 External work

| Step                                                                     | Web page                                    | Evidence                                                                                                                                   |
| ------------------------------------------------------------------------ | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Tickets from Jira or Linear are references, not knowledge                | Sesión: "Tickets disponibles para vincular" | Browser: page scanned; worker: `provider-source-sync.test.ts`, `external-work-connectors.test.ts`                                          |
| A connector outage is labelled with its pending, lost and retried events | Conectores (`/admin/connectors`)            | Browser: step 8                                                                                                                            |
| A federated peer that times out is shown as partial                      | Inicio                                      | Browser: step 1b                                                                                                                           |
| Quality findings are triaged by a person                                 | Controles de calidad (`/admin/assurance`)   | Browser: step 9                                                                                                                            |
| An operator revokes an agent; its token stops working everywhere         | Equipo (`/admin/team`): "Revocar agente"    | Browser: step "J4 operator revokes an agent in the Web" (session state, claims and search refuse the token); API: `workspace-coordination` |

The team page's revocation section ("Credenciales y revocación") and its button ("Revocar agente") read in Spanish (checked 2026-12-19).

## As of a date

Preguntar and Buscar take a date ("Según lo aprobado al"). The answer or the results then read the approved knowledge as it stood at the end of that day; a note states the date and the revision used, and the cited text is the text of that revision. A date before the first publication says so plainly. Browser: step "search as of a date"; API: `as-of-search.integration.test.ts`.
