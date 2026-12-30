import { canTranscribe } from "../extractor-capabilities.js";
import { wantedVault } from "../wanted-vault.js";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  cancelIngestJob,
  findStandingIngestJob,
  insertIngestJobSubmittedEvent,
  insertReceivedIngestJob,
  listIngestJobEvents,
  listIngestJobs,
  loadModelRoleRows,
  sourcesWithoutModelWork,
  readIngestJob,
  retryIngestJob,
  vaultGovernancePolicyRules,
  withPostgresTransaction,
  type AppendOutboxEventInput,
  type Postgres,
  readLastIngestJobOfSource,
} from "@akp/postgres";
import {
  IngestRequest,
  ModelResidency,
  mostRestrictiveModelResidency,
  resolveGovernedActionDecision,
} from "@akp/contracts";
import type { ObjectStore } from "@akp/object-store";
import { z } from "zod";
import { detectUploadMedia, sanitizeUploadName } from "../upload-media.js";
import {
  actorOf,
  audit,
  hasSpaceAccess,
  hasUnrestrictedPathAccess,
  requirePermission,
  unrestrictedSpaceIdsForPermission,
} from "../auth.js";

async function allowedLocalSource(sourceUri: string): Promise<string | null> {
  if (/^https?:/i.test(sourceUri)) return null;
  let candidate: string;
  try {
    candidate = sourceUri.startsWith("file:")
      ? fileURLToPath(sourceUri)
      : sourceUri;
  } catch {
    return null;
  }
  const canonical = await realpath(path.resolve(candidate)).catch(() => null);
  if (!canonical) return null;
  const sourceStat = await stat(canonical).catch(() => null);
  if (!sourceStat?.isFile()) return null;
  const configuredRoots = process.env.AKP_INGEST_ROOTS;
  // Ingestion is deliberately fail-closed. An unset variable or an empty
  // path component must never expand to process.cwd() (or the cwd itself).
  if (!configuredRoots?.trim()) return null;
  const rootValues = configuredRoots
    .split(path.delimiter)
    .map((root) => root.trim());
  if (rootValues.length === 0 || rootValues.some((root) => root.length === 0)) {
    return null;
  }
  const roots = rootValues.map((root) => path.resolve(root));
  const inside = roots.some((root) => {
    const relative = path.relative(root, canonical);
    return (
      relative === "" ||
      (!relative.startsWith("..") && !path.isAbsolute(relative))
    );
  });
  return inside ? canonical : null;
}

/**
 * Operational job rows are pathless resources. Never echo the canonical
 * local source path or object-store key back to a caller, even when the
 * caller has whole-vault source:read access. The worker still receives the
 * immutable values from PostgreSQL; this boundary only shapes HTTP output.
 *
 * Keep this recursive because stage outputs and persisted job events contain
 * nested payloads written by several lifecycle stages. Unknown fields stay
 * intact so clients can inspect deterministic state without receiving raw
 * source routing details.
 */
function sanitizeOperationalPayload(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeOperationalPayload);
  if (typeof value === "string") {
    return value.replace(
      /(?:[A-Za-z]:[\\/]|\\\\|file:\/\/|\/(?:Users|home|tmp|var)\/)[^\s"']+/g,
      "[REDACTED_PATH]",
    );
  }
  // A date has no entries of its own: without this it would come out as {}.
  if (value instanceof Date) return value;
  if (!value || typeof value !== "object") return value;
  const sensitiveKeys =
    /^(?:source(?:uri|_uri|path|_path)|local(?:path|_path)|absolute(?:path|_path)|repository(?:path|_path)|object(?:key|_key)|key)$/i;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !sensitiveKeys.test(key))
      .map(([key, entry]) => [key, sanitizeOperationalPayload(entry)]),
  );
}

// Keep the route importable by lightweight health-test mocks that only expose
// the Postgres class. Production and integration paths resolve the real append
// helper on first use, still inside the caller's SQL transaction.
type AppendHelper = (typeof import("@akp/postgres"))["appendOutboxEvent"];
type AppendTarget = Parameters<AppendHelper>[0];
type ResolveVaultScope =
  (typeof import("@akp/postgres"))["resolveAuthorizedVaultScope"];
let outboxModule: Promise<typeof import("@akp/postgres")> | undefined;
async function appendEvent(
  client: AppendTarget,
  input: AppendOutboxEventInput,
): Promise<Awaited<ReturnType<AppendHelper>>> {
  const module = await (outboxModule ??= import("@akp/postgres"));
  return module.appendOutboxEvent(client, input);
}
async function resolveVaultScope(
  ...args: Parameters<ResolveVaultScope>
): Promise<Awaited<ReturnType<ResolveVaultScope>>> {
  const module = await (outboxModule ??= import("@akp/postgres"));
  return module.resolveAuthorizedVaultScope(...args);
}

type IngestPermission = "source:read" | "source:write";

/**
 * Jobs have no canonical knowledge path of their own. Resolve their vault
 * scope before reading or mutating them so an unrestricted membership in a
 * space cannot reach a private vault that was never granted to that actor.
 */
async function authorizedOperationalVaults(
  db: Postgres,
  actor: ReturnType<typeof actorOf>,
  permission: IngestPermission,
): Promise<{
  spaces: string[];
  vaultIds: string[];
  accessByVault: Awaited<ReturnType<ResolveVaultScope>>["accessByVault"];
}> {
  const spaces = unrestrictedSpaceIdsForPermission(actor, permission);
  const accessByVault: Awaited<ReturnType<ResolveVaultScope>>["accessByVault"] =
    {};
  if (!actor || spaces.length === 0) {
    return { spaces, vaultIds: [], accessByVault };
  }
  const vaultIds = new Set<string>();
  await Promise.all(
    spaces.map(async (spaceId) => {
      try {
        const scope = await resolveVaultScope(db, {
          userId: actor.id,
          spaceId,
          permission,
          federated: true,
        });
        scope.vaultIds.forEach((vaultId) => {
          const access = scope.accessByVault[vaultId];
          // Job endpoints do not carry a knowledge path. Only a whole-vault
          // grant can safely authorize them; prefix-scoped grants remain
          // usable for path-bearing APIs.
          if (access?.pathPrefix === null) {
            vaultIds.add(vaultId);
            accessByVault[vaultId] = access;
          }
        });
      } catch {
        // A private vault without an explicit grant remains invisible.
      }
    }),
  );
  // An agent works in one base, whatever else its person can reach.
  if (actor.principalKind === "AGENT_PROCESS")
    return {
      spaces,
      vaultIds: [...vaultIds].filter((id) => id === actor.principalVaultId),
      accessByVault,
    };
  return { spaces, vaultIds: [...vaultIds], accessByVault };
}

/**
 * Whether the caller may add sources to the whole vault. Returns the HTTP
 * refusal, or null when the target is writable.
 */
async function refuseIngestTarget(
  db: Postgres,
  request: FastifyRequest,
  target: { spaceId: string; vaultId: string },
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  const reply = (status: number, body: Record<string, unknown>) => ({
    status,
    body,
  });
  if (!hasSpaceAccess(actorOf(request), target.spaceId, "source:write")) {
    return reply(403, { code: "SPACE_ACCESS_DENIED" });
  }
  if (
    !hasUnrestrictedPathAccess(actorOf(request), target.spaceId, "source:write")
  ) {
    return reply(403, { code: "PATH_SCOPE_DENIED" });
  }
  const actor = actorOf(request);
  if (!actor) return reply(401, { code: "AUTH_REQUIRED" });
  if (actor.principalKind === "AGENT_PROCESS") {
    if (actor.principalVaultId !== target.vaultId)
      return reply(403, { code: "PRINCIPAL_VAULT_SCOPE_DENIED" });
    const granted = resolveGovernedActionDecision(
      await vaultGovernancePolicyRules(db.pool, target.vaultId),
      "AGENT_SOURCE_SUBMISSION",
      actor.principalId,
    );
    if (granted !== "ALLOW")
      return reply(403, {
        code: "TEAM_POLICY_DENIED",
        action: "AGENT_SOURCE_SUBMISSION",
      });
  }
  try {
    const scope = await resolveVaultScope(db, {
      userId: actor.id,
      spaceId: target.spaceId,
      permission: "source:write",
      vaultId: target.vaultId,
      vaultIds: [target.vaultId],
      federated: false,
    });
    const access = scope.accessByVault[target.vaultId];
    if (!access) throw new Error("VAULT_ACCESS_DENIED");
    if (access.pathPrefix !== null) throw new Error("PATH_SCOPE_DENIED");
  } catch (error) {
    return reply(403, {
      code: error instanceof Error ? error.message : "VAULT_ACCESS_DENIED",
    });
  }
  return null;
}

/** The documents one request gives to a model; another one goes on. */
const READ_AGAIN_AT_ONCE = 200;

/** Asks for another reading of a source, as it was asked for last. */
async function enqueueReadAgain(
  db: Postgres,
  request: FastifyRequest,
  last: { payload: Record<string, unknown>; source_uri: string },
): Promise<string> {
  const {
    upload,
    readAgain: _again,
    readAgainFor: _for,
    idempotencyKey: _key,
    ...asked
  } = last.payload;
  return enqueueIngestJob(
    db,
    request,
    IngestRequest.parse(asked),
    last.source_uri,
    { ...(upload ? { upload } : {}), readAgain: true },
  );
}

/**
 * Queues one ingest job with its outbox events and audit record. Local paths
 * and uploaded objects share this single path into the pipeline.
 */
async function enqueueIngestJob(
  db: Postgres,
  request: FastifyRequest,
  ingest: IngestRequest,
  sourceUri: string,
  extraPayload: Record<string, unknown> = {},
): Promise<string> {
  const effectiveModelResidency = mostRestrictiveModelResidency(
    ingest.modelResidency ?? "EXTERNAL_ALLOWED",
    ingest.documentIntelligence?.privacyPolicy === "LOCAL_ONLY"
      ? "LOCAL_ONLY"
      : "EXTERNAL_ALLOWED",
  );
  const id = randomUUID();
  const payload = {
    ...ingest,
    modelResidency: effectiveModelResidency,
    sourceUri,
    ...extraPayload,
  };
  const actorId = actorOf(request)?.id;
  await withPostgresTransaction(db, async (client) => {
    await insertReceivedIngestJob(client, {
      id,
      spaceId: ingest.spaceId,
      vaultId: ingest.vaultId,
      sourceUri,
      payloadJson: JSON.stringify(payload),
      createdBy: actorId ?? null,
    });
    await insertIngestJobSubmittedEvent(client, {
      jobId: id,
      payloadJson: JSON.stringify({
        sourceUri: sourceUri,
        documentIntelligence: ingest.documentIntelligence ?? null,
        modelResidency: effectiveModelResidency,
      }),
    });
    const registered = await appendEvent(client, {
      eventType: "SourceRegistered",
      resourceId: id,
      spaceId: ingest.spaceId,
      vaultId: ingest.vaultId,
      correlationId: id,
      payload: {
        jobId: id,
        sourceUri: sourceUri,
        title: ingest.title ?? null,
        mediaType: ingest.mediaType ?? null,
        modelResidency: effectiveModelResidency,
      },
    });
    await appendEvent(client, {
      eventType: "ExtractionRequested",
      resourceId: id,
      spaceId: ingest.spaceId,
      vaultId: ingest.vaultId,
      correlationId: id,
      causationId: registered.eventId,
      payload: {
        jobId: id,
        sourceUri: sourceUri,
        expectedSha256: ingest.expectedSha256 ?? null,
        documentIntelligence: ingest.documentIntelligence ?? null,
        modelResidency: effectiveModelResidency,
      },
    });
  });
  await audit(
    db,
    request,
    "ingest.submit",
    "ingest_job",
    id,
    {
      vaultId: ingest.vaultId,
      sourceUri: sourceUri,
      documentIntelligence: ingest.documentIntelligence ?? null,
      modelResidency: effectiveModelResidency,
    },
    ingest.spaceId,
  );

  return id;
}

const UploadQuery = z
  .object({
    spaceId: z.string().guid(),
    vaultId: z.string().guid(),
    fileName: z.string().min(1).max(255),
    title: z.string().trim().min(1).max(300).optional(),
    modelResidency: ModelResidency.optional(),
    costPolicy: z.enum(["NO_PAID", "STANDARD", "QUALITY"]).optional(),
    skipExisting: z.enum(["true", "false"]).optional(),
  })
  .strict();

/** Upload size cap; files above it should be captured below an ingest root. */
export function uploadMaxBytes(env: NodeJS.ProcessEnv = process.env): number {
  const configured = Number(env.AKP_UPLOAD_MAX_BYTES ?? 50 * 1024 * 1024);
  return Number.isSafeInteger(configured) && configured > 0
    ? Math.min(configured, 512 * 1024 * 1024)
    : 50 * 1024 * 1024;
}

export function registerIngestRoutes(
  app: FastifyInstance,
  db: Postgres,
  rawStore?: ObjectStore,
): void {
  const maxBytes = uploadMaxBytes();
  // Uploads arrive as the raw file body, so this route alone accepts
  // application/octet-stream, up to the upload cap.
  void app.register(async (uploads) => {
    uploads.addContentTypeParser(
      "application/octet-stream",
      { parseAs: "buffer", bodyLimit: maxBytes },
      (_request, body, done) => done(null, body),
    );
    uploads.post<{ Querystring: Record<string, string> }>(
      "/v1/ingest/upload",
      { preHandler: requirePermission("source:write"), bodyLimit: maxBytes },
      async (request, reply) => {
        const query = UploadQuery.safeParse(request.query);
        if (!query.success)
          return reply.code(400).send({ code: "INVALID_UPLOAD_REQUEST" });
        const refused = await refuseIngestTarget(db, request, query.data);
        if (refused) return reply.code(refused.status).send(refused.body);
        if (!rawStore)
          return reply.code(503).send({ code: "RAW_STORE_UNAVAILABLE" });
        const body = request.body;
        if (!Buffer.isBuffer(body) || body.length === 0)
          return reply.code(400).send({ code: "UPLOAD_EMPTY" });
        const fileName = sanitizeUploadName(query.data.fileName);
        const media = detectUploadMedia(body, fileName);
        if (!media)
          return reply.code(415).send({ code: "UPLOAD_MEDIA_NOT_ACCEPTED" });
        // Said now, and not after five attempts in the queue.
        if (media.mediaType.startsWith("audio/") && !(await canTranscribe()))
          return reply.code(415).send({ code: "TRANSCRIPTION_NOT_CONFIGURED" });
        const raw = await rawStore.putImmutable({
          stream: Readable.from(body),
          mediaType: media.mediaType,
        });
        const sourceUri = `akp-upload:${raw.sha256}`;
        const stored = {
          sha256: raw.sha256,
          bytes: raw.bytes,
          mediaType: media.mediaType,
        };
        const standing =
          query.data.skipExisting === "true"
            ? await findStandingIngestJob(db.pool, {
                vaultId: query.data.vaultId,
                sourceUri,
              })
            : null;
        if (standing)
          return reply.code(200).send({
            jobId: standing.id,
            state: standing.state,
            alreadyAdded: true,
            ...stored,
          });
        const ingest = IngestRequest.parse({
          spaceId: query.data.spaceId,
          vaultId: query.data.vaultId,
          sourceUri,
          expectedSha256: raw.sha256,
          title: query.data.title ?? fileName,
          mediaType: media.mediaType,
          ...(query.data.modelResidency
            ? { modelResidency: query.data.modelResidency }
            : {}),
          // NO_PAID binds every later model stage of this source, not only
          // extraction (see source-model-residency in the worker).
          ...(query.data.costPolicy
            ? { documentIntelligence: { costPolicy: query.data.costPolicy } }
            : {}),
        });
        const jobId = await enqueueIngestJob(db, request, ingest, sourceUri, {
          upload: {
            sha256: raw.sha256,
            bytes: raw.bytes,
            originalName: fileName,
          },
        });
        return reply.code(202).send({
          jobId,
          state: "RECEIVED",
          alreadyAdded: false,
          ...stored,
        });
      },
    );
  });

  app.post(
    "/v1/ingest",
    { preHandler: requirePermission("source:write") },
    async (request, reply) => {
      const parsed = IngestRequest.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_INGEST_REQUEST",
          issues: parsed.error.issues,
        });
      }
      const refused = await refuseIngestTarget(db, request, parsed.data);
      if (refused) return reply.code(refused.status).send(refused.body);
      const canonicalSource = await allowedLocalSource(parsed.data.sourceUri);
      if (!canonicalSource) {
        return reply.code(403).send({
          code: "SOURCE_PATH_NOT_ALLOWED",
          guidance:
            "Capture the source below an AKP_INGEST_ROOTS directory before ingestion.",
        });
      }

      const id = await enqueueIngestJob(
        db,
        request,
        parsed.data,
        canonicalSource,
      );
      return reply.code(202).send({ jobId: id, state: "RECEIVED" });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/v1/ingest/:id",
    { preHandler: requirePermission("source:read") },
    async (request, reply) => {
      const scope = await authorizedOperationalVaults(
        db,
        actorOf(request),
        "source:read",
      );
      const row = await readIngestJob(db, {
        jobId: request.params.id,
        spaceIds: scope.spaces,
        vaultIds: scope.vaultIds,
      });
      if (!row) return reply.code(404).send({ code: "JOB_NOT_FOUND" });
      const events = await listIngestJobEvents(db, request.params.id);
      const job = sanitizeOperationalPayload(row) as Record<string, unknown>;
      return {
        ...job,
        events: sanitizeOperationalPayload(events),
      };
    },
  );

  app.get(
    "/v1/ingest",
    { preHandler: requirePermission("source:read") },
    async (request, reply) => {
      const vaultId = wantedVault(request.query);
      if (vaultId === undefined)
        return reply.code(400).send({ code: "INVALID_REQUEST" });
      const scope = await authorizedOperationalVaults(
        db,
        actorOf(request),
        "source:read",
      );
      const jobs = await listIngestJobs(db, {
        spaceIds: scope.spaces,
        vaultIds: scope.vaultIds.filter((id) => !vaultId || id === vaultId),
      });
      return { jobs: sanitizeOperationalPayload(jobs) };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/v1/ingest/:id/cancel",
    { preHandler: requirePermission("source:write") },
    async (request, reply) => {
      const scope = await authorizedOperationalVaults(
        db,
        actorOf(request),
        "source:write",
      );
      const cancelled = await cancelIngestJob(db, {
        jobId: request.params.id,
        spaceIds: scope.spaces,
        vaultIds: scope.vaultIds,
      });
      if (!cancelled)
        return reply.code(409).send({ code: "JOB_NOT_CANCELLABLE" });
      await audit(
        db,
        request,
        "ingest.cancel",
        "ingest_job",
        request.params.id,
        { vaultId: String(cancelled.vault_id) },
        String(cancelled.space_id),
      );
      return cancelled;
    },
  );

  app.post<{ Params: { id: string } }>(
    "/v1/ingest/:id/retry",
    { preHandler: requirePermission("source:write") },
    async (request, reply) => {
      const scope = await authorizedOperationalVaults(
        db,
        actorOf(request),
        "source:write",
      );
      const retried = await retryIngestJob(db, {
        jobId: request.params.id,
        spaceIds: scope.spaces,
        vaultIds: scope.vaultIds,
      });
      if (!retried) return reply.code(409).send({ code: "JOB_NOT_RETRYABLE" });
      await audit(
        db,
        request,
        "ingest.retry",
        "ingest_job",
        request.params.id,
        { vaultId: String(retried.vault_id) },
        String(retried.space_id),
      );
      return retried;
    },
  );

  // Reading improves, and a first reading can go wrong: the same original is
  // read again and what changes becomes a proposal over its document.
  app.post<{ Params: { id: string } }>(
    "/v1/sources/:id/read-again",
    { preHandler: requirePermission("source:write") },
    async (request, reply) => {
      if (!z.guid().safeParse(request.params.id).success)
        return reply.code(400).send({ code: "INVALID_SOURCE_ID" });
      const scope = await authorizedOperationalVaults(
        db,
        actorOf(request),
        "source:write",
      );
      const last = await readLastIngestJobOfSource(db, {
        sourceId: request.params.id,
        spaceIds: scope.spaces,
        vaultIds: scope.vaultIds,
      });
      if (!last) return reply.code(404).send({ code: "SOURCE_NOT_FOUND" });
      const refused = await refuseIngestTarget(db, request, {
        spaceId: last.space_id,
        vaultId: last.vault_id,
      });
      if (refused) return reply.code(refused.status).send(refused.body);
      if (last.standing)
        return reply.code(409).send({
          code:
            last.standing === "READING"
              ? "SOURCE_BEING_READ"
              : "SOURCE_PROPOSAL_WAITING",
        });
      const jobId = await enqueueReadAgain(db, request, last);
      await audit(
        db,
        request,
        "source.read_again",
        "source",
        request.params.id,
        { vaultId: last.vault_id, jobId },
        last.space_id,
      );
      return reply.code(202).send({ jobId, state: "RECEIVED" });
    },
  );

  // A model chosen today did nothing for the documents of yesterday. They are
  // read again for it when somebody asks, because it may be paid for.
  app.post<{ Params: { spaceId: string; role: string } }>(
    "/v1/spaces/:spaceId/model-roles/:role/read-again",
    { preHandler: requirePermission("admin") },
    async (request, reply) => {
      const { spaceId, role } = request.params;
      const spaceIds = unrestrictedSpaceIdsForPermission(
        actorOf(request),
        "admin",
      );
      if (!spaceIds.includes(spaceId))
        return reply.code(404).send({ code: "SPACE_NOT_FOUND" });
      if (!["IMAGE_READER", "RELATION_EXTRACTOR"].includes(role))
        return reply.code(404).send({ code: "MODEL_ROLE_NOT_FOUND" });
      if (!(await loadModelRoleRows(db, spaceId)).some((r) => r.role === role))
        return reply.code(409).send({ code: "MODEL_ROLE_WITHOUT_MODEL" });
      let asked = 0;
      let refused: { status: number; body: unknown } | null = null;
      for (const { sourceId, vaultId } of await sourcesWithoutModelWork(db, {
        spaceId,
        role,
        limit: READ_AGAIN_AT_ONCE,
      })) {
        const last = await readLastIngestJobOfSource(db, {
          sourceId,
          spaceIds: [spaceId],
          vaultIds: [vaultId],
        });
        if (!last || last.standing) continue;
        const no = await refuseIngestTarget(db, request, { spaceId, vaultId });
        if (no) {
          refused = no;
          continue;
        }
        await enqueueReadAgain(db, request, last);
        asked += 1;
      }
      if (!asked && refused)
        return reply.code(refused.status).send(refused.body);
      await audit(
        db,
        request,
        "space.model_role.read_again",
        "space",
        spaceId,
        { role, asked },
        spaceId,
      );
      return reply.code(202).send({ asked });
    },
  );
}
