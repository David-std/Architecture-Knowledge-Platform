# Implemented web routes

```text
/                       workspace home (projects/work/reviews/agents/health)
/getting-started        status-backed first-run task guide
/author                 browser recovery + governed Git draft + review submit
/search                 query and context packet inspector
/sources                source registry
/sources/:id            raw/derivative/evidence view
/ingest                 submit and track jobs
/jobs                   durable job status
/jobs/:id               job transition history
/reviews                review inbox
/reviews/:id            diff, sources, impact, validation and approval
/decisions              session-scoped architecture decision workspace
/decisions/:id          alternatives, consultation, objections, selection and promotion
/sessions/:id           object-centric agent session state, claims, captures and handoffs
/work/:id               object-centric work item, source authority, relations and activity
/services/:id           semantic Service page alias backed by the work-object renderer
/knowledge/:id          approved document view
/graph                   typed graph
/code                    map of the repositories: places, classes and impact
/evals                   retrieval and grounding scorecards
/admin/team              scopes, memberships, principals, credential lifecycle and governance overview
/admin/spaces            space and RBAC
/admin/profiles          active/pending KnowledgeProfile governance
/admin/health            jobs, index parity and backups
/admin/audit             scoped audit-event viewer
/admin/ticket-write-back Jira/Linear write intents: approval queue (approve/reject) and outcome history
/login                   token-to-HttpOnly-session exchange
```

Provider capability state is exposed through platform status and the extractor
`/v1/capabilities` endpoint. `/admin/providers` is not claimed as implemented.
