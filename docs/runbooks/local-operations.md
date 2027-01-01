# Local operations runbook

## Start infrastructure

```powershell
pnpm install --frozen-lockfile --strict-peer-dependencies
pnpm build
pnpm env:create
docker compose up -d --build --wait postgres minio extractor
pnpm akp-operator db migrate
pnpm akp-operator user set-password --email admin@localhost
pnpm start
```

`pnpm env:create` writes `.env` with secrets of its own; do not commit it.
`AKP_MANAGED_REPO` names the root of the Git repository with the approved
knowledge. Empty, it is a folder of this installation in `.akp`, in your
personal folder, and `node scripts/managed-repository.mjs` says which. It has
to be outside another checkout: a folder inside one is rejected with
`GIT_REPOSITORY_ROOT_INVALID`, because Git would otherwise operate on the
ancestor repository.

`pnpm start` runs the compiled API, worker, console and MCP server. To work on
the code, start each one in its own terminal instead:

```powershell
pnpm --filter @akp/api dev
pnpm --filter @akp/worker dev
pnpm --filter @akp/web dev
```

`/health/liveness` confirms the API process. `/health/readiness` checks required
runtime dependencies. Development infrastructure binds to loopback by default.

## Operator entry point

AKP has two command-line entry points with different authority:

- `pnpm akp ...` is an API client. It uses `AKP_API_URL` and `AKP_API_TOKEN`,
  never reads `DATABASE_URL`, and is subject to the same authentication,
  membership and path scope as Web and MCP. `pnpm boundaries` fails if any
  client module imports `@akp/postgres`, `@akp/vault-importer`,
  `@akp/git-store` or `@akp/object-store` (`cli-client-must-use-api` in
  `dependency-cruiser.cjs`).
  By default a person's API token does not run a governance action: review submission,
  revision and decisions (`akp review <id> --decision`), source submission and upload
  (`akp ingest`), re-indexing and evaluation or benchmark runs (`akp eval`)
  return `403 PERSON_TOKEN_GOVERNANCE_DENIED`. A person runs them in the Web
  console after signing in (a Web session, which an API token cannot open);
  an agent uses its own principal
  (`POST /v1/sessions/{id}/agent-processes`, see the
  [agent integration guide](../guides/agent-integration.md#issue-an-agent-principal)),
  which may read, work in its session and propose. A team can change both
  defaults ([team policies](../guides/agent-integration.md#what-the-team-policy-decides)). Reads
  and other writes with the CLI are unchanged.
- `pnpm akp-operator ...` (`apps/cli/src/operator/`) is the node operator's
  entry point for work that intentionally needs the node's own database or
  filesystem. It acts with the database credential, below API authorization,
  so run it on the node itself.

`akp-operator` requires an explicit `DATABASE_URL` and refuses a database host
other than loopback (`localhost`, `127.0.0.0/8`, `::1`) or a local socket with
`OPERATOR_REMOTE_DATABASE_REFUSED`. Pass `--allow-remote-database` only when the
target is deliberately the node's own database under another name, such as the
`postgres` service inside the Team Node compose network.

| Command                              | Why it needs the database or node filesystem                                      |
| ------------------------------------ | --------------------------------------------------------------------------------- |
| `akp-operator db migrate`            | Applies append-only migrations under an advisory lock; checksums guard edits.     |
| `akp-operator token provision`       | Bootstraps the first API credential, so no API credential exists yet.             |
| `akp-operator user add`              | Adds a person to a space with a role, creating the account when it is new.        |
| `akp-operator user set-password`     | Sets a person's Web console password; no one can sign in before it is set.        |
| `akp-operator user link-oidc`        | Binds an identity provider subject to an existing user for OIDC sign-in.          |
| `akp-operator vault import`          | Reads a vault on the node's filesystem read-only and registers it.                |
| `akp-operator vault status` / `diff` | Looks up import runs by the node's canonical vault path.                          |
| `akp-operator vault grant-access`    | Bootstraps vault membership; an imported vault is otherwise reachable by no one.  |
| `akp-operator reconcile quarantine`  | Appends an audited terminal disposition for a quarantined outbox event.           |
| `akp-operator reconcile ingest`      | Appends an audited terminal disposition for a failed ingest job.                  |
| `akp-operator doctor`                | Reads revision parity, index, outbox, backup and process state across the node.   |
| `akp-operator repository check`      | Inspects the managed Git repository on disk (refs, objects, HEAD, `gc.pid`).      |
| `akp-operator repository maintain`   | Prunes finished drafts and runs gc under the repository's maintenance lock.       |
| `akp-operator repository repair`     | Repairs what an interrupted gc leaves (missing refs directories, stale `gc.pid`). |

Everything else uses the API. `akp vault register` calls `POST /v1/vaults`
(admin, whole-space grant), which grants the registering principal ADMIN access
and writes a `vault.register` audit event; `akp vaults` lists the vaults the
credential can read. The historical source-Markdown recovery
(`pnpm backfill:source-markdown`, below) still runs from `scripts/` because it
reuses the worker's artifact rendering; it is the one remaining direct-database
tool outside this entry point.

## Provision scoped credentials

```powershell
$env:AKP_API_TOKEN = '<private-random-token-at-least-24-characters>'
$env:AKP_API_TOKEN_SCOPES = '{"spaces":[{"spaceId":"00000000-0000-0000-0000-000000000003","pathPrefix":null,"permissions":["knowledge:read","source:read"]}]}'
pnpm akp-operator token provision
```

`AKP_API_TOKEN_SCOPES` must contain explicit space entries. A `pathPrefix` may
be `null` only when the token genuinely needs whole-space access. Evaluation,
administration and rebuild operations that aggregate a full space require a
whole-space grant; do not give `admin` to a path-scoped token.

MCP, CLI and automation use the bearer token. API tokens are for
programmatic access only: they never open a Web session.

## First run: sign in to the Web console

A Web (human) session is created only by interactive sign-in. Before anyone
can use the console, the operator sets a local password for each person:

```powershell
pnpm akp-operator user set-password --email admin@localhost
```

The command prompts twice without echo (or reads the first line of piped
standard input); it never accepts the password as an argument. The password
must have at least 12 characters (a passphrase works well), must not be a
common password and must not contain the e-mail name. Setting a password
revokes that person's open Web sessions and clears a sign-in lockout, so the
same command is the recovery path for a forgotten password or a locked
account. The seeded local administrator is `admin@localhost`.

Open `/login`, enter the e-mail and password, and the API opens an opaque
HttpOnly, `SameSite=Strict` session (`Secure` over HTTPS or with
`AKP_COOKIE_SECURE=true`) with a paired CSRF token for writes. Signing in
again replaces the browser's previous session. A session ends after
`AKP_WEB_SESSION_IDLE_MINUTES` without use (default 30) or
`AKP_WEB_SESSION_ABSOLUTE_MINUTES` after sign-in (default 480, at most 720).
The session carries the person's memberships at sign-in and is re-intersected
with current memberships on every request, so a revoked or narrowed membership
takes effect at once; a newly granted one after the next sign-in.

Five failed attempts for one e-mail lock it for 30 seconds, doubling with each
further failure up to 15 minutes; twenty failures from one client address lock
that address the same way. An unknown e-mail is answered and throttled exactly
like a wrong password. The Web console forwards the client address in
`X-Forwarded-For`; the API trusts it only from `AKP_TRUST_PROXY` peers
(loopback by default). Every attempt is recorded in `authentication_events`
and a successful sign-in also as the audit event `web_session.create`.

Teams can add OIDC sign-in; see the
[enterprise deployment guide](../guides/enterprise-deployment.md#web-sign-in).

## Import and inspect a vault

The operator supplies the vault path. No personal corpus or workstation path is
a platform default.

```powershell
$env:AKP_VAULT_PATH = 'D:\Knowledge\my-vault'

pnpm akp-operator vault import `
  --vault-path $env:AKP_VAULT_PATH `
  --space-id <space-uuid> `
  --read-only `
  --report-dir reports\migration

pnpm akp-operator vault status `
  --vault-path $env:AKP_VAULT_PATH
```

On other platforms use the equivalent `<path-to-your-vault>`. Import is
read-only. Treat import counts and warnings as observations about that corpus,
not product invariants, and never invent targets for unresolved links.

## Submit and monitor a source

Submitted paths must be under an `AKP_INGEST_ROOTS` entry. The API creates a
durable job; raw bytes are stored content-addressed and extraction verifies the
immutable source hash before derived work continues.

Use `GET /v1/ingest/:id` or the `/jobs/:id` operator page to inspect state,
attempts, retry/lease data, provider correlation and failures. Retry or cancel
through supported APIs rather than editing job tables directly.

Inspect extractor/provider capability truth at runtime:

```powershell
Invoke-RestMethod http://127.0.0.1:8090/v1/capabilities
```

Provider availability is configuration-dependent. Deterministic parsing remains
a fallback; optional structured/OCR/multimedia providers must report explicit
availability or degradation rather than fabricated results.

Every ingest stage runs under a timeout: 15 minutes for `RECEIVED` (raw
capture), 30 minutes for `NORMALIZING` (extraction) and `ANALYZING`
(compilation), 10 minutes for `PLANNED` and `DRAFTED`, 5 minutes for `HASHED`
and `VALIDATING`, 1 minute for `STORED`. `AKP_INGEST_STAGE_TIMEOUT_MS` replaces
all of them with one value. The worker renews a job's lease only while its stage
is within that timeout, and never past the stage deadline plus 30 seconds. A
stage that exceeds it fails the attempt with `STAGE_TIMEOUT` (its extractor
request is cancelled and its Git processes are killed) and is retried until
`max_attempts`. Every Git process AKP starts is killed after
`AKP_GIT_COMMAND_TIMEOUT_MS` (default 120000). A job that meets repository
maintenance (`REPOSITORY_MAINTENANCE_IN_PROGRESS`) or a busy or damaged managed
repository is released for a later attempt without spending one. A job whose
worker stopped in the middle of it, as when a file uses all its memory, spends
one, and ends as `WORKER_STOPPED` when none is left.

## Search and build bounded context

```powershell
$env:AKP_API_URL = 'http://127.0.0.1:8080'
pnpm akp search 'exact identifier or knowledge question'
pnpm akp context 'question that needs evidence and policy context'
```

Inspect requested/effective channels, degradation warnings, packet revision,
selection reasons, citations, conflicts and gaps. Follow continuation handles
rather than loading an entire vault. A missing semantic/optional provider should
degrade explicitly while permitted deterministic channels continue.

The lexical channel ranks authorized units with BM25 (selection reason
`lexical:bm25-unit-terms`), so a question only needs to share some words with a
passage; matches of every query word and claim assertions keep their rank ahead
of it. Set `AKP_LEXICAL_BM25_ENABLED=false` to fall back to whole-query lexical
matching by default; a single request can choose either with `lexicalRanking`
(`BM25` or `ALL_TERMS`) on `/v1/search`, `/v1/answer` and the `akp_search` MCP
tool.

Query embedding models are loaded once per process and reused across requests,
and the API loads the active embedding model and the optional cross-encoder in
the background when it starts (`AKP_MODEL_WARMUP=false` turns this off; tests
skip it). Without it the first query pays the model load.

### Source-cited answers

`POST /v1/answer` returns statements that each cite one of the top-ranked
authorized passages, bound to exact UTF-16 spans of the current approved
revision, or an explicit abstention. The Writer receives the top-ranked
passages plus the sections of the leading document (the whole document when it
fits in about 16,000 characters, marked complete), each labelled with its source
path; if it abstains on that mixed context it is asked once more with the
leading document alone. By default its Writer is the assistant of whoever
asks, and an administrator can choose another for a space in Administración →
Modelos. A server can also set the one used by default, a local Ollama model
pinned by digest or a hosted Anthropic model, or turn answers off with
`AKP_ANSWER_ENABLED=false`:

```powershell
# Local Writer:
$env:AKP_ANSWER_WRITER_PROVIDER = 'ollama'
$env:AKP_ANSWER_WRITER_MODEL = 'qwen2.5:7b-instruct'
$env:AKP_ANSWER_WRITER_DIGEST = '<sha256 digest reported by ollama list>'
$env:AKP_ANSWER_WRITER_BASE_URL = 'http://127.0.0.1:11439'  # optional private instance
$env:AKP_ANSWER_WRITER_TIMEOUT_MS = '120000'  # optional; default 240000, which includes loading the model
$env:AKP_ANSWER_PROMPT_GUIDANCE = 'BASELINE'  # optional; SOURCE_ATOMIC_V2 answers reworded or cross-lingual questions
$env:AKP_ANSWER_EXPANDED_DOCUMENTS = '1'  # optional, 1-8; >1 also expands the next retrieved documents (unmeasured)
$env:AKP_ANSWER_CONTEXT_CHARS = '16000'  # optional, 4000-48000; character budget shared by expanded documents
# Hosted Writer (sends the retrieved passage text to Anthropic):
$env:AKP_ANSWER_WRITER_PROVIDER = 'anthropic'
$env:AKP_ANSWER_WRITER_MODEL = '<Anthropic model id>'
# Credentials: ANTHROPIC_API_KEY, or an `ant auth login` profile.
```

Reordering of the first passages with a larger model is on in `.env.example`
([what it adds](../quality.md#reordering-with-a-larger-model)):

```powershell
$env:AKP_BGE_RERANK_ENABLED = 'true'
# From 1 to 100. Each one adds time.
$env:AKP_BGE_RERANK_MAX_CANDIDATES = '30'
```

With the containers of `docker-compose.team-node.yml`, Ollama runs outside of
them. Say where in `.env`, and choose the model in the console as usual:

```dotenv
AKP_OLLAMA_FORWARD=host.docker.internal:11434
```

On Linux, Ollama has to listen on the address of Docker too
(`OLLAMA_HOST=172.17.0.1`). Name only a machine whose operator may read the
documents: AKP takes what answers there for a local model.

These variables set the deployment defaults. Teams adjust them in the console
without restarting the API:

- **Administración → Modelos** chooses, per space, which provider and model
  writes answers (`PUT /v1/spaces/{spaceId}/model-roles/ANSWER_WRITER`). A
  local model is limited to loopback Ollama on 11434 or 11439 and pinned by
  digest; a hosted model names the server variable that holds its key
  (`ANTHROPIC_API_KEY` or `AKP_*_API_KEY`), never the key itself. **Verificar**
  checks the installed digest or that the variable is set, without sending
  knowledge. If the variable is missing, answers in that space return 503
  `ANSWER_WRITER_UNAVAILABLE` rather than falling back to another provider.
- **Bases de conocimiento → Configuración** holds every setting of one base in
  pipeline order: embedding model, query translation, lexical ranking, fusion
  and channel weights (with `hybrid.adaptiveAlpha` and
  `hybrid.documentLengthPrior`), reranker, Evidence Reader, answer passages,
  expanded documents, focused retry, source trust and the agent floor
  (`PUT /v1/vaults/{vaultId}/retrieval-settings`). Search, Context and Answer
  apply them alike, and Search and Context report the fusion they ran with
  (with `alpha` when per-question weights applied). Values a request sets
  still win, except that an agent can never go below the agent floor.
  - The profiles **Equilibrado**, **Máxima precisión** and **Rápido** fill the
    fields; every field stays editable and the page says **Personalizado**
    when the values differ. They show their measured time, or
    "Sin medir".
  - **Probar antes de guardar** runs one question with the stored and the
    edited values (`settingsTest` on `POST /v1/search`) and shows order,
    movement, admitted passages, models and time. Nothing is stored. It needs
    the same rights as saving, and keeps the stored access, residency,
    endpoint and agent rules. A new embedding model is not part of the test.
  - The same page assigns the space's model to each task and lists what stays
    with the deployment, and why: loading the embedding, reranker, translation
    and visual models; evidence admission, its time limit and quote
    confirmation; enabling written answers; the per-document unit cap.

**Source screening.** Assigning a model to **Revisor de fuentes** on the
Modelos page turns on advisory screening for that space. The worker screens new
or changed documents on idle ticks (`AKP_SOURCE_ANALYSIS_INTERVAL_MS`, default
30000, at least 5000), five per space per pass. A changed document or screener
is screened again, and failed attempts are retried after an hour. Results are
listed per base under **Seguridad**, where a reviewer can record that a flagged
document is not an attempt. Answers cite flagged documents with a warning, or
leave them out when the base sets **Documentos marcados → Dejarlos fuera**. A
local 7B screener misses more than half of the attempts
([threat model](../security/threat-model.md)),
so prefer a hosted screener where the space's model residency allows it.

Both changes need unrestricted admin on the space or base and are audited
(`space.model_role.update`, `space.model_role.reset`,
`vault.retrieval_settings.update`). Agent principals can read them, not change
them. A base can use its own local embedding model; saving one asks for a
re-index, and the current index serves until the new one is complete. The
reranker and the extractor are loaded by the deployment.

The Search answerability gate is not an evidence veto for this route; citation
binding and post-inference reauthorization are. The hosted Writer is validated
by the same Writer contract as the local one; refusals and truncations return
503 without answer text. Treat any status other than `ANSWERED` as no answer.

## Add sources from the browser

**Añadir fuentes** (`/ingest`, or the button on a knowledge base) uploads
files straight from the browser. Accepted types: PDF, Word, PowerPoint,
Excel, EPUB, PNG, JPEG, WebP, TIFF, MP3, WAV, Markdown, plain text, CSV and HTML.
The API refuses a file whose content does not match its extension.
`POST /v1/ingest/upload` stores the bytes in the raw object store under their
SHA-256 and queues the same ingest job as a captured local file, so
extraction, OCR or transcription, compilation and human review are
unchanged. Uploads need `source:write` on the whole vault, the full
`AKP_RAW_*` configuration on the API, and stay below `AKP_UPLOAD_MAX_BYTES`
(default 50 MiB, at most 512 MiB). Capture larger files below an
`AKP_INGEST_ROOTS` directory and use the server-path form instead.

Each source page shows the original next to the fragments extracted from it.
Selecting a fragment moves a PDF to its page. `GET /v1/sources/{id}/original`
serves only PDF and raster images inline; every other type is a download
under a sandboxing content policy.

## Document classification

Assigning a model to **Clasificador de documentos** on the Modelos page makes
the worker propose the knowledge kinds of every ingested source. The kinds
come from the active profile of the source's vault: several kinds, or none.
Proposals run in the same idle pass as source screening
(`AKP_SOURCE_ANALYSIS_INTERVAL_MS`). Each source page shows the proposal with
its confidences, and a reviewer confirms or corrects it; the decision is
audited and never changes the document's trust. A worker started in drain mode
(`AKP_WORKER_DRAIN=true`) never reaches an idle tick; set
`AKP_SOURCE_ANALYSIS_RUN_ONCE=true` to run one screening and classification
pass after the drain, for example in a scripted import. Profiles may describe each
kind in one line (`knowledgeKinds.<kind>.description`), which the classifier
sees.

Each proposed kind shows the passage of the document that supports it. The
worker keeps a passage only when it is found verbatim in the extracted text,
so a reviewer can trust that the quoted words are the source's own.

A source's own data policy binds the classifier. A source ingested with
`modelResidency: LOCAL_ONLY` (or `documentIntelligence.privacyPolicy:
LOCAL_ONLY`), with `ORG_APPROVED`, or with `documentIntelligence.costPolicy:
NO_PAID` is never sent to a hosted classifier, and a profile may require a
local one with a `DOCUMENT_CLASSIFIER` entry in `modelRoleConstraints`. Such
sources show **No enviado al clasificador** with the reason; assign a local
model to classify them. Compare options with
`tsx scripts/document-classification-benchmark.ts` on
`evals/generic/document-classification`.

## Rebuild derived projections

Re-indexing is a governance action, so it runs in a Web session, not with
an API token unless the team policy allows it (`PERSON_TOKEN_GOVERNANCE_DENIED`), and an API token cannot open
a Web session. Use the console's rebuild action, or sign in as the admin person
with their password, as the console does, and use the session and CSRF tokens:

```powershell
$spaceId = '00000000-0000-0000-0000-000000000003'
$credential = Get-Credential -Message 'AKP Web console sign-in'
$signIn = @{
  email = $credential.UserName
  password = $credential.GetNetworkCredential().Password
} | ConvertTo-Json
$login = Invoke-WebRequest -Method Post -ContentType application/json -Body $signIn `
  -Uri "$env:AKP_API_URL/v1/auth/sign-in/password"
$session = ([regex]'akp_session=([^;]+)').Match($login.Headers['Set-Cookie'] -join ';').Groups[1].Value
$headers = @{
  Authorization = "Bearer $session"
  'X-CSRF-Token' = ($login.Content | ConvertFrom-Json).csrfToken
  'Idempotency-Key' = "runbook-reindex-$([guid]::NewGuid())"
}
$body = @{
  spaceId = $spaceId
  confirm = 'REBUILD_DERIVED_PROJECTIONS'
  reimportVault = $false
} | ConvertTo-Json
Invoke-RestMethod -Method Post -ContentType application/json -Body $body `
  -Headers $headers -Uri "$env:AKP_API_URL/v1/reindex"
```

Use an admin token with `pathPrefix: null` for the target space. Revoke the
session afterwards with `POST /v1/auth/session/revoke` (same headers). Rebuild is an
explicit repair operation; normal publication and rollback use durable
incremental projection events. Inspect revision parity through the index/health
surfaces after completion.

## Review and publication recovery

Generated/provider output is candidate material only. Inspect evidence,
compilation candidates, contradictions, probes and diff before approval. Direct
model publication is forbidden.

If publication is interrupted between Git and PostgreSQL, use the supported
review reconciliation operation. Do not manually guess or rewrite an ambiguous
main revision. Recovery is idempotent and fails closed when attribution is not
safe.

## Managed repository maintenance and repair

Each draft is only a `draft/<id>` branch. Its commits are written with Git
plumbing (a private temporary index, blobs written into the object store and a
compare-and-swap ref update), so a pending draft keeps no worktree and the cost
of drafting and publishing stays flat however many reviews are pending
(`pnpm benchmark:draft-scale -- --drafts 2000` measures it). Publishing,
rejecting or revising a review removes its branch, and so does a job that fails
for good after drafting.

Earlier versions kept one linked worktree per draft under
`<AKP_MANAGED_REPO>-drafts/`, which made every Git operation slower as pending
drafts accumulated. Those drafts keep working (publication reads the branch),
and `repository maintain` migrates them: it removes a legacy draft worktree only
when its branch is exactly its HEAD and `git status` shows nothing uncommitted
or untracked, keeps the branch, and reports any worktree it kept
(`legacyWorktreesKept`, with the reason such as `UNCOMMITTED_CHANGES`). Run it
once after upgrading, repeating while `legacyWorktreesRemaining` is above zero.

AKP never lets Git run gc or maintenance automatically in the managed
repository: it writes `gc.auto=0` and `maintenance.auto=false` into the
repository when it creates or opens it, and passes `-c gc.auto=0 -c
maintenance.auto=false` on every Git command. An automatic gc started in the
middle of an ingestion with thousands of drafts can hold Git's locks for a long
time and, interrupted, leave the repository without its `refs` directory.

Run housekeeping explicitly instead:

```powershell
pnpm akp-operator repository check
pnpm akp-operator repository maintain --prune-limit 500
```

`maintain` takes the repository's maintenance lock: it refuses with
`REPOSITORY_BUSY_DRAFTS` while a draft is being created, written or removed, and
with `REPOSITORY_BUSY_PUBLICATION` while a publication, rollback or backup holds
the publication lock. While it runs, workers defer drafts without spending an
attempt, API proposals wait up to 30 seconds, and approvals return
`PUBLICATION_LOCKED`. It first migrates at most `--prune-limit` legacy draft
worktrees as described above, then removes at most `--prune-limit` draft
branches that no pending, changes-requested or publishing review and no
in-flight ingest job still needs, then runs `git gc` in the foreground (killed
after `--gc-timeout-ms`, default 30 minutes) and checks the repository again.

Schedule it when ingestion is quiet: nightly (for example a Windows Task
Scheduler task or a cron entry running `pnpm akp-operator repository maintain`
on the node), and after any ingestion of more than about a thousand documents.
A run that reports `draftsRemaining` above zero can simply be repeated.

### Damaged repository

The worker checks the managed repository before it claims work. When the
repository is damaged it exits with code 1 and a JSON line such as
`{"level":"error","code":"MANAGED_REPOSITORY_DAMAGED","problems":["REFS_DIRECTORY_MISSING"]}`
instead of failing every job; a damage found during a stage releases the job
without spending an attempt and stops the worker the same way. Approvals answer
503 `MANAGED_REPOSITORY_DAMAGED` (or `MANAGED_REPOSITORY_BUSY` while a gc runs)
before the review is claimed, so the review stays pending rather than entering
publication recovery.

| Problem                        | Meaning                                               |
| ------------------------------ | ----------------------------------------------------- |
| `REFS_DIRECTORY_MISSING`       | `.git/refs` is gone; Git no longer sees a repository. |
| `REFS_HEADS_DIRECTORY_MISSING` | `.git/refs/heads` is gone.                            |
| `REFS_TAGS_DIRECTORY_MISSING`  | `.git/refs/tags` is gone.                             |
| `STALE_GC_PID`                 | A gc left `.git/gc.pid` and its process is gone.      |
| `GC_IN_PROGRESS`               | A gc is running now (`MANAGED_REPOSITORY_BUSY`).      |
| `HEAD_MISSING`                 | `.git/HEAD` is gone: restore from backup.             |
| `OBJECTS_DIRECTORY_MISSING`    | `.git/objects` is gone: restore from backup.          |
| `GIT_DIRECTORY_MISSING`        | `.git` is missing or unreadable: restore from backup. |

To repair what an interrupted gc leaves, stop the workers and run:

```powershell
pnpm akp-operator repository check
pnpm akp-operator repository repair
pnpm akp-operator repository check
```

`repair` recreates the empty `.git/refs/heads` and `.git/refs/tags` directories
and removes a `gc.pid` whose process is gone, then verifies that `main`
resolves. Branches survive because gc had already packed them into
`.git/packed-refs`. It refuses any other problem, and a running gc: wait for the
gc, or restore the managed repository from the last backup (see below). The
manual equivalent is to create `.git\refs\heads` and `.git\refs\tags`, delete
`.git\gc.pid` and run `git -C $env:AKP_MANAGED_REPO config gc.auto 0`. Then
restart the workers; jobs deferred by the damage resume with their attempts
intact. Reviews that already entered `PUBLICATION_RECOVERY_REQUIRED` follow the
review reconciliation above.

## Schema, lint, Error Book and audit

```powershell
pnpm akp schema dry-run --space-id <space-uuid> --vault-id <vault-uuid> --file candidate-profile.json
pnpm akp lint run --trigger MANUAL
```

Schema dry-run checks a complete candidate KnowledgeProfile file against the
vault corpus (`akp profile dry-run` is the same command). It records an
inactive profile revision and its validation evidence and leaves the corpus
unchanged; activation is a separate reviewed step. Error Book entries can become regression evals;
audit views remain scope-controlled. Resolve recurring failures only after
verification evidence exists.

## Provider usage record

Record which optional providers this deployment configures and uses. With the stack running and an admin token:

```powershell
$env:AKP_OPERATOR_TOKEN = "<admin token>"
node scripts/report-deployment-provider-usage.mjs --env-file .env --extractor-url http://127.0.0.1:8090 --api-url http://127.0.0.1:8080
```

The report lands in `reports/local/deployment-provider-usage.{json,md}` (ignored by Git) and holds names, counts and local/remote endpoint classes only. API counters reset when the API restarts; extraction counts come from the job history. See [provider activation](../architecture/provider-activation.md).

## Team node

A team shares one node: one API, one worker and one Web console over one
database, object store and managed repository. Every person and agent reaches
it over HTTP or MCP; nobody runs a second writable copy of the database or the
indexes. The node claims its database under a stable identity, and a second
node with another identity refuses to start against it
(`CONTEXT_FABRIC_NODE_CONFLICT`); a replica of the same node may serve.

Start the node from a checkout on the host that will serve it:

```powershell
$env:AKP_CONTEXT_FABRIC_NODE_ID = 'team-node-1'
$env:AKP_RAW_SECRET_KEY = '<private random secret>'
$env:AKP_EXTRACTOR_TOKEN = '<private random token>'
docker compose -f docker-compose.yml -f docker-compose.team-node.yml up -d --build --wait api worker web
```

The `migrate` service applies migrations once before the API and worker
start. `AKP_API_PORT` and `AKP_WEB_PORT` choose the published ports (8080
and 3000 by default, bound to `127.0.0.1`; put a TLS reverse proxy in front
for other machines). Operator commands run inside the node:

```powershell
$node = @('compose', '-f', 'docker-compose.yml', '-f', 'docker-compose.team-node.yml', 'exec', '-T', 'api',
          'node_modules/.bin/tsx', 'apps/cli/src/operator/main.ts', '--allow-remote-database')
docker @node user add --email ana@example.org --name 'Ana' --space-id <space> --role ARCHITECT
docker @node vault grant-access --user-id <ana user id> --vault-id <vault> --role ARCHITECT
docker @node user set-password --email ana@example.org   # prompts without echo
```

Repeat for each person. `user add` creates the account when the e-mail is
new and records the space role; vault access is a separate grant, and the
person cannot sign in until a password is set (or OIDC is configured). Roles:
`VIEWER` reads; `CONTRIBUTOR` also adds sources and proposes; `CURATOR` also
looks after what is already there (`knowledge:curate`: triage quality findings,
confirm a source's kinds, retire a source); `REVIEWER` reads, curates and
decides reviews; `ARCHITECT` proposes, curates and reviews; `ADMIN` also
administers the space.

Each person then signs in to the console and issues their own agent under
**Mis agentes** (or `POST /v1/sessions/{id}/agent-processes`). An agent can
do no more than its owner, is listed with its owner, and is revoked when its
owner leaves the vault. Agents of different members coordinate in a shared
session: one claims a task, records findings and hands the claim to another
member's agent, whose inbox shows it with a new fencing token, so the first
agent can no longer write to it. Proposals go to review, and a person
approves them in the console.

Check a running node with:

```powershell
$env:AKP_API_URL = 'http://127.0.0.1:8080'
$env:AKP_API_TOKEN = '<a token with knowledge:read>'
node scripts/verify-team-node.mjs
```

It checks readiness of every dependency, the `TEAM_NODE` mode, the node's
claim on its database, that a vault can be pinned for a work session and the
Web console. The token's owner needs a vault grant like anyone else
(`vault grant-access`), since an imported vault is reachable by no one until
it is granted. Back up a team node as described
below, with the database and the managed repository taken from the node's
volumes.

## Update

With AKP stopped:

```powershell
pnpm akp:update
```

It makes a backup and says how to go back to it, downloads the newest version
of the branch, adds to `.env` the settings that are new without touching the
others, compiles, moves the approved knowledge if an earlier version kept it
in the temporary folder, and updates the services and the database. It stops at
the first thing that fails; run it again once that is solved. The backup needs
PowerShell 7: `--without-backup` skips it when you have made one another way.
A public node has its own: `sh ops/public/node.sh update`.

## Backup and restore

```powershell
& .\scripts\backup.ps1 -OutputDirectory backups\2026-12-25
& .\scripts\verify-restore.ps1 -BackupDirectory backups\2026-12-25
```

The backup holds the database, the original files and the approved knowledge.
`verify-restore.ps1` restores it in resources of its own, checks it and leaves
nothing behind.

To put one back, stop AKP, leave the services running and:

```powershell
pnpm restore backups\2026-12-25 --replace
```

Without `--replace` it only restores into an empty installation. It checks
every file before changing anything, and keeps the approved knowledge there was
in a folder beside it. On another computer, copy `.env` too: without its
`AKP_CREDENTIALS_KEY`, connected tools need their tokens again.

`verify-managed-git-restore.ps1` is a check of continuous integration: it
imports into the database it is given, so do not run it on a real one.

The v4 backup set contains PostgreSQL, MinIO data and a managed Git bundle when
configured, plus explicitly non-secret configuration metadata. Its manifest
declares the durable enterprise state covered by the PostgreSQL dump: profile
revisions/bindings, workspace pins/claims/events and promotion/review state,
temporal facts/support sets, graph revision catalog, assurance findings,
connector registrations/checkpoints/events and federation peer configuration.
Federation credentials and model-provider secrets are never copied into
configuration metadata; peer rows retain only credential references.

Restore verification uses isolated resources, checks every declared durable
table, validates migration parity, restores the Git bundle into a new repository
and proves that searchable derived state can be rebuilt. Vector, graph,
community and context-packet projections are rebuildable rather than canonical;
after a real restore run `REBUILD_DERIVED_PROJECTIONS`, then use
`pnpm akp-operator doctor --format human` to verify revision parity, index health,
connectors, federation peers and backup recency before normal traffic resumes.

### What a restore rebuilds, and from what

A restore never needs a second writer kept alive for compatibility: every
derived projection is rebuilt by the same code that maintains it day to day.

| State                                                                                                                                                                                                            | Authority                            | After a restore                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Managed knowledge                                                                                                                                                                                                | Git bundle                           | Restored from the bundle; each managed document's `content_hash` must equal its file at the bundle's HEAD.                                                                                               |
| Imported vault documents                                                                                                                                                                                         | The operator's read-only vault files | Re-import with `reimportVault: true` on `POST /v1/reindex` (or `akp-operator vault import`).                                                                                                             |
| Work state: reviews, sources and artifacts, workspace sessions, claims and handoffs, connector registrations, events, objects and tombstones, checkpoints, classifications and screenings (including `WITHHELD`) | PostgreSQL dump                      | Restored as-is; the rebuild writes none of it.                                                                                                                                                           |
| Raw source bytes                                                                                                                                                                                                 | MinIO archive                        | Restored as-is.                                                                                                                                                                                          |
| Knowledge units (superseded editions, source attribution), relations, lexical and BM25 columns, the index marker, vector generations, entity graph, entity themes, context packets                               | Derived                              | `REBUILD_DERIVED_PROJECTIONS`. Source attribution comes from the frontmatter artifact, else from the published review that changed only that document, so it survives even when every unit row was lost. |

A rebuild advances the vault's index revisions, so workspace sessions pinned
before it must be refreshed (`akp session refresh`) before a handoff or promotion (the API
answers `CONTEXT_REVISION_CHANGED` until they do).

`packages/vault-importer/test/projection-restore-rebuild.integration.test.ts`
seeds an imported and a managed vault with work state, deletes every derived
projection, rebuilds as above and asserts the same units, relations, vectors,
index marker and communities, and unchanged work state.

## Open an imported vault in Obsidian

Choose **Open folder as vault** and select the same operator-provided
`<path-to-your-vault>`. Platform import remains read-only. Do not copy runtime
indexes, jobs, secrets or raw object storage into that folder.

## Repository gate before review or release

```powershell
pnpm install --frozen-lockfile --strict-peer-dependencies
pnpm audit --audit-level high
pnpm format:check
pnpm security:secrets
pnpm contracts:validate
pnpm docs:validate
pnpm hygiene:validate
pnpm check
pnpm build
pnpm test:integration
pnpm verify:runtime
pnpm test:mcp

Push-Location apps/extractor
uv sync --locked
uv run --locked ruff check --no-cache .
uv run --locked mypy app
uv run --locked pytest -p no:cacheprovider
Pop-Location

docker compose config --quiet
git diff --check
```

Broad retrieval/document/agent/load comparisons are release validation evidence,
not a reason to weaken focused correctness gates.

## Docling on CPU

Use the locked CPU profile on hosts without a GPU:

```powershell
cd apps/extractor
uv sync --locked --extra docling-cpu
uv run --locked --extra docling-cpu python -c "import torch; print(torch.__version__); assert torch.version.cuda is None"
```

Select `docling-cpu` on every `uv run` that needs this environment. It installs the optional Docling provider and pins the same Torch, TorchVision and Docling Core versions as the existing provider lock, with CPU wheels on Linux and Windows. The [explicit PyTorch index](https://docs.astral.sh/uv/guides/integration/pytorch/#configuring-accelerators-with-optional-dependencies) is scoped to those packages. Provider selection remains an explicit extractor configuration decision.

The CPU profile conflicts with the plain `docling` extra to prevent mixing incompatible accelerator sources. `docling-cpu` is the documented Docling profile: CI and the document-intelligence benchmark select it and assert `torch.version.cuda is None` before extraction. Do not use the plain `docling` extra for a distributed image, a shared environment or benchmark evidence: on Linux it installs PyTorch from PyPI, which pulls NVIDIA's proprietary CUDA libraries (see the [third-party license audit](../architecture/third-party-license-audit.md)). It remains only for an operator's own GPU host, where that operator accepts NVIDIA's terms. The base installation still excludes heavyweight providers.

### Model downloads

Docling and the visual channel download model weights on first use; AKP requests each one at a fixed revision so that a rebuild fetches the same files the license audit recorded:

- Docling's layout model `docling-project/docling-layout-heron` is pinned by the extractor (`DOCLING_LAYOUT_REVISION` in `apps/extractor/app/adapters/optional.py`) for PDF and image conversion. If a Docling upgrade changes its default layout repository, conversion fails closed with `DOCLING_LAYOUT_MODEL_UNPINNED` until the new model is audited and pinned.
- RapidOCR, which reads scanned pages, brings its models inside the locked `rapidocr` package and downloads nothing. Docling uses the same package and may ask it for other files of that release, each with a SHA-256.
- TableFormer comes from `docling-project/docling-models` at the tag the locked Docling release requests.
- The visual encoder defaults to `google/siglip2-base-patch16-224` at commit `75de2d55ec2d0b4efc50b3e9ad70dba96a7b2fa2`. `AKP_VISUAL_MODEL_REVISION` overrides it; another `AKP_VISUAL_MODEL` has no default commit, so set its revision explicitly.

### Reading scanned pages

Each page of a PDF is read on its own: by its text, or by recognition when it has none or its text is broken ([ADR 0010](../adr/0010-reading-pages-one-by-one.md)). The settings, of the extractor unless it says another:

| Setting                   | Default                           | Effect                                                                                                                                                               |
| ------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AKP_OCR_ENGINE`          | `rapidocr`                        | `tesseract` reads with Tesseract instead. It is also used where RapidOCR is not installed.                                                                           |
| `AKP_OCR_WORKERS`         | one per processor, 4 at most      | Pages read at the same time. Each one takes a processor and about 700 MB.                                                                                            |
| `AKP_MODEL_THREADS`       | half of the processors, 4 at most | Of the extractor, the API and the worker: processors that each local model (images, vectors, reader of passages, reordering) takes at a time.                        |
| `AKP_OCR_NOTES_DIR`       | the temporary folder              | Where the pages already read are kept until the document ends, so that a long one goes on where it was. They are deleted at the end, or after two days.              |
| `AKP_PAGE_READINGS_MAX`   | 60                                | Of the worker: pages of a document, the worst first, and last those with a drawing, that the model of the "Image reader" task looks at. 0 turns the second look off. |
| `AKP_VISUAL_MATCH_MARGIN` | 0.065                             | Of the API: how much more than a plain page of words an image has to look like the question. Higher shows fewer pictures.                                            |
| `AKP_EXTRACTOR_EXTRAS`    | `visual`                          | What the extractor image is built with. Empty leaves out the search by image; then also set `AKP_VISUAL_ENABLED=false`.                                              |

The first start of the image downloads the visual encoder (about 1.5 GB) to the volume `akp_extractor_models`. Meanwhile documents are read and searched by their words, and `VISUAL_MODEL_LOADING` says that the images are not ready. The worker tries again those of a document that failed, after 2 minutes, 10, an hour and six.

A source that was read badly, or read before the reader improved, is read again with "Volver a leer" on its page, `akp source read-again <source>` or `POST /v1/sources/{id}/read-again`. The stored original is used, a changed text becomes a proposal over the same document, and an equal one ends as `NO_MATERIAL`.

Publishing makes a document findable by its words at once. Its vectors follow in turns of 15 seconds that leave room for other events and for ingestion, so `VECTOR_BUILD_PENDING` on a large base only says that they are on their way; the vectors in use keep answering until the new ones are complete, and the previous copy of the units is deleted then. A drain (`AKP_WORKER_DRAIN=true`) builds them to the end.

The encoder needs far more memory than the rest of the extractor. `AKP_VISUAL_URL` points the API and the worker to an extractor of its own for it (installed with the `visual` extra and `AKP_VISUAL_PROVIDER=siglip`); without it they use `AKP_EXTRACTOR_URL`.

With `AKP_LOCAL_FILES_ONLY=true` the visual encoder loads only files already in the Hugging Face cache.

## Recover missing or corrupt historical source projections

The `source_artifacts` structured representation is not the same as the
immutable source object. For a legacy artifact without derived Markdown, an
operator may reconstruct **only** that missing representation, provided its
stored structured SHA, extractor/configuration identities, source SHA and
redaction pass validation.

1. Select an **individual** ACTIVE source in an authorized, enabled vault and
   independently inspect its source ID, artifact ID, source SHA-256 and source
   object key. Never copy the source's private text or object key into Git.
2. Run `pnpm backfill:source-markdown` with `--space-id`, `--vault-id`,
   `--source-id`, `--artifact-id`, `--source-sha256`, first **without**
   `--apply`. A failure in the identity/structured hash/redaction check
   means **do not apply**. An accepted dry-run emits metadata-only hashes.
3. Once the source/structured digest and target are independently confirmed,
   repeat with `--apply`. The operation writes the Markdown and revision-
   pinned source units atomically, then may be safely repeated.
4. For corrupted or mismatched structured data, stop. Preserve the original
   artifact as incident evidence and verify the original file's SHA matches
   the immutable `sources.sha256` and the object-store object. Only an
   authorized operator may explicitly resubmit the verified original via
   `POST /v1/ingest`, in a Web session (not with an API token), with exact `expectedSha256`, the same vault and
   `REVIEW_REQUIRED` policy. The existing worker re-extracts and records
   provider events; publication still requires the normal human review.
   If source bytes cannot be verified or the extractor is unavailable,
   quarantine the record for manual investigation instead of guessing.
5. Verify the new projection's SHA, source units, locator span replay,
   artifact/extractor versions and access control. Never repair by copying
   a rendered UI preview, overriding source SHA, modifying approved Git
   documents directly, or merging a draft automatically.

The recovery operation processes exactly one pinned artifact at a time.
It is not a bulk migration, source deletion or automatic OCR reprocessing
procedure; keep its record with the audit/incident context.
