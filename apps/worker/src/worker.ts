import {
  forwardLocalModels,
  loadRepositoryEnvironment,
} from "@akp/observability";
import {
  VISUAL_MEDIA_TYPES,
  embedVisualPages,
  retryVisualPages,
  pagesToSee,
  visualEmbeddingEnabled,
} from "./visual-pages.js";
import { createReadStream, createWriteStream, openAsBlob } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, extname } from "node:path";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import {
  Postgres,
  type PostgresPoolClient,
  applyNextSourceConnectorEvent,
  claimContextFabricNode,
  claimNextAssuranceRun,
  claimNextIngestJob,
  resolveContextFabricIdentity,
  managedPathsOfOtherVaults,
  noteEventConsumerAlive,
  readTheSameBefore,
  readVaultManagedRoot,
  requestOutdatedReadings,
  runKnowledgeLint,
  submitAssuranceRun,
  withManagedRepositoryDraftLock,
} from "@akp/postgres";
import { transitionIngest, type IngestState } from "@akp/domain";
import {
  hashFile,
  MinioObjectStore,
  type RawObjectRef,
} from "@akp/object-store";
import { isDatabaseOutage, outageWaitMs } from "./database-outage.js";
import { CompilationPlan } from "@akp/compiler";
import {
  replaceSourceProjectionUnits,
  indexSourceProjectionE5,
  createSourceProjectionE5Adapter,
  requestMissingVectors,
  resumeVectorBuild,
} from "@akp/indexing";
import { ModelResidency } from "@akp/contracts";
import {
  GitKnowledgeStore,
  ManagedRepositoryUnavailableError,
  configuredManagedRepository,
  repositoryPublicationKey,
} from "@akp/git-store";
import { validateMarkdownDocument } from "@akp/validation";
import mime from "mime-types";
import { DurableEventWorker } from "./event-worker.js";
import {
  createIndexEventHandlers,
  scheduleIndexChangeAssuranceIfReady,
} from "./event-handlers.js";
import { createTruthMaintenanceHandlers } from "./truth-maintenance.js";
import { createCodeGraphRefreshHandlers } from "./code-graph-refresh.js";
import { createCodeKnowledgeLinkHandlers } from "./code-knowledge-link.js";
import { createContinuousAssuranceEventHandlers } from "./assurance-events.js";
import {
  DEFAULT_WORKER_DRAIN_DEADLINE_MS,
  drainToQuiescence,
  WorkerDrainError,
  type WorkerDrainSummary,
} from "./drain.js";
import {
  runClaimedAssuranceRun,
  SUPPORTED_ASSURANCE_DETECTORS,
} from "./assurance-worker.js";
import {
  DOCUMENT_ARTIFACT_SCHEMA_VERSION,
  buildFaithfulSourceMarkdown,
  parseCanonicalExtractionResponse,
  type FaithfulSourceMarkdown,
  renderDocumentArtifactPreview,
} from "./document-artifact.js";
import { buildCompilationStage } from "./compilation-stage.js";
import { evaluateCompilationProbes } from "./compilation-probes.js";
import { selectEvidenceFragment } from "./evidence-fragment.js";
import {
  parseUploadedSource,
  resolveAuthorizedLocalSource,
} from "./source-boundary.js";
import { longFetch } from "./long-fetch.js";
import { operationalErrorRecord } from "./operational-error.js";
import {
  createClaimedJobRunner,
  ingestStageTimeoutMs,
  WorkerHaltError,
} from "./claimed-job-runner.js";
import {
  resolveSourceModelCostPolicy,
  resolveSourceModelResidency,
} from "./source-model-residency.js";
import { loadWorkerRuntimeConfig } from "./runtime-config.js";
import { syncConfiguredProviderConnectors } from "./provider-source-sync.js";
import {
  createTicketWriteBackEventHandlers,
  executeDueTicketWriteIntents,
} from "./ticket-write-back.js";
import { runSourceScreeningPass } from "./source-screening.js";
import {
  lookAtOriginal,
  readsTheSame,
  sourceWarnings,
  withInertDrafts,
  withLookAtOriginal,
  type InertPart,
} from "./draft-warnings.js";
import { completeWaitingImages } from "./image-reading.js";
import {
  completeWaitingPages,
  pagesToRead,
  planWithPagesToLookAt,
} from "./page-reading.js";
import {
  closeProposalsWithNothingNew,
  takeUpLateModels,
} from "./late-models.js";
import { completeWaitingRelations } from "./relation-completion.js";
import { runSourceClassificationPass } from "./source-classification.js";
import { runThemeDetectionPass, runThemeReportPass } from "./theme-reports.js";
import {
  assertClaimedIngestJob,
  transitionClaimedIngestJob,
  type IngestTransitionSideEffect,
} from "./ingest-transition.js";
import {
  appendDocumentIntelligenceFormFields,
  parseDocumentIntelligenceOptions,
} from "./document-intelligence-request.js";

loadRepositoryEnvironment(path.dirname(fileURLToPath(import.meta.url)));

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const runtimeConfig = loadWorkerRuntimeConfig(
  process.env,
  DEFAULT_WORKER_DRAIN_DEADLINE_MS,
);
const extractorUrl = process.env.AKP_EXTRACTOR_URL ?? "http://127.0.0.1:8090";
const workerId = `${hostname()}:${process.pid}`;
/** How long vectors may hold the loop before events and jobs get a turn. */
const VECTOR_SLICE_MS = 15_000;
const db = new Postgres(databaseUrl);
const managedRepository = configuredManagedRepository();
const git = new GitKnowledgeStore(managedRepository, {
  commandTimeoutMs: runtimeConfig.gitCommandTimeoutMs,
});
const managedRepositoryKey = repositoryPublicationKey(managedRepository);

const eventWorker = new DurableEventWorker(db, {
  consumerName: process.env.AKP_EVENT_CONSUMER ?? "ingest-and-indexing",
  workerId: `${workerId}:events`,
  maxAttempts: runtimeConfig.eventMaxAttempts,
  leaseSeconds: runtimeConfig.eventLeaseSeconds,
  handlers: {
    // A drain has to end with everything done; a service must stay responsive.
    ...createIndexEventHandlers(
      db,
      git,
      process.env.AKP_WORKER_DRAIN === "true"
        ? {}
        : { vectorSliceMs: VECTOR_SLICE_MS },
    ),
    ...createTruthMaintenanceHandlers(db),
    ...createCodeGraphRefreshHandlers(db),
    ...createCodeKnowledgeLinkHandlers(db),
    ...createContinuousAssuranceEventHandlers(db),
    ...createTicketWriteBackEventHandlers(db),
    // The ingest job remains the durable work record.  This handler turns the
    // event into a prompt for the existing claim loop while preserving the
    // event's idempotent delivery semantics.
    ExtractionRequested: async (event) => {
      const jobId = String(event.payload.jobId ?? event.resourceId);
      await db.pool.query(
        `
        update ingest_jobs
           set next_attempt_at=least(next_attempt_at,now()),updated_at=now()
         where id=$1 and state in ('RECEIVED','HASHED','STORED','NORMALIZING','ANALYZING')
        `,
        [jobId],
      );
    },
  },
});
const objects = new MinioObjectStore({
  endpoint: process.env.AKP_RAW_ENDPOINT ?? "http://127.0.0.1:19000",
  accessKey: process.env.AKP_RAW_ACCESS_KEY ?? "akp",
  secretKey: process.env.AKP_RAW_SECRET_KEY ?? "change-me",
  bucket: process.env.AKP_RAW_BUCKET ?? "akp-raw",
});
const authorName =
  process.env.AKP_GIT_AUTHOR_NAME ?? "Architecture Knowledge Platform";
const authorEmail = process.env.AKP_GIT_AUTHOR_EMAIL ?? "akp@localhost";
const lintIntervalMs = runtimeConfig.lintIntervalMs;
let nextLintCheckAt = 0;
let nextProviderSyncAt = 0;
let nextSourceAnalysisAt = 0;
let nextThemesAt = 0;
let nextOutdatedReadingsAt = 0;
let nextTicketWriteBackAt = 0;

/** Governed ticket write-back: executes approved or allowed intents. */
async function runTicketWriteBackIfDue(): Promise<void> {
  if (Date.now() < nextTicketWriteBackAt) return;
  nextTicketWriteBackAt = Date.now() + runtimeConfig.ticketWriteBackIntervalMs;
  const summary = await executeDueTicketWriteIntents(db, {
    workerId: `${workerId}:ticket-write-back`,
  });
  if (summary.leased > 0) {
    process.stderr.write(
      `${JSON.stringify({ level: "info", code: "TICKET_WRITE_BACK_EXECUTED", ...summary })}\n`,
    );
  }
  // A full batch suggests more due intents: continue on the next idle tick.
  if (summary.leased >= 10) nextTicketWriteBackAt = 0;
}

/** Advisory source screening and kind proposals, on idle ticks. */
async function runSourceAnalysisIfDue(): Promise<void> {
  if (Date.now() < nextSourceAnalysisAt) return;
  nextSourceAnalysisAt = Date.now() + runtimeConfig.sourceAnalysisIntervalMs;
  const screening = await runSourceScreeningPass(db);
  if (screening.failed || screening.unavailable)
    process.stderr.write(
      `${JSON.stringify({ level: "warn", code: "SOURCE_SCREENING_DEGRADED", ...screening })}\n`,
    );
  const classification = await runSourceClassificationPass(db);
  if (classification.failed || classification.unavailable)
    process.stderr.write(
      `${JSON.stringify({ level: "warn", code: "SOURCE_CLASSIFICATION_DEGRADED", ...classification })}\n`,
    );
  const drafts = {
    repositoryPath: managedRepository,
    repositoryKey: managedRepositoryKey,
    authorName,
    authorEmail,
  };
  // One after the other: all may complete the same proposal.
  await takeUpLateModels(db, drafts);
  await completeWaitingImages(db, objects, drafts);
  await completeWaitingPages(db, objects, {
    ...drafts,
    extractorUrl,
    extractorToken:
      process.env.AKP_EXTRACTOR_TOKEN ?? "local-extractor-development-token",
  });
  await completeWaitingRelations(db, drafts);
  await closeProposalsWithNothingNew(db);
  if (visualEmbeddingEnabled())
    await retryVisualPages(db, objects, {
      extractorUrl: process.env.AKP_VISUAL_URL ?? extractorUrl,
      extractorToken:
        process.env.AKP_EXTRACTOR_TOKEN ?? "local-extractor-development-token",
    });
  // A full batch suggests more pending work: continue on the next idle tick.
  if (
    screening.screened >= 5 ||
    classification.classified + classification.unknown >= 5
  )
    nextSourceAnalysisAt = 0;
}

/** Uploaded files that an earlier version read worse, on idle ticks. */
async function readOutdatedAgainIfDue(): Promise<void> {
  if (Date.now() < nextOutdatedReadingsAt) return;
  const asked = await requestOutdatedReadings(db, 25);
  // A few at a time, so that new files do not wait behind all of them.
  nextOutdatedReadingsAt = asked ? Date.now() + 60_000 : Infinity;
  if (asked)
    process.stderr.write(
      `${JSON.stringify({ level: "info", code: "OUTDATED_READINGS_REQUESTED", asked })}\n`,
    );
}

/**
 * Entity themes and their reports (beta), on idle ticks after the entity
 * graph is built: detection uses no model; reports run only where a
 * knowledge base turned overview answers on and its space chose a
 * COMMUNITY_SUMMARY model. Neither blocks ingestion, publication or indexing.
 */
async function runThemesIfDue(): Promise<void> {
  if (Date.now() < nextThemesAt) return;
  nextThemesAt = Date.now() + runtimeConfig.sourceAnalysisIntervalMs;
  const detection = await runThemeDetectionPass(db);
  const reports = await runThemeReportPass(db, {
    workerId: `${workerId}:themes`,
  });
  if (
    detection.vaults ||
    reports.written ||
    reports.failed ||
    reports.unavailable
  )
    process.stderr.write(
      `${JSON.stringify({ level: reports.failed || reports.unavailable ? "warn" : "info", code: "ENTITY_THEMES_PASS", ...detection, reports })}\n`,
    );
  if (
    detection.vaults >= 2 ||
    reports.written + reports.empty + reports.failed >= 3
  )
    nextThemesAt = 0;
}

async function runProviderSyncIfDue(force = false): Promise<void> {
  if (!force && Date.now() < nextProviderSyncAt) return;
  nextProviderSyncAt = Date.now() + runtimeConfig.providerSyncIntervalMs;
  const results = await syncConfiguredProviderConnectors(db);
  for (const result of results) {
    if (result.health !== "AVAILABLE") {
      process.stderr.write(
        `${JSON.stringify({
          level: "warn",
          code: result.errorCode ?? "PROVIDER_SYNC_DEGRADED",
          connectorId: result.connectorId,
          provider: result.provider,
          health: result.health,
        })}\n`,
      );
    }
    if (result.withheld > 0 || result.restored > 0) {
      process.stderr.write(
        `${JSON.stringify({
          level: "info",
          code: "PROVIDER_OBJECT_VISIBILITY_CHANGED",
          connectorId: result.connectorId,
          provider: result.provider,
          withheld: result.withheld,
          restored: result.restored,
        })}\n`,
      );
    }
  }
}

async function runScheduledLintIfDue(force = false): Promise<void> {
  if (!force && Date.now() < nextLintCheckAt) return;
  nextLintCheckAt = Date.now() + Math.min(lintIntervalMs, 60 * 60 * 1000);
  const spaces = await db.pool.query(
    `
    select s.id,v.id vault_id,
           (select max(created_at) from knowledge_lint_runs l
             where l.space_id=s.id and l.vault_id=v.id and l.trigger='SCHEDULED') last_scheduled
      from spaces s left join vaults v on v.space_id=s.id and v.enabled
     order by s.id,v.id
    `,
  );
  for (const space of spaces.rows) {
    const last = space.last_scheduled
      ? new Date(String(space.last_scheduled)).getTime()
      : 0;
    if (space.vault_id && (force || Date.now() - last >= lintIntervalMs)) {
      await runKnowledgeLint(
        db,
        String(space.id),
        String(space.vault_id),
        "SCHEDULED",
      );
      await submitAssuranceRun(db, {
        spaceId: String(space.id),
        vaultId: String(space.vault_id),
        trigger: "SCHEDULED",
        detectors: [...SUPPORTED_ASSURANCE_DETECTORS],
        idempotencyKey: `scheduled:${Math.floor(Date.now() / lintIntervalMs)}`,
      });
    }
  }
}

async function updateState(
  jobId: string,
  current: IngestState,
  next: IngestState,
  expectedVersion: number,
  stageOutput?: Record<string, unknown>,
  result?: unknown,
  sideEffect?: IngestTransitionSideEffect,
): Promise<void> {
  await transitionClaimedIngestJob(
    db,
    {
      jobId,
      current,
      next,
      expectedVersion,
      workerId,
      ...(stageOutput === undefined ? {} : { stageOutput }),
      ...(result === undefined ? {} : { result }),
    },
    sideEffect,
  );
}

/**
 * Source readers accept only a complete, latest extracted revision. Raw bytes
 * are immutable; currentness is a mutable scoped pointer, not Git approval.
 */
async function activateExtractedSourceRevision(
  client: PostgresPoolClient,
  input: {
    jobId: string;
    sourceId: string;
    sourceHash: string;
    sourceUri: string;
    spaceId: string;
    vaultId: string | null;
  },
): Promise<void> {
  await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
    JSON.stringify([input.spaceId, input.vaultId, input.sourceUri]),
  ]);
  // A later requested revision with an already persisted artifact wins even
  // when an earlier worker finishes its extraction out of order.
  const newer = await client.query(
    "select j.id from ingest_jobs j " +
      "join ingest_jobs current_job on current_job.id=$1 " +
      "where j.space_id=$2 and j.vault_id is not distinct from $3 " +
      "and j.source_uri=$4 and j.id<>$1 and j.cancelled_at is null " +
      "and (j.created_at,j.id)>(current_job.created_at,current_job.id) " +
      "and j.stage_outputs->'extracted'->>'source_artifact_id' is not null " +
      "and j.stage_outputs->'raw'->>'sha256'<>$5 limit 1",
    [
      input.jobId,
      input.spaceId,
      input.vaultId,
      input.sourceUri,
      input.sourceHash,
    ],
  );
  if (newer.rowCount) {
    await client.query(
      "update sources set status='SUPERSEDED' " +
        "where id=$1 and space_id=$2 and vault_id is not distinct from $3 and sha256=$4",
      [input.sourceId, input.spaceId, input.vaultId, input.sourceHash],
    );
    return;
  }
  const old = await client.query<{ id: string }>(
    "update sources set status='SUPERSEDED' " +
      "where space_id=$1 and vault_id is not distinct from $2 " +
      "and source_uri=$3 and id<>$4 and status='ACTIVE' returning id",
    [input.spaceId, input.vaultId, input.sourceUri, input.sourceId],
  );
  const activated = await client.query(
    "update sources set status='ACTIVE' " +
      "where id=$1 and space_id=$2 and vault_id is not distinct from $3 " +
      "and sha256=$4 returning id",
    [input.sourceId, input.spaceId, input.vaultId, input.sourceHash],
  );
  if (activated.rowCount !== 1) {
    throw new Error("SOURCE_REVISION_ACTIVATION_IDENTITY_MISMATCH");
  }
  if (old.rows.length) {
    // Git remains authoritative; a cited superseded source requires renewed
    // human review, not a silent machine rewrite or auto-publication.
    await client.query(
      "update knowledge_documents k " +
        "set refresh_status='STALE_BLOCKED', " +
        "stale_reason='Cited raw source revision superseded',updated_at=now() " +
        "where k.space_id=$1 and k.vault_id is not distinct from $2 " +
        "and k.refresh_status='CURRENT' and exists (" +
        "select 1 from document_evidence de " +
        "join evidence e on e.id=de.evidence_id " +
        "where de.document_id=k.id and e.source_id=any($3::uuid[]))",
      [input.spaceId, input.vaultId, old.rows.map((row) => row.id)],
    );
    // A cached packet may embed the previous source-backed assertion. It is
    // derived/rebuildable data, unlike approved Git or immutable source bytes.
    if (input.vaultId) {
      await client.query(
        "delete from context_packets where space_id=$1 " +
          "and (vault_id=$2 or (scope->'vaultIds') ? $3)",
        [input.spaceId, input.vaultId, input.vaultId],
      );
    }
  }
}

type ProviderTaskEvent =
  | "PROVIDER_TASK_STARTED"
  | "PROVIDER_TASK_SUCCEEDED"
  | "PROVIDER_TASK_FAILED"
  | "VISUAL_PAGES_EMBEDDED"
  | "VISUAL_PAGES_FAILED";

async function recordProviderTaskEvent(
  jobId: string,
  state: IngestState,
  eventType: ProviderTaskEvent,
  payload: Record<string, unknown>,
): Promise<void> {
  const inserted = await db.pool.query(
    `
    insert into ingest_job_events(job_id,state,event_type,payload)
    select $1,$2,$3,$4::jsonb
     where exists (
       select 1 from ingest_jobs
        where id=$1 and lease_owner=$5 and cancelled_at is null
     )
    returning id
    `,
    [jobId, state, eventType, JSON.stringify(payload), workerId],
  );
  if (!inserted.rowCount) {
    throw new Error("JOB_LEASE_LOST_OR_CANCELLED");
  }
}

async function processJob(
  job: Record<string, unknown>,
  signal: AbortSignal,
): Promise<void> {
  const id = String(job.id);
  const state = String(job.state) as IngestState;
  const version = Number(job.version);
  const payload = job.payload as Record<string, unknown>;
  const outputs = (job.stage_outputs ?? {}) as Record<string, unknown>;
  const sourceUri = String(payload.sourceUri ?? job.source_uri);
  const spaceId = String(job.space_id);
  const vaultId =
    typeof job.vault_id === "string" && job.vault_id.trim()
      ? job.vault_id
      : null;

  if (state === "RECEIVED") {
    // An upload is already in the immutable raw store under its hash; a local
    // source is captured from an authorized ingest root.
    const upload = parseUploadedSource(sourceUri, payload);
    const sourcePath = upload
      ? null
      : await resolveAuthorizedLocalSource(sourceUri);
    const originalName = upload
      ? upload.originalName
      : basename(sourcePath as string);
    const mediaType = String(
      payload.mediaType ||
        mime.lookup(originalName) ||
        "application/octet-stream",
    );
    const modelResidency = resolveSourceModelResidency(payload);
    const raw = upload
      ? await objects.exists(upload.sha256)
      : await objects.putImmutable({
          stream: createReadStream(sourcePath as string),
          mediaType,
          ...(typeof payload.expectedSha256 === "string"
            ? { expectedSha256: payload.expectedSha256 }
            : {}),
        });
    if (!raw) throw new Error("UPLOADED_OBJECT_MISSING");
    // Raw object storage is content-addressed and may precede the SQL fence.
    // Canonical source persistence must commit atomically with RECEIVED->HASHED.
    const sourceValues = [
      spaceId,
      vaultId,
      String(payload.title ?? originalName),
      sourceUri,
      mediaType,
      raw.sha256,
      raw.bytes,
      raw.key,
      job.created_by ?? null,
      JSON.stringify({ bucket: raw.bucket, immutable: true }),
      modelResidency,
      resolveSourceModelCostPolicy(payload),
    ];
    const hashedStage: Record<string, unknown> = {
      raw,
      sourceId: "",
      originalName,
      mediaType,
      modelResidency,
    };
    await updateState(
      id,
      state,
      "HASHED",
      version,
      hashedStage,
      undefined,
      async (client) => {
        const source = vaultId
          ? await client.query<{ id: string; model_residency: string }>(
              `
              insert into sources(
                space_id,vault_id,title,source_uri,media_type,sha256,byte_size,
                object_key,created_by,metadata,model_residency,model_cost_policy,status
              )
              values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,'STAGED')
              on conflict (vault_id,sha256) where vault_id is not null
                do update set
                  source_uri=excluded.source_uri,
                  model_residency=case
                    when sources.model_residency='LOCAL_ONLY'
                      or excluded.model_residency='LOCAL_ONLY' then 'LOCAL_ONLY'
                    when sources.model_residency='ORG_APPROVED'
                      or excluded.model_residency='ORG_APPROVED' then 'ORG_APPROVED'
                    else 'EXTERNAL_ALLOWED'
                  end,
                  model_cost_policy=case
                    when sources.model_cost_policy='NO_PAID'
                      or excluded.model_cost_policy='NO_PAID' then 'NO_PAID'
                    else 'PAID_ALLOWED'
                  end
              returning id,model_residency
              `,
              sourceValues,
            )
          : await client.query<{ id: string; model_residency: string }>(
              `
              insert into sources(
                space_id,vault_id,title,source_uri,media_type,sha256,byte_size,
                object_key,created_by,metadata,model_residency,model_cost_policy,status
              )
              values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,'STAGED')
              on conflict (space_id,sha256) where vault_id is null
                do update set
                  source_uri=excluded.source_uri,
                  model_residency=case
                    when sources.model_residency='LOCAL_ONLY'
                      or excluded.model_residency='LOCAL_ONLY' then 'LOCAL_ONLY'
                    when sources.model_residency='ORG_APPROVED'
                      or excluded.model_residency='ORG_APPROVED' then 'ORG_APPROVED'
                    else 'EXTERNAL_ALLOWED'
                  end,
                  model_cost_policy=case
                    when sources.model_cost_policy='NO_PAID'
                      or excluded.model_cost_policy='NO_PAID' then 'NO_PAID'
                    else 'PAID_ALLOWED'
                  end
              returning id,model_residency
              `,
              sourceValues,
            );
        const persistedSource = source.rows[0];
        if (!persistedSource) throw new Error("SOURCE_PERSISTENCE_FAILED");
        hashedStage.sourceId = persistedSource.id;
        hashedStage.modelResidency =
          persistedSource.model_residency ?? modelResidency;
      },
    );
    return;
  }
  if (state === "HASHED") {
    const raw = outputs.raw as { sha256?: string };
    if (!raw?.sha256 || !(await objects.exists(raw.sha256))) {
      throw new Error("Immutable raw object is missing.");
    }
    await updateState(id, state, "STORED", version);
    return;
  }
  if (state === "STORED") {
    await updateState(id, state, "NORMALIZING", version);
    return;
  }
  if (state === "NORMALIZING") {
    const raw = outputs.raw as RawObjectRef;
    const suffix = extname(String(outputs.originalName ?? sourceUri));
    const immutablePath = path.join(
      tmpdir(),
      `akp-${id}-${raw.sha256}${suffix}`,
    );
    const objectStream = await objects.get(raw);
    await pipeline(
      objectStream,
      createWriteStream(immutablePath, { flags: "wx" }),
    ).catch(async (error) => {
      await rm(immutablePath, { force: true });
      throw error;
    });
    try {
      const materialized = await hashFile(immutablePath);
      if (materialized.sha256 !== raw.sha256) {
        throw new Error("IMMUTABLE_OBJECT_HASH_MISMATCH");
      }
      const documentIntelligence = parseDocumentIntelligenceOptions(payload);
      const mediaType = String(outputs.mediaType ?? payload.mediaType ?? "");
      const attempt = Number(job.attempts ?? 0) + 1;
      const upload = new FormData();
      upload.set(
        "file",
        await openAsBlob(immutablePath, { type: mediaType }),
        String(outputs.originalName ?? basename(sourceUri)),
      );
      upload.set("source_uri", sourceUri);
      upload.set("source_id", String(outputs.sourceId));
      upload.set("media_type", mediaType);
      upload.set("expected_sha256", raw.sha256);
      const persistedModelResidency = ModelResidency.parse(
        outputs.modelResidency ?? resolveSourceModelResidency(payload),
      );
      appendDocumentIntelligenceFormFields(
        upload,
        payload,
        id,
        documentIntelligence,
        persistedModelResidency,
      );
      await recordProviderTaskEvent(id, state, "PROVIDER_TASK_STARTED", {
        attempt,
        mediaType,
        complexity: documentIntelligence.complexity ?? null,
        requestedExtractor: documentIntelligence.extractor ?? null,
        ocrRequested:
          documentIntelligence.ocrRequired || documentIntelligence.ocr === true,
      });

      let canonical: ReturnType<typeof parseCanonicalExtractionResponse>;
      try {
        const response = await longFetch(`${extractorUrl}/v1/extract-upload`, {
          method: "POST",
          headers: {
            "x-akp-extractor-token":
              process.env.AKP_EXTRACTOR_TOKEN ??
              "local-extractor-development-token",
          },
          body: upload,
          signal,
        });
        if (!response.ok) {
          throw new Error(`EXTRACTOR_PROVIDER_HTTP_${response.status}`);
        }
        const extractedResponse = (await response.json()) as unknown;
        const expectedIdentity = {
          sourceId: String(outputs.sourceId),
          sourceHash: raw.sha256,
          ...(mediaType ? { mediaType } : {}),
        };
        canonical = parseCanonicalExtractionResponse(
          extractedResponse,
          expectedIdentity,
        );
      } catch (error) {
        await recordProviderTaskEvent(id, state, "PROVIDER_TASK_FAILED", {
          attempt,
          mediaType,
          complexity: documentIntelligence.complexity ?? null,
          requestedExtractor: documentIntelligence.extractor ?? null,
          ocrRequested:
            documentIntelligence.ocrRequired ||
            documentIntelligence.ocr === true,
          ...operationalErrorRecord(error),
        });
        throw error;
      }

      await recordProviderTaskEvent(id, state, "PROVIDER_TASK_SUCCEEDED", {
        attempt,
        extractor: canonical.extractor,
        extractorVersion: canonical.extractorVersion,
        selectedAdapter:
          typeof canonical.routing.selected_adapter === "string"
            ? canonical.routing.selected_adapter
            : canonical.extractor,
        selectionReason:
          typeof canonical.routing.selection_reason === "string"
            ? canonical.routing.selection_reason
            : null,
        fallback: canonical.routing.fallback === true,
        configurationHash: canonical.configurationHash,
        structuredContentHash: canonical.contentHash,
        warnings: canonical.warnings,
      });

      if (visualEmbeddingEnabled() && VISUAL_MEDIA_TYPES.has(mediaType)) {
        // Best effort: the source stays searchable by its text if this fails.
        try {
          const visual = await embedVisualPages(db, objects, {
            extractorUrl: process.env.AKP_VISUAL_URL ?? extractorUrl,
            extractorToken:
              process.env.AKP_EXTRACTOR_TOKEN ??
              "local-extractor-development-token",
            sourceId: String(outputs.sourceId),
            sourceSha256: raw.sha256,
            mediaType,
            file: await openAsBlob(immutablePath, { type: mediaType }),
            fileName: String(outputs.originalName ?? basename(sourceUri)),
            askedPages: pagesToSee(canonical.artifact),
          });
          await recordProviderTaskEvent(id, state, "VISUAL_PAGES_EMBEDDED", {
            attempt,
            pages: visual.pages,
          });
        } catch (error) {
          await recordProviderTaskEvent(id, state, "VISUAL_PAGES_FAILED", {
            attempt,
            ...operationalErrorRecord(error),
          });
        }
      }
      const sourceMarkdown = buildFaithfulSourceMarkdown(canonical.artifact);
      const preview = renderDocumentArtifactPreview(canonical.artifact, 4_000);
      const evidenceFragment = selectEvidenceFragment(
        canonical.artifact,
        preview.markdown,
      );
      const extracted = {
        extractor: canonical.extractor,
        extractor_version: canonical.extractorVersion,
        document_artifact: canonical.artifact,
        artifact_schema_version: DOCUMENT_ARTIFACT_SCHEMA_VERSION,
        configuration_hash: canonical.configurationHash,
        structured_content_hash: canonical.contentHash,
        source_markdown_hash: sourceMarkdown.sha256,
        source_markdown_renderer_version: sourceMarkdown.rendererVersion,
        routing: canonical.routing,
        warnings: canonical.warnings,
        source_artifact_id: "",
        evidence_id: "",
        evidence_precision: evidenceFragment.precision,
      };

      await updateState(
        id,
        state,
        "ANALYZING",
        version,
        { extracted },
        undefined,
        async (client) => {
          const storedArtifact = await client.query<{ id: string }>(
            `
            insert into source_artifacts(
              source_id,kind,object_key,source_hash,extractor,extractor_version,
              quality,metadata,document_artifact,artifact_schema_version,
              configuration_hash,structured_content_hash,
              source_markdown,source_markdown_hash,source_markdown_renderer_version
            )
            values($1,'document-artifact',$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11,$12,$13,$14)
            on conflict (source_id,extractor,extractor_version,configuration_hash)
              where kind='document-artifact'
            do update set
              object_key=excluded.object_key,
              source_hash=excluded.source_hash,
              quality=excluded.quality,
              metadata=excluded.metadata,
              document_artifact=excluded.document_artifact,
              artifact_schema_version=excluded.artifact_schema_version,
              structured_content_hash=excluded.structured_content_hash,
              source_markdown=excluded.source_markdown,
              source_markdown_hash=excluded.source_markdown_hash,
              source_markdown_renderer_version=excluded.source_markdown_renderer_version
            returning id
            `,
            [
              outputs.sourceId,
              String(raw.key ?? ""),
              raw.sha256,
              canonical.extractor,
              canonical.extractorVersion,
              canonical.artifact.quality,
              JSON.stringify({
                routing: canonical.routing,
                warnings: canonical.warnings,
                quality_metrics: canonical.artifact.quality_metrics,
              }),
              JSON.stringify(canonical.artifact),
              DOCUMENT_ARTIFACT_SCHEMA_VERSION,
              canonical.configurationHash,
              canonical.contentHash,
              sourceMarkdown.content,
              sourceMarkdown.sha256,
              sourceMarkdown.rendererVersion,
            ],
          );
          const artifactId =
            storedArtifact.rows[0]?.id ??
            (
              await client.query<{ id: string }>(
                `
                select id from source_artifacts
                 where source_id=$1 and kind='document-artifact'
                   and extractor=$2 and extractor_version=$3
                   and configuration_hash=$4
                 limit 1
                `,
                [
                  outputs.sourceId,
                  canonical.extractor,
                  canonical.extractorVersion,
                  canonical.configurationHash,
                ],
              )
            ).rows[0]?.id;
          if (!artifactId) {
            throw new Error("Could not persist document artifact.");
          }
          extracted.source_artifact_id = artifactId;
          await replaceSourceProjectionUnits(client, {
            sourceId: String(outputs.sourceId),
            sourceArtifactId: artifactId,
            sourceSha256: raw.sha256,
            markdown: sourceMarkdown.content,
            markdownSha256: sourceMarkdown.sha256,
            title: String(outputs.title ?? payload.title ?? "Source"),
          });

          const storedEvidence = await client.query<{ id: string }>(
            `
            insert into evidence(
              space_id,vault_id,source_id,artifact_id,locator,content_hash,
              excerpt,review_status
            )
            values($1,$2,$3,$4,$5::jsonb,$6,$7,'MACHINE_EXTRACTED')
            on conflict(artifact_id) where artifact_id is not null do update set
              vault_id=excluded.vault_id,
              locator=excluded.locator,
              content_hash=excluded.content_hash,
              excerpt=excluded.excerpt,
              review_status=excluded.review_status
            returning id
            `,
            [
              spaceId,
              vaultId,
              outputs.sourceId,
              artifactId,
              JSON.stringify(evidenceFragment.locator),
              evidenceFragment.excerptHash,
              evidenceFragment.excerpt,
            ],
          );
          const evidenceId = storedEvidence.rows[0]?.id;
          if (!evidenceId) throw new Error("Could not persist evidence.");
          extracted.evidence_id = evidenceId;
          await activateExtractedSourceRevision(client, {
            jobId: id,
            sourceId: String(outputs.sourceId),
            sourceHash: raw.sha256,
            sourceUri,
            spaceId,
            vaultId,
          });
        },
      );
    } finally {
      await rm(immutablePath, { force: true });
    }
    return;
  }
  if (state === "ANALYZING") {
    const extracted = outputs.extracted as {
      document_artifact?: unknown;
      source_artifact_id?: string;
      evidence_id?: string;
      extractor?: string;
      extractor_version?: string;
      structured_content_hash?: string;
      source_markdown_hash?: string;
      source_markdown_renderer_version?: string;
    };
    if (
      !extracted?.document_artifact ||
      !extracted.source_artifact_id ||
      !extracted.evidence_id
    ) {
      throw new Error("DOCUMENT_ARTIFACT_STAGE_OUTPUT_REQUIRED");
    }
    const expectedIdentity = {
      sourceId: String(outputs.sourceId),
      sourceHash: String((outputs.raw as { sha256?: string })?.sha256 ?? ""),
      ...(String(outputs.mediaType ?? payload.mediaType ?? "")
        ? { mediaType: String(outputs.mediaType ?? payload.mediaType) }
        : {}),
    };
    const artifactResult = parseCanonicalExtractionResponse(
      {
        extractor: extracted.extractor,
        extractor_version: extracted.extractor_version,
        document_artifact: extracted.document_artifact,
      },
      expectedIdentity,
    );
    const raw = outputs.raw as { sha256: string };
    const sameMaterial = await db.pool.query(
      `
      select id,path,current_revision,body_cache,coalesce(frontmatter ? 'entity_relations',false) has_relations from knowledge_documents
       where space_id=$1
         and (($2::uuid is null and vault_id is null) or vault_id=$2::uuid)
         and frontmatter->>'source_sha256'=$3
         and lifecycle in ('ACTIVE','DISPUTED')
       limit 1
      `,
      [spaceId, vaultId, raw.sha256],
    );
    const known = sameMaterial.rows[0] as
      | {
          id: string;
          path: string;
          current_revision: string;
          body_cache: string | null;
          has_relations: boolean;
        }
      | undefined;
    // Asked to read it again, what counts is whether its text changed.
    const readAgain = payload.readAgain === true;
    if (known && !readAgain) {
      await updateState(
        id,
        state,
        "NO_MATERIAL",
        version,
        {
          identity: {
            classification: "SAME_IDENTITY",
            document: {
              id: known.id,
              path: known.path,
              current_revision: known.current_revision,
            },
          },
        },
        {
          disposition: "NO_MATERIAL",
          reason:
            "The immutable source hash is already represented by active knowledge.",
        },
      );
      return;
    }

    const projection = await db.pool.query<{
      source_markdown: string | null;
      source_markdown_hash: string | null;
      source_markdown_renderer_version: string | null;
    }>(
      `
      select a.source_markdown,a.source_markdown_hash,
             a.source_markdown_renderer_version
        from source_artifacts a
        join sources s on s.id=a.source_id
       where a.id=$1 and a.source_id=$2
         and s.space_id=$3 and s.vault_id is not distinct from $4::uuid
         and a.kind='document-artifact' and a.source_hash=$5
         and s.sha256=$5 and a.structured_content_hash=$6
      `,
      [
        extracted.source_artifact_id,
        outputs.sourceId,
        spaceId,
        vaultId,
        raw.sha256,
        extracted.structured_content_hash,
      ],
    );
    const persisted = projection.rows[0];
    if (
      !persisted ||
      persisted.source_markdown === null ||
      persisted.source_markdown_hash === null ||
      persisted.source_markdown_renderer_version === null
    ) {
      throw new Error("SOURCE_MARKDOWN_PROJECTION_UNAVAILABLE");
    }
    if (
      extracted.source_markdown_hash !== persisted.source_markdown_hash ||
      extracted.source_markdown_renderer_version !==
        persisted.source_markdown_renderer_version
    ) {
      throw new Error("SOURCE_MARKDOWN_PROJECTION_REVISION_MISMATCH");
    }
    // A file AKP reads again by itself, because its reader improved, goes on
    // only when that changed something: no model is asked for the rest.
    if (
      payload.readAgainFor &&
      (!known ||
        (await readTheSameBefore(db, {
          sourceId: String(outputs.sourceId),
          artifactId: extracted.source_artifact_id,
        })))
    ) {
      await updateState(
        id,
        state,
        "NO_MATERIAL",
        version,
        {},
        {
          disposition: "NO_MATERIAL",
          reason: "Read again, the original gives the text it already had.",
        },
      );
      return;
    }
    const sourceMarkdown: FaithfulSourceMarkdown = {
      content: persisted.source_markdown,
      sha256: persisted.source_markdown_hash,
      rendererVersion: persisted.source_markdown_renderer_version,
    };
    // Same SOURCE unit projection as lexical discovery; no parallel corpus.
    // Explicit opt-in is distinct from reviewed knowledge vector indexing.
    if (process.env.AKP_SOURCE_VECTOR_ENABLED === "true") {
      sourceE5Adapter ??= createSourceProjectionE5Adapter(
        process.env.AKP_LOCAL_FILES_ONLY === "1",
      );
      await indexSourceProjectionE5(
        db,
        extracted.source_artifact_id,
        sourceE5Adapter,
      );
    }

    const title = String(
      payload.title ?? outputs.originalName ?? basename(sourceUri),
    );
    const compilationStage = await buildCompilationStage(db, {
      spaceId,
      vaultId,
      sourceId: String(outputs.sourceId),
      sourceArtifactId: extracted.source_artifact_id,
      evidenceId: extracted.evidence_id,
      sha256: raw.sha256,
      title,
      mediaType: String(
        outputs.mediaType ?? payload.mediaType ?? "application/octet-stream",
      ),
      extractor: artifactResult.extractor,
      extractorVersion: artifactResult.extractorVersion,
      artifact: artifactResult.artifact,
      sourceMarkdown,
      vectorEnabled: process.env.AKP_VECTOR_ENABLED === "true",
    });
    const { plan, madeInert } = withInertDrafts(
      withLookAtOriginal(
        planWithPagesToLookAt(
          CompilationPlan.parse(compilationStage.plan),
          String(outputs.sourceId),
          pagesToRead(artifactResult.artifact),
        ),
        String(outputs.sourceId),
        lookAtOriginal({
          mediaType: String(outputs.mediaType ?? payload.mediaType ?? ""),
          extractionWarnings:
            (outputs.extracted as { warnings?: string[] } | undefined)
              ?.warnings ?? [],
        }),
      ),
    );
    const sameAsDocument = Boolean(
      readAgain &&
      known &&
      readsTheSame(plan, String(outputs.sourceId), known.body_cache ?? ""),
    );
    const compilation = {
      ...compilationStage.metadata,
      madeInert,
      ...(sameAsDocument ? { sameAsDocument } : {}),
    };
    if (
      sameAsDocument &&
      known &&
      // The same text can still bring the relations nobody had looked for,
      // or what a model will say of its pictures and pages.
      (known.has_relations ||
        !["PROPOSED", "WAITING"].includes(
          compilation.relationExtraction?.status ?? "",
        )) &&
      compilation.imageReading?.status !== "WAITING" &&
      compilation.pageReading?.status !== "WAITING"
    ) {
      await updateState(
        id,
        state,
        "NO_MATERIAL",
        version,
        { compilation },
        {
          disposition: "NO_MATERIAL",
          reason: "Read again, the original gives the text it already had.",
        },
      );
      return;
    }
    if (plan.disposition === "NO_MATERIAL" || !plan.proposedChanges.length) {
      await updateState(
        id,
        state,
        "NO_MATERIAL",
        version,
        { plan, compilation },
        { disposition: "NO_MATERIAL", reason: plan.summary },
      );
      return;
    }
    await updateState(
      id,
      state,
      "PLANNED",
      version,
      {
        plan,
        compilation,
      },
      undefined,
      async (client) => {
        await client.query(
          "insert into compilation_plans(job_id,source_id,plan) values($1,$2,$3::jsonb)",
          [id, outputs.sourceId, JSON.stringify(plan)],
        );
      },
    );
    return;
  }
  if (state === "PLANNED") {
    const plan = CompilationPlan.parse(outputs.plan);
    await assertClaimedIngestJob(db, {
      jobId: id,
      state,
      expectedVersion: version,
      workerId,
    });
    // A store per stage: its Git children die with the stage's signal, and
    // an abandoned stage cannot share an active draft with the next job.
    // The draft lock keeps the stage out of repository maintenance.
    if (!vaultId) throw new Error("KNOWLEDGE_COMPILER_VAULT_REQUIRED");
    const draftStore = new GitKnowledgeStore(managedRepository, {
      commandTimeoutMs: runtimeConfig.gitCommandTimeoutMs,
      signal,
      root: await readVaultManagedRoot(db, vaultId),
    });
    const taken = await managedPathsOfOtherVaults(db.pool, {
      vaultId,
      paths: plan.proposedChanges.map((change) => change.path),
    });
    if (taken.length)
      throw new Error(`PATH_OWNED_BY_ANOTHER_BASE:${taken.join(",")}`);
    await withManagedRepositoryDraftLock(db, managedRepositoryKey, async () => {
      const baseRevision = await draftStore.ensureRepository(
        authorName,
        authorEmail,
      );
      const branchName = await draftStore.createDraftBranch(id, baseRevision);
      try {
        for (const change of plan.proposedChanges) {
          await draftStore.writeDraftFile(change.path, change.content);
        }
        const headCommit = await draftStore.commitAll(
          `knowledge: draft source ${String(outputs.sourceId)}`,
          authorName,
          authorEmail,
        );
        await updateState(id, state, "DRAFTED", version, {
          draft: { branchName, baseRevision, headCommit },
        });
      } catch (error) {
        try {
          await draftStore.cleanupDraft(branchName);
        } catch (cleanupError) {
          throw new AggregateError(
            [error, cleanupError],
            "INGEST_DRAFT_COMPENSATION_FAILED",
          );
        }
        throw error;
      }
    });
    return;
  }
  if (state === "DRAFTED") {
    const plan = CompilationPlan.parse(outputs.plan);
    const issues = plan.proposedChanges.flatMap((change) =>
      validateMarkdownDocument(change.content).map((issue) => ({
        ...issue,
        path: change.path,
      })),
    );
    const errors = issues.filter((issue) => issue.severity === "ERROR");
    const compilation = outputs.compilation as
      { mode?: string; madeInert?: InertPart[] } | undefined;
    issues.push(
      ...sourceWarnings({
        plan,
        madeInert: compilation?.madeInert ?? [],
        extractionWarnings:
          (outputs.extracted as { warnings?: string[] } | undefined)
            ?.warnings ?? [],
      }),
    );
    const probeResults =
      compilation?.mode === "GENERATIVE"
        ? await (async () => {
            if (!vaultId) throw new Error("KNOWLEDGE_COMPILER_VAULT_REQUIRED");
            return evaluateCompilationProbes(db, {
              plan,
              spaceId,
              vaultId,
              sourceId: String(outputs.sourceId),
            });
          })()
        : plan.probes.map((probe) => {
            const proposedText = plan.proposedChanges
              .map((change) => change.content)
              .join("\n");
            const passed =
              proposedText.includes(
                String((outputs.raw as { sha256?: string })?.sha256 ?? ""),
              ) &&
              /uncertainty|incertidumbre|human review required/i.test(
                proposedText,
              );
            return {
              ...probe,
              passed,
              method: "DETERMINISTIC_DRAFT_INVARIANT",
            };
          });
    const failedCritical = probeResults.filter(
      (probe) => probe.criticality === "CRITICAL" && !probe.passed,
    );
    if (failedCritical.length) {
      throw new Error("DRAFT_CHECKS_FAILED");
    }
    if (errors.length)
      // Its rules, which are codes and not text of the document.
      throw new Error(
        `DRAFT_VALIDATION_FAILED:${[...new Set(errors.map(({ code }) => code))].slice(0, 5).join(".")}`,
      );
    await updateState(id, state, "VALIDATING", version, {
      validation: { issues, errors: 0, probeResults },
    });
    return;
  }
  if (state === "VALIDATING") {
    const draft = outputs.draft as {
      branchName: string;
      baseRevision: string;
      headCommit: string;
    };
    const plan = CompilationPlan.parse(outputs.plan);
    const reviewId = randomUUID();
    await updateState(
      id,
      state,
      "REVIEW_REQUIRED",
      version,
      { reviewId },
      undefined,
      async (client) => {
        await client.query(
          `
          insert into reviews(
            id,space_id,vault_id,branch_name,base_commit,head_commit,status,
            author_id,impact_manifest,validation_report
          )
          values($1,$2,$3,$4,$5,$6,'PENDING',$7,$8::jsonb,$9::jsonb)
          `,
          [
            reviewId,
            spaceId,
            vaultId,
            draft.branchName,
            draft.baseRevision,
            draft.headCommit,
            job.created_by ?? null,
            JSON.stringify({
              jobId: id,
              ...plan,
              compilation: outputs.compilation ?? null,
            }),
            JSON.stringify(outputs.validation ?? { issues: [], errors: 0 }),
          ],
        );
      },
    );
    return;
  }
  await db.pool.query(
    "update ingest_jobs set lease_owner=null,lease_expires_at=null,updated_at=now() where id=$1 and lease_owner=$2 and version=$3",
    [id, workerId, version],
  );
}

let sourceE5Adapter:
  ReturnType<typeof createSourceProjectionE5Adapter> | undefined;

/**
 * A job that failed for good after drafting, before its review existed,
 * leaves a draft branch nobody will publish or reject.
 */
async function removeAbandonedDraft(
  job: Record<string, unknown>,
): Promise<void> {
  const state = String(job.state);
  if (state !== "DRAFTED" && state !== "VALIDATING") return;
  const draft = (job.stage_outputs as Record<string, unknown> | null)?.draft as
    { branchName?: unknown } | undefined;
  if (typeof draft?.branchName !== "string") return;
  const branchName = draft.branchName;
  await withManagedRepositoryDraftLock(db, managedRepositoryKey, () =>
    git.cleanupDraft(branchName),
  );
}

const runClaimedJob = createClaimedJobRunner({
  db,
  workerId,
  leaseSeconds: 60,
  stageTimeoutMs: (state) =>
    ingestStageTimeoutMs(state, runtimeConfig.ingestStageTimeoutMs),
  processJob,
  onTerminalFailure: removeAbandonedDraft,
});

const WORKER_ALIVE_SECONDS = 30;

let vectorsTurnAt = 0;

/**
 * Continue the vectors that publications left waiting. With other work
 * waiting they still get a turn each minute, so constant ingestion cannot
 * keep new knowledge out of the search by meaning.
 */
async function continueVectors(): Promise<boolean> {
  if (process.env.AKP_VECTOR_ENABLED !== "true") return false;
  const step = await resumeVectorBuild(db, { sliceMs: VECTOR_SLICE_MS });
  vectorsTurnAt = Date.now() + 60_000;
  if (step?.finished)
    await scheduleIndexChangeAssuranceIfReady(
      db,
      step.spaceId,
      step.vaultId,
      step.corpusRevision,
    );
  return step !== null;
}

async function loop(): Promise<WorkerDrainSummary | undefined> {
  const drain = process.env.AKP_WORKER_DRAIN === "true";
  // A damaged managed repository fails every draft; refuse to start instead
  // of claiming jobs (an absent repository is created on first use).
  await git.assertHealthy();
  // The worker writes the shared derived state a Team Context Node owns, so it
  // claims the node identity before draining anything rather than after.
  const identity = resolveContextFabricIdentity();
  await claimContextFabricNode(db, {
    ...identity,
    adopt: process.env.AKP_CONTEXT_FABRIC_NODE_ADOPT === "true",
  });
  await eventWorker.register();
  await forwardLocalModels();
  if (
    process.env.AKP_VECTOR_ENABLED === "true" &&
    process.env.AKP_EMBEDDING_PROVIDER?.trim()
  )
    await requestMissingVectors(db);
  await runScheduledLintIfDue(process.env.AKP_LINT_RUN_ONCE === "true");
  if (!drain) await runProviderSyncIfDue(true);
  if (drain) {
    try {
      return await drainToQuiescence({
        db,
        consumerName: eventWorker.consumerName,
        workerId,
        leaseSeconds: 60,
        deadlineMs: runtimeConfig.drainDeadlineMs,
        runEventOnce: () => eventWorker.runOnce(),
        runIngestJob: runClaimedJob,
        assuranceWorkerId: `${workerId}:assurance`,
        runAssuranceRun: async (run) => {
          await runClaimedAssuranceRun(db, run, `${workerId}:assurance`);
        },
      });
    } finally {
      // Screening and kind proposals normally run on idle ticks, which a
      // drain never reaches; an operator or a test can ask for one pass after
      // it, also when work scheduled for later kept the drain from finishing.
      if (process.env.AKP_SOURCE_ANALYSIS_RUN_ONCE === "true")
        await runSourceAnalysisIfDue();
    }
  }
  // In its own time: a long book must not make it look stopped.
  const alive = setInterval(() => {
    void noteEventConsumerAlive(db, eventWorker.consumerName).catch(
      () => undefined,
    );
  }, WORKER_ALIVE_SECONDS * 1000);
  alive.unref();
  let failures = 0;
  for (;;) {
    try {
      if (!(await turn()))
        await new Promise((resolve) => setTimeout(resolve, 1000));
      failures = 0;
    } catch (error) {
      if (!isDatabaseOutage(error)) throw error;
      failures += 1;
      const waitMs = outageWaitMs(failures);
      process.stderr.write(
        `${JSON.stringify({ level: "warn", code: "DATABASE_UNREACHABLE", failures, waitMs })}\n`,
      );
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

/** One thing of what waits. False when nothing did. */
async function turn(): Promise<boolean> {
  const eventHandled = await eventWorker.runOnce();
  if (await applyNextSourceConnectorEvent(db)) return true;
  const assuranceWorkerId = `${workerId}:assurance`;
  const assurance = await claimNextAssuranceRun(db, assuranceWorkerId, 60);
  if (assurance) {
    await runClaimedAssuranceRun(db, assurance, assuranceWorkerId);
    return true;
  }
  if (Date.now() >= vectorsTurnAt) await continueVectors();
  const job = await claimNextIngestJob(db, workerId, 60);
  if (!job) {
    await runScheduledLintIfDue();
    await runProviderSyncIfDue();
    await runTicketWriteBackIfDue();
    await runSourceAnalysisIfDue();
    await runThemesIfDue();
    await readOutdatedAgainIfDue();
    return eventHandled || (await continueVectors());
  }
  await runClaimedJob(job);
  return true;
}

process.on("SIGTERM", async () => {
  eventWorker.stop();
  await db.close();
  process.exit(0);
});

try {
  const summary = await loop();
  if (summary) process.stdout.write(`${JSON.stringify(summary)}\n`);
} catch (error) {
  if (error instanceof WorkerDrainError) {
    process.stderr.write(`${JSON.stringify(error.summary)}\n`);
    process.exitCode = 1;
  } else if (
    error instanceof ManagedRepositoryUnavailableError ||
    error instanceof WorkerHaltError
  ) {
    const unavailable =
      error instanceof ManagedRepositoryUnavailableError
        ? error
        : error.cause instanceof ManagedRepositoryUnavailableError
          ? error.cause
          : null;
    process.stderr.write(
      `${JSON.stringify({
        level: "error",
        code: error.code,
        problems: unavailable?.problems ?? [],
        repair:
          "docs/runbooks/local-operations.md#managed-repository-maintenance-and-repair",
      })}\n`,
    );
    process.exitCode = 1;
  } else {
    throw error;
  }
} finally {
  await db.close();
}
