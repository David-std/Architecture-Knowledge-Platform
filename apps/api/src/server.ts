import { registerRetrievalSettingsRoutes } from "./routes/retrieval-settings.js";
import { registerModelRoleRoutes } from "./routes/model-roles.js";
import { registerSourceScreeningRoutes } from "./routes/source-screening.js";
import { createSpaceWriterResolver } from "./model-roles.js";
import "./instrumentation.js";
import { config } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadApiRuntimeConfig } from "./runtime-config.js";
import Fastify from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import {
  Postgres,
  claimContextFabricNode,
  resolveContextFabricIdentity,
} from "@akp/postgres";
import { MinioObjectStore, type ObjectStore } from "@akp/object-store";
import {
  OpenTelemetryBridge,
  shutdownOpenTelemetry,
  type ActiveTrace,
} from "@akp/observability";
import {
  CONTEXTUAL_CROSS_ENCODER_DEFAULT_SUPPORT_SCORE,
  ContextualCrossEncoderEvidenceVerifier,
  DeterministicQueryDecomposer,
  LayeredEvidenceAdmissionPipeline,
  LocalMultilingualQaEvidenceVerifier,
  LocalBgeCrossEncoderReranker,
  type BoundedCrossEncoderPort,
  OpenAICompatibleEvidenceReader,
  OpenAICompatibleQueryTranslator,
  QueryConditionedSemanticEvidenceReader,
  ReaderEvidenceVerifier,
  type GovernedLayeredPropositionPort,
  type LayeredEvidenceAdmissionEvaluator,
  type QueryConditionedEvidenceVerifier,
  type QueryConditionedEvidenceVerifierMode,
  type QueryTransformerPort,
  type Tokenizer,
} from "@akp/retrieval";
import {
  registerSearchRoutes,
  warmUpRetrievalModels,
  type S2ContextPhaseTiming,
} from "./routes/search.js";
import type { S2AdmissionShadowObservation } from "./s2-admission-shadow.js";
import { registerIngestRoutes } from "./routes/ingest.js";
import { registerKnowledgeRoutes } from "./routes/knowledge.js";
import { registerSourceOriginalRoutes } from "./routes/source-original.js";
import { registerSourceClassificationRoutes } from "./routes/source-classification.js";
import { registerReviewRoutes } from "./routes/reviews.js";
import { registerEvaluationRoutes } from "./routes/evaluation.js";
import { registerProjectRoutes } from "./routes/projects.js";
import { registerSessionRoutes } from "./routes/sessions.js";
import { registerContextFabricRoutes } from "./routes/context-fabric.js";
import { registerDecisionWorkflowRoutes } from "./routes/decision-workflow.js";
import { registerWorkspacePresenceRoutes } from "./routes/workspace-presence.js";
import { registerGovernanceRoutes } from "./routes/governance.js";
import { registerProviderTaskRoutes } from "./routes/provider-tasks.js";
import { registerOperatorRoutes } from "./routes/operator.js";
import { registerAuthentication } from "./auth.js";
import { registerWriteIdempotency } from "./idempotency.js";
import { registerWebAuthRoutes } from "./routes/web-auth.js";
import { registerSchemaGovernanceRoutes } from "./routes/schema-governance.js";
import { registerProfileActivationRoutes } from "./routes/profile-activation.js";
import { registerProfileGovernanceRoutes } from "./routes/profile-governance.js";
import { registerErrorBookRoutes } from "./routes/error-book.js";
import { registerAuditRoutes } from "./routes/audit.js";
import { registerAuditExportRoutes } from "./routes/audit-export.js";
import { registerInteroperabilityRoutes } from "./routes/interoperability.js";
import { registerCodeGraphRoutes } from "./routes/code-graph.js";
import { registerCodeKnowledgeLinkRoutes } from "./routes/code-knowledge-links.js";
import { registerTemporalTruthRoutes } from "./routes/temporal-truth.js";
import { registerAssuranceRoutes } from "./routes/assurance.js";
import { registerSourceConnectorRoutes } from "./routes/source-connectors.js";
import { createS2ReviewedSourcePropositionPort } from "./s2-reviewed-source-proposition-service.js";
import { registerS2ReviewedPropositionRoutes } from "./routes/s2-reviewed-propositions.js";
import { registerS2ReviewedWriterAuditRoutes } from "./routes/s2-writer-claims.js";
import {
  registerS2NativeReviewedWriterRoutes,
  type S2PrivateShadowReviewSink,
} from "./routes/s2-native-writer.js";
import { registerS2SourceDiscoveryWriterRoutes } from "./routes/s2-source-discovery-writer.js";
import { registerAnswerRoutes } from "./routes/answer.js";
import { AnthropicAnswerWriter } from "./answer-writer-anthropic.js";
import type {
  S2G25DualSemanticResult,
  S2G25SemanticModel,
} from "@akp/evaluation";
import {
  PinnedOllamaAnswerWriter,
  type AnswerWriterProvider,
} from "./answer-writer-ollama.js";

config({
  path: path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../.env",
  ),
});

export interface ApiServerDependencies {
  /** DEV-only fixed-schema context stage telemetry; never part of public response. */
  contextPhaseTimingSink?: (timing: S2ContextPhaseTiming) => void;
  /** Explicit evaluation-only sink; absent in normal deployment. */
  s2AdmissionShadowSink?: (record: S2AdmissionShadowObservation) => void;
  contextTokenizer?: Tokenizer;
  queryTransformer?: QueryTransformerPort;
  /** Optional injected relevance-only model for controlled experiments. */
  crossEncoderReranker?: BoundedCrossEncoderPort;
  evidenceVerifier?: QueryConditionedEvidenceVerifier;
  evidenceVerifierMode?: QueryConditionedEvidenceVerifierMode;
  evidenceVerifierMaxCandidates?: number;
  evidenceAdmissionPipeline?: LayeredEvidenceAdmissionEvaluator;
  /** Service-owned, permission-checked SOURCE projection port; never user JSON. */
  governedPropositionPort?: GovernedLayeredPropositionPort;
  /** Deliberate evaluation-only dependency; NEVER promotes evidence to production. */
  s2AtomicWriterProvider?: AnswerWriterProvider;
  /** Trusted in-process review collector; only ever invoked under 3 opt-in flags
   * after the second SOURCE and ACL check, never exposed by HTTP. */
  s2PrivateShadowReviewSink?: S2PrivateShadowReviewSink;
  /** Explicitly injected, pinned G25 evaluators. Never configured by a request. */
  s2G25SemanticReviewers?: readonly S2G25SemanticModel[];
  /** Aggregate-only private sink for opt-in, non-admitting G25 observations. */
  s2G25PrivateSink?: (result: S2G25DualSemanticResult) => Promise<void> | void;
  /** Pinned Writer for POST /v1/answer; when absent the route is not registered
   * unless AKP_ANSWER_ENABLED=true configures the local pinned Writer. */
  answerWriterProvider?: AnswerWriterProvider;
  /** Immutable raw source store; defaults to the configured MinIO bucket. */
  rawObjectStore?: ObjectStore;
}

export function buildServer(dependencies: ApiServerDependencies = {}) {
  const runtimeConfig = loadApiRuntimeConfig();
  const runtimeEvidenceVerifier =
    dependencies.evidenceVerifier ??
    (runtimeConfig.evidenceVerifierProvider === "local-multilingual-qa"
      ? new LocalMultilingualQaEvidenceVerifier({
          minimumSupportScore:
            runtimeConfig.evidenceVerifierMinimumSupportScore as number,
          localFilesOnly: runtimeConfig.evidenceVerifierLocalFilesOnly,
        })
      : runtimeConfig.evidenceVerifierProvider === "contextual-cross-encoder"
        ? new ContextualCrossEncoderEvidenceVerifier({
            minimumSupportScore:
              runtimeConfig.evidenceVerifierMinimumSupportScore ??
              CONTEXTUAL_CROSS_ENCODER_DEFAULT_SUPPORT_SCORE,
            localFilesOnly: runtimeConfig.evidenceVerifierLocalFilesOnly,
          })
        : runtimeConfig.evidenceReader
          ? new ReaderEvidenceVerifier({
              reader: new OpenAICompatibleEvidenceReader({
                baseUrl: runtimeConfig.evidenceReader.baseUrl,
                model: runtimeConfig.evidenceReader.model,
                timeoutMs: runtimeConfig.evidenceReader.timeoutMs,
                maxOutputTokens: runtimeConfig.evidenceReader.maxOutputTokens,
                ...(runtimeConfig.evidenceReader.reasoningEffort
                  ? {
                      reasoningEffort:
                        runtimeConfig.evidenceReader.reasoningEffort,
                    }
                  : {}),
                jsonResponseFormat:
                  runtimeConfig.evidenceReader.jsonResponseFormat,
                structuredResponseSchema:
                  runtimeConfig.evidenceReader.structuredResponseSchema,
                ...(runtimeConfig.evidenceReader.apiKey
                  ? { apiKey: runtimeConfig.evidenceReader.apiKey }
                  : {}),
              }),
              shortlist: new ContextualCrossEncoderEvidenceVerifier({
                minimumSupportScore:
                  CONTEXTUAL_CROSS_ENCODER_DEFAULT_SUPPORT_SCORE,
                localFilesOnly: runtimeConfig.evidenceVerifierLocalFilesOnly,
              }),
              shortlistSize: runtimeConfig.evidenceReader.shortlistSize,
              adaptiveMaxCandidates:
                runtimeConfig.evidenceReader.adaptiveMaxCandidates,
              shortlistStrategy: runtimeConfig.evidenceReader.shortlistStrategy,
              confirmQuoteSufficiency:
                runtimeConfig.evidenceReader.confirmQuoteSufficiency,
              retryUnboundValueOnce:
                runtimeConfig.evidenceReader.retryUnboundValueOnce,
            })
          : undefined);
  // LAYERED admits only through the layered pipeline; the configured reader
  // verifier becomes its semantic layer and fails closed on timeout/error.
  const evidenceAdmissionPipeline =
    dependencies.evidenceAdmissionPipeline ??
    ((dependencies.evidenceVerifierMode ??
      runtimeConfig.evidenceVerifierMode) === "LAYERED" &&
    runtimeEvidenceVerifier
      ? new LayeredEvidenceAdmissionPipeline({
          semanticReader: new QueryConditionedSemanticEvidenceReader({
            verifier: runtimeEvidenceVerifier,
            timeoutMs: runtimeConfig.evidenceAdmissionTimeoutMs,
          }),
        })
      : undefined);
  const ownedRuntimeEvidenceVerifier =
    dependencies.evidenceVerifier === undefined &&
    (runtimeEvidenceVerifier instanceof LocalMultilingualQaEvidenceVerifier ||
      runtimeEvidenceVerifier instanceof
        ContextualCrossEncoderEvidenceVerifier ||
      runtimeEvidenceVerifier instanceof ReaderEvidenceVerifier)
      ? runtimeEvidenceVerifier
      : null;
  const app = Fastify({
    logger: process.env.NODE_ENV !== "test",
    bodyLimit: 10 * 1024 * 1024,
    requestTimeout: 30_000,
  });
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const db = new Postgres(databaseUrl, {
    onIdleClientError: (error) => {
      app.log.error({ err: error }, "PostgreSQL idle client disconnected");
    },
  });
  const rawStoreConfig = [
    process.env.AKP_RAW_ENDPOINT,
    process.env.AKP_RAW_ACCESS_KEY,
    process.env.AKP_RAW_SECRET_KEY,
    process.env.AKP_RAW_BUCKET,
  ];
  const rawObjectStore =
    dependencies.rawObjectStore ??
    (rawStoreConfig.every((value): value is string => Boolean(value?.trim()))
      ? new MinioObjectStore({
          endpoint: process.env.AKP_RAW_ENDPOINT as string,
          accessKey: process.env.AKP_RAW_ACCESS_KEY as string,
          secretKey: process.env.AKP_RAW_SECRET_KEY as string,
          bucket: process.env.AKP_RAW_BUCKET as string,
        })
      : undefined);
  const s2ReviewedSourceEnabled =
    process.env.AKP_S2_REVIEWED_SOURCE_ENABLED === "true";
  if (s2ReviewedSourceEnabled && !rawObjectStore) {
    throw new Error("S2_REVIEWED_SOURCE_REQUIRES_RAW_STORE");
  }
  const governedPropositionPort =
    dependencies.governedPropositionPort ??
    (s2ReviewedSourceEnabled && rawObjectStore
      ? createS2ReviewedSourcePropositionPort(db, rawObjectStore)
      : undefined);
  const telemetry = new OpenTelemetryBridge();
  const requestTraces = new Map<
    string,
    { trace: ActiveTrace; started: number }
  >();
  const ingestTraces = new Map<string, ActiveTrace>();

  app.addHook("onRequest", async (request) => {
    const requestPath = request.url.split("?")[0] ?? request.url;
    requestTraces.set(request.id, {
      trace: telemetry.startTrace("http.request", {
        "http.request.method": request.method,
        "url.path": requestPath,
      }),
      started: performance.now(),
    });
    if (request.method === "POST" && requestPath === "/v1/ingest") {
      ingestTraces.set(
        request.id,
        telemetry.startTrace("ingest.receive", {
          "akp.ingest.operation": "receive",
        }),
      );
    }
  });
  app.addHook("onError", async (request, _reply, error) => {
    requestTraces.get(request.id)?.trace.fail(error);
    ingestTraces.get(request.id)?.fail(error);
  });
  app.addHook("onResponse", async (request, reply) => {
    const active = requestTraces.get(request.id);
    if (active) {
      telemetry.histogram(
        "akp.http.server.duration",
        performance.now() - active.started,
        {
          method: request.method,
          status: String(reply.statusCode),
        },
      );
      active.trace.end({ "http.response.status_code": reply.statusCode });
      requestTraces.delete(request.id);
    }
    const ingestTrace = ingestTraces.get(request.id);
    if (ingestTrace) {
      const accepted = reply.statusCode === 202;
      if (accepted) {
        telemetry.counter("ingest_jobs_total", 1, { state: "RECEIVED" });
      }
      ingestTrace.end({
        "http.response.status_code": reply.statusCode,
        "akp.ingest.accepted": accepted,
      });
      ingestTraces.delete(request.id);
    }
  });

  app.setErrorHandler((error, request, reply) => {
    const errorCode = (error as { code?: unknown }).code;
    if (errorCode === "22P02") {
      return reply.code(400).send({
        code: "INVALID_IDENTIFIER",
        message: "The requested identifier has an invalid format.",
      });
    }
    request.log.error(error);
    const statusCode = Number((error as { statusCode?: unknown }).statusCode);
    const status =
      Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 500
        ? statusCode
        : 500;
    const candidateCode =
      typeof errorCode === "string" &&
      /^[A-Z][A-Z0-9_:-]{1,80}$/.test(errorCode)
        ? errorCode
        : null;
    const code =
      status < 500 && candidateCode ? candidateCode : "INTERNAL_ERROR";
    return reply.code(status).send({
      code,
      ...(status < 500
        ? { message: "The request could not be completed." }
        : { message: "The request could not be completed safely." }),
    });
  });

  void app.register(cors, {
    origin: (
      process.env.AKP_CORS_ORIGINS ??
      "http://127.0.0.1:3000,http://localhost:3000"
    )
      .split(",")
      .map((origin) => origin.trim()),
    methods: ["GET", "POST", "OPTIONS"],
    credentials: true,
  });
  void app.register(rateLimit, {
    max: runtimeConfig.rateLimitMax,
    timeWindow: "1 minute",
  });

  app.get("/health/liveness", async () => ({ status: "UP" }));
  app.get("/health/readiness", async (_request, reply) => {
    const probe = async (url: string): Promise<boolean> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      try {
        const response = await fetch(url, { signal: controller.signal });
        return response.ok;
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
      }
    };
    const [database, rawObjectStore, extractor] = await Promise.all([
      db.health().catch(() => false),
      probe(
        `${process.env.AKP_RAW_ENDPOINT ?? "http://127.0.0.1:19000"}/minio/health/live`,
      ),
      probe(
        `${process.env.AKP_EXTRACTOR_URL ?? "http://127.0.0.1:8090"}/health`,
      ),
    ]);
    const health = { database, rawObjectStore, extractor };
    if (!Object.values(health).every(Boolean)) {
      return reply.code(503).send({ status: "DOWN", ...health });
    }
    return { status: "UP", ...health };
  });

  registerAuthentication(app, db);
  registerWriteIdempotency(app, db);
  registerWebAuthRoutes(app, db);
  registerSchemaGovernanceRoutes(app, db);
  registerProfileActivationRoutes(app, db);
  registerProfileGovernanceRoutes(app, db);
  registerErrorBookRoutes(app, db);
  registerAuditRoutes(app, db);
  registerAuditExportRoutes(app, db, rawObjectStore);
  registerInteroperabilityRoutes(app, db);
  registerCodeGraphRoutes(app, db);
  registerCodeKnowledgeLinkRoutes(app, db);
  registerTemporalTruthRoutes(app, db);
  registerAssuranceRoutes(app, db);
  registerSourceConnectorRoutes(app, db);
  const sourceDiscoveryShadowEnabled =
    process.env.AKP_S2_SOURCE_DISCOVERY_SHADOW_ENABLED === "true";
  const nativeWriterEnabled =
    process.env.AKP_S2_ATOMIC_WRITER_EVAL_ENABLED === "true";
  // The reviewed Writer and the separately guarded SOURCE discovery shadow
  // may each opt into the local Writer. Neither flag admits evidence.
  if (
    nativeWriterEnabled &&
    !s2ReviewedSourceEnabled &&
    !sourceDiscoveryShadowEnabled
  )
    throw new Error("S2_ATOMIC_WRITER_REQUIRES_REVIEWED_SOURCE");
  // A diagnostic on an unreviewed question can never stand on its own:
  // the authenticated native Writer and original SOURCE review must both be
  // explicitly enabled, or construction fails before any route is installed.
  if (
    process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED === "true" &&
    (process.env.AKP_S2_ATOMIC_WRITER_EVAL_ENABLED !== "true" ||
      !s2ReviewedSourceEnabled ||
      !rawObjectStore ||
      !governedPropositionPort)
  )
    throw new Error("S2_SOURCE_ANCHORED_SHADOW_REQUIRES_GOVERNED_WRITER");
  // Private full-text shadow capture requires a trusted in-process sink.
  // Never silently treat a requested capture as enabled without the model,
  // SOURCE scope and operator-owned receiving dependency.
  if (
    process.env.AKP_S2_PRIVATE_SHADOW_REVIEW_CAPTURE_ENABLED === "true" &&
    (process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED !== "true" ||
      process.env.AKP_S2_ATOMIC_WRITER_EVAL_ENABLED !== "true" ||
      !dependencies.s2PrivateShadowReviewSink)
  )
    throw new Error("S2_PRIVATE_SHADOW_REVIEW_REQUIRES_TRUSTED_SINK");

  if (
    sourceDiscoveryShadowEnabled &&
    (!nativeWriterEnabled || !rawObjectStore)
  ) {
    throw new Error("S2_SOURCE_DISCOVERY_SHADOW_REQUIRES_RAW_STORE_AND_WRITER");
  }
  const s2WriterProvider =
    nativeWriterEnabled &&
    (s2ReviewedSourceEnabled || sourceDiscoveryShadowEnabled)
      ? (dependencies.s2AtomicWriterProvider ??
        new PinnedOllamaAnswerWriter({
          model: process.env.AKP_S2_ATOMIC_WRITER_MODEL ?? "",
          modelDigestSha256: process.env.AKP_S2_ATOMIC_WRITER_DIGEST ?? "",
          codeCommitSha: process.env.AKP_BUILD_COMMIT_SHA ?? "",
        }))
      : undefined;
  if (
    process.env.AKP_S2_G25_LIVE_SOURCE_SHADOW_ENABLED === "true" &&
    (!sourceDiscoveryShadowEnabled ||
      !nativeWriterEnabled ||
      !rawObjectStore ||
      !dependencies.s2G25SemanticReviewers ||
      !dependencies.s2G25PrivateSink)
  )
    throw new Error(
      "S2_G25_LIVE_SOURCE_SHADOW_REQUIRES_GOVERNED_SOURCE_WRITER",
    );
  if (sourceDiscoveryShadowEnabled && rawObjectStore && s2WriterProvider) {
    registerS2SourceDiscoveryWriterRoutes(
      app,
      db,
      rawObjectStore,
      s2WriterProvider,
      runtimeEvidenceVerifier,
      dependencies.s2PrivateShadowReviewSink,
      undefined,
      dependencies.s2G25SemanticReviewers,
      dependencies.s2G25PrivateSink,
    );
  }
  if (s2ReviewedSourceEnabled && rawObjectStore && governedPropositionPort) {
    registerS2ReviewedPropositionRoutes(app, db, rawObjectStore);
    registerS2ReviewedWriterAuditRoutes(app, db, governedPropositionPort);
    if (s2WriterProvider) {
      registerS2NativeReviewedWriterRoutes(
        app,
        db,
        governedPropositionPort,
        s2WriterProvider,
        dependencies.s2PrivateShadowReviewSink,
      );
    }
  }
  registerProviderTaskRoutes(app, db);
  registerOperatorRoutes(app, db);
  // Translations only add lexical/vector retrieval variants; admission still
  // judges every candidate against the original query.
  const queryTransformer =
    dependencies.queryTransformer ??
    (runtimeConfig.queryTransformProvider === "deterministic-decomposer"
      ? new DeterministicQueryDecomposer()
      : runtimeConfig.queryTranslation
        ? new OpenAICompatibleQueryTranslator({
            baseUrl: runtimeConfig.queryTranslation.baseUrl,
            model: runtimeConfig.queryTranslation.model,
            corpusLanguages: runtimeConfig.queryTranslation.corpusLanguages,
            timeoutMs: runtimeConfig.queryTranslation.timeoutMs,
            jsonResponseFormat:
              runtimeConfig.queryTranslation.jsonResponseFormat,
            ...(runtimeConfig.queryTranslation.apiKey
              ? { apiKey: runtimeConfig.queryTranslation.apiKey }
              : {}),
          })
        : undefined);
  const crossEncoderReranker =
    dependencies.crossEncoderReranker ??
    (runtimeConfig.bgeRerankEnabled
      ? new LocalBgeCrossEncoderReranker({ localFilesOnly: true })
      : undefined);
  if (crossEncoderReranker instanceof LocalBgeCrossEncoderReranker) {
    app.addHook("onClose", async () => {
      await crossEncoderReranker.dispose();
    });
  }
  if (runtimeConfig.modelWarmUp) {
    // Background load so the first request does not pay model start-up.
    app.addHook("onReady", async () => {
      void warmUpRetrievalModels(db, {
        embeddings: process.env.AKP_VECTOR_ENABLED === "true",
        ...(crossEncoderReranker instanceof LocalBgeCrossEncoderReranker
          ? { crossEncoder: crossEncoderReranker }
          : {}),
      }).then((result) =>
        app.log.info({ modelWarmUp: result }, "retrieval models warmed up"),
      );
    });
  }
  registerSearchRoutes(app, db, {
    ...(dependencies.contextPhaseTimingSink
      ? { contextPhaseTimingSink: dependencies.contextPhaseTimingSink }
      : {}),
    ...(crossEncoderReranker
      ? {
          crossEncoderReranker,
          crossEncoderRerankMaxCandidates: runtimeConfig.bgeRerankMaxCandidates,
        }
      : {}),
    ...(dependencies.s2AdmissionShadowSink
      ? { s2AdmissionShadowSink: dependencies.s2AdmissionShadowSink }
      : {}),
    ...(dependencies.contextTokenizer
      ? { contextTokenizer: dependencies.contextTokenizer }
      : {}),
    ...(queryTransformer ? { queryTransformer } : {}),
    ...(runtimeEvidenceVerifier
      ? { evidenceVerifier: runtimeEvidenceVerifier }
      : {}),
    ...(runtimeEvidenceVerifier
      ? {
          evidenceVerifierMode:
            dependencies.evidenceVerifierMode ??
            runtimeConfig.evidenceVerifierMode,
        }
      : {}),
    ...(runtimeEvidenceVerifier
      ? {
          evidenceVerifierMaxCandidates:
            dependencies.evidenceVerifierMaxCandidates ??
            runtimeConfig.evidenceVerifierMaxCandidates,
        }
      : {}),
    ...(evidenceAdmissionPipeline
      ? {
          evidenceAdmissionPipeline,
          ...(governedPropositionPort ? { governedPropositionPort } : {}),
          evidenceAdmissionMinDistinctDocuments:
            runtimeConfig.evidenceAdmissionMinDistinctDocuments,
          evidenceAdmissionAbstainOnConflict:
            runtimeConfig.evidenceAdmissionAbstainOnConflict,
        }
      : {}),
  });
  // Source-cited answers are opt-in. The Writer is a local model pinned by
  // digest (default) or, when explicitly selected, a hosted Anthropic model.
  const answerWriterProvider =
    process.env.AKP_ANSWER_WRITER_PROVIDER ?? "ollama";
  if (
    process.env.AKP_ANSWER_ENABLED === "true" &&
    answerWriterProvider !== "ollama" &&
    answerWriterProvider !== "anthropic"
  )
    throw new Error("AKP_ANSWER_WRITER_PROVIDER must be ollama or anthropic");
  const answerWriter =
    dependencies.answerWriterProvider ??
    (process.env.AKP_ANSWER_ENABLED !== "true"
      ? undefined
      : answerWriterProvider === "anthropic"
        ? new AnthropicAnswerWriter({
            model: process.env.AKP_ANSWER_WRITER_MODEL ?? "",
            codeCommitSha: process.env.AKP_BUILD_COMMIT_SHA ?? "",
          })
        : new PinnedOllamaAnswerWriter({
            model: process.env.AKP_ANSWER_WRITER_MODEL ?? "",
            modelDigestSha256: process.env.AKP_ANSWER_WRITER_DIGEST ?? "",
            codeCommitSha: process.env.AKP_BUILD_COMMIT_SHA ?? "",
            ...(process.env.AKP_ANSWER_WRITER_TIMEOUT_MS
              ? { timeoutMs: Number(process.env.AKP_ANSWER_WRITER_TIMEOUT_MS) }
              : {}),
            ...(process.env.AKP_ANSWER_WRITER_BASE_URL ===
            "http://127.0.0.1:11439"
              ? { baseUrl: "http://127.0.0.1:11439" as const }
              : {}),
          }));
  if (answerWriter)
    registerAnswerRoutes(app, db, {
      writer: answerWriter,
      resolveWriter: createSpaceWriterResolver(
        db,
        process.env.AKP_BUILD_COMMIT_SHA ?? "",
        dependencies.answerWriterProvider ||
          answerWriterProvider !== "anthropic"
          ? "LOCAL_ONLY"
          : "EXTERNAL_ALLOWED",
      ),
    });
  registerSourceScreeningRoutes(app, db);
  registerModelRoleRoutes(app, db, {
    answerWriter: answerWriter
      ? { id: answerWriter.id, model: answerWriter.model }
      : null,
  });
  registerIngestRoutes(app, db, rawObjectStore);
  registerKnowledgeRoutes(app, db);
  registerSourceOriginalRoutes(app, db, rawObjectStore);
  registerSourceClassificationRoutes(app, db);
  registerRetrievalSettingsRoutes(app, db, {
    rerankAvailable: !!crossEncoderReranker,
    maxRerankCandidates: 32,
    deploymentLexicalRanking:
      process.env.AKP_LEXICAL_BM25_ENABLED === "false" ? "ALL_TERMS" : "BM25",
    deploymentRerankCandidates: crossEncoderReranker
      ? runtimeConfig.bgeRerankMaxCandidates
      : null,
  });
  registerReviewRoutes(app, db);
  registerEvaluationRoutes(app, db);
  registerProjectRoutes(app, db);
  registerSessionRoutes(app, db);
  registerContextFabricRoutes(app, db);
  registerDecisionWorkflowRoutes(app, db);
  registerWorkspacePresenceRoutes(app, db);
  registerGovernanceRoutes(app, db);

  app.addHook("onClose", async () => {
    await ownedRuntimeEvidenceVerifier?.dispose();
    await db.close();
  });
  return app;
}

if (process.env.NODE_ENV !== "test") {
  const runtimeConfig = loadApiRuntimeConfig();
  const app = buildServer();
  const port = runtimeConfig.port;
  // A loopback bind is the right default for SOLO_LOCAL: the API stays
  // unreachable from the network unless an operator opts in. A Team Context
  // Node runs inside a container whose loopback its peers cannot reach, so the
  // bind address is configurable rather than hardcoded.
  const host = process.env.AKP_API_HOST?.trim() || "127.0.0.1";
  // Fail closed before accepting traffic. A node that cannot legitimately claim
  // this database must not start serving context from it as if it owned it.
  // This runs on its own short-lived pool so a refused claim never leaves the
  // serving pool half-initialised.
  const identity = resolveContextFabricIdentity();
  const claimDb = new Postgres(process.env.DATABASE_URL ?? "");
  try {
    await claimContextFabricNode(claimDb, {
      ...identity,
      adopt: process.env.AKP_CONTEXT_FABRIC_NODE_ADOPT === "true",
    });
  } finally {
    await claimDb.close();
  }
  const close = async () => {
    await app.close();
    await shutdownOpenTelemetry();
  };
  process.once("SIGTERM", () => void close());
  process.once("SIGINT", () => void close());
  await app.listen({ port, host });
}
