import rateLimit from "@fastify/rate-limit";
import { buildCommit } from "./build-commit.js";
import {
  deploymentEmbedding,
  effectiveHybridFusion,
  registerRetrievalSettingsRoutes,
  type DeploymentRetrievalSettings,
} from "./routes/retrieval-settings.js";
import { registerModelRoleRoutes } from "./routes/model-roles.js";
import { registerEntityGraphRoutes } from "./routes/entity-graph.js";
import { registerSourceScreeningRoutes } from "./routes/source-screening.js";
import {
  createSpaceCorrectorResolver,
  createSpaceTranslatorResolver,
  createSpaceWriterResolver,
  loadModelRoles,
} from "./model-roles.js";
import {
  buildReaderVerifier,
  createRequestReaderResolver,
} from "./evidence-reader-runtime.js";
import "./instrumentation.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadApiRuntimeConfig } from "./runtime-config.js";
import Fastify from "fastify";
import cors from "@fastify/cors";
import {
  Postgres,
  documentModelBoundaries,
  spaceModelResidency,
  watchedModelCall,
  withStoredCredentials,
  claimContextFabricNode,
  resolveContextFabricIdentity,
} from "@akp/postgres";
import { MinioObjectStore, type ObjectStore } from "@akp/object-store";
import {
  forwardLocalModels,
  OpenTelemetryBridge,
  shutdownOpenTelemetry,
  type ActiveTrace,
  loadRepositoryEnvironment,
} from "@akp/observability";
import {
  CONTEXTUAL_CROSS_ENCODER_DEFAULT_SUPPORT_SCORE,
  ContextualCrossEncoderEvidenceVerifier,
  DeterministicQueryDecomposer,
  LayeredEvidenceAdmissionPipeline,
  LocalMultilingualQaEvidenceVerifier,
  LocalPassageReader,
  LocalQueryTranslator,
  type PassageReader,
  LocalBgeCrossEncoderReranker,
  MOST_RERANKED,
  type BoundedCrossEncoderPort,
  OpenAICompatibleQueryTranslator,
  QueryConditionedSemanticEvidenceReader,
  ReaderEvidenceVerifier,
  type LayeredEvidenceAdmissionEvaluator,
  type QueryConditionedEvidenceVerifier,
  type QueryConditionedEvidenceVerifierMode,
  type QueryTransformerPort,
  type Tokenizer,
  loadLexicon,
} from "@akp/retrieval";
import { registerSearchRoutes } from "./routes/search.js";
import { registerSearchSuggestionRoutes } from "./routes/search-suggestions.js";
import { registerContextRoutes } from "./routes/context.js";
import {
  type RetrievalRuntimeDependencies,
  resolveMaxUnitsPerDocument,
  visualChannelEnabled,
  warmUpRetrievalModels,
  type AdmissionObservation,
} from "@akp/retrieval-engine";
import { registerIngestRoutes } from "./routes/ingest.js";
import { registerModelTaskRoutes } from "./routes/model-tasks.js";
import { registerKnowledgeRoutes } from "./routes/knowledge.js";
import { registerSourceOriginalRoutes } from "./routes/source-original.js";
import { registerSourceClassificationRoutes } from "./routes/source-classification.js";
import { registerReviewRoutes } from "./routes/reviews.js";
import { registerEvaluationRoutes } from "./routes/evaluation.js";
import { registerCodeMapRoutes } from "./routes/code-map.js";
import { registerSessionRoutes } from "./routes/sessions.js";
import { registerContextFabricRoutes } from "./routes/context-fabric.js";
import { registerDecisionWorkflowRoutes } from "./routes/decision-workflow.js";
import { registerWorkspacePresenceRoutes } from "./routes/workspace-presence.js";
import { registerGovernanceRoutes } from "./routes/governance.js";
import { registerOperatorRoutes } from "./routes/operator.js";
import { registerAuthentication } from "./auth.js";
import { limitRefusedCredentials, limitRequests } from "./request-limit.js";
import { registerWriteIdempotency } from "./idempotency.js";
import { registerConnectionRoutes } from "./routes/connections.js";
import { registerAccountRoutes } from "./routes/account.js";
import { registerAskedQuestionRoutes } from "./routes/asked-questions.js";
import { registerProjectHistoryRoutes } from "./routes/project-history.js";
import { registerVaultCoverRoutes } from "./routes/vault-covers.js";
import { registerOrganizationRoutes } from "./routes/organizations.js";
import { registerWebAuthRoutes } from "./routes/web-auth.js";
import { trustedProxySetting } from "./trusted-proxy.js";
import { registerSchemaGovernanceRoutes } from "./routes/schema-governance.js";
import { registerProfileActivationRoutes } from "./routes/profile-activation.js";
import { registerProfileGovernanceRoutes } from "./routes/profile-governance.js";
import { registerErrorBookRoutes } from "./routes/error-book.js";
import { registerAuditRoutes } from "./routes/audit.js";
import { registerAuditExportRoutes } from "./routes/audit-export.js";
import { registerInteroperabilityRoutes } from "./routes/interoperability.js";
import { registerCodeKnowledgeLinkRoutes } from "./routes/code-knowledge-links.js";
import { registerTemporalTruthRoutes } from "./routes/temporal-truth.js";
import { registerAssuranceRoutes } from "./routes/assurance.js";
import { registerToolConnectionRoutes } from "./routes/tool-connections.js";
import { registerSourceConnectorRoutes } from "./routes/source-connectors.js";
import { registerTicketWriteBackRoutes } from "./routes/ticket-write-back.js";
import { registerTeamPolicyRoutes } from "./routes/team-policies.js";
import { registerAnswerRoutes } from "./routes/answer.js";
import { AnthropicAnswerWriter } from "./answer-writer-anthropic.js";
import { AssistantAnswerWriter } from "./answer-writer-assistant.js";
import {
  PinnedOllamaAnswerWriter,
  type AnswerWriterProvider,
} from "./answer-writer-ollama.js";

loadRepositoryEnvironment(path.dirname(fileURLToPath(import.meta.url)));

export interface ApiServerDependencies {
  /** Explicit evaluation-only sink; absent in normal deployment. */
  admissionObservationSink?: (record: AdmissionObservation) => void;
  contextTokenizer?: Tokenizer;
  queryTransformer?: QueryTransformerPort;
  queryTransformMode?: "ALWAYS" | "ON_WEAK_RETRIEVAL";
  /** Optional injected relevance-only model for controlled experiments. */
  crossEncoderReranker?: BoundedCrossEncoderPort;
  evidenceVerifier?: QueryConditionedEvidenceVerifier;
  passageReader?: PassageReader;
  passageReaderConfirms?: boolean;
  evidenceVerifierMode?: QueryConditionedEvidenceVerifierMode;
  evidenceVerifierMaxCandidates?: number;
  evidenceAdmissionPipeline?: LayeredEvidenceAdmissionEvaluator;
  /** Writer for POST /v1/answer; by default the one the settings name. */
  answerWriterProvider?: AnswerWriterProvider;
  /** Immutable raw source store; defaults to the configured MinIO bucket. */
  rawObjectStore?: ObjectStore;
}

export function buildServer(dependencies: ApiServerDependencies = {}) {
  const runtimeConfig = loadApiRuntimeConfig();
  // One cross-encoder shortlists passages for every Reader this server runs.
  const readerShortlist =
    !dependencies.evidenceVerifier &&
    runtimeConfig.evidenceVerifierProvider === "cross-encoder-reader" &&
    runtimeConfig.evidenceReader
      ? new ContextualCrossEncoderEvidenceVerifier({
          minimumSupportScore: CONTEXTUAL_CROSS_ENCODER_DEFAULT_SUPPORT_SCORE,
          localFilesOnly: runtimeConfig.evidenceVerifierLocalFilesOnly,
        })
      : undefined;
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
        : runtimeConfig.evidenceReader && readerShortlist
          ? buildReaderVerifier(runtimeConfig.evidenceReader, readerShortlist)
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
  const ownReader =
    !!evidenceAdmissionPipeline &&
    runtimeEvidenceVerifier instanceof ReaderEvidenceVerifier &&
    !!readerShortlist;
  const spaceReaders =
    !dependencies.evidenceAdmissionPipeline && !dependencies.evidenceVerifier;
  // An Evidence Reader with admission authority reads the passages itself.
  const admissionMode =
    dependencies.evidenceVerifierMode ?? runtimeConfig.evidenceVerifierMode;
  const ownedPassageReader =
    !dependencies.passageReader &&
    runtimeConfig.passageReaderEnabled &&
    admissionMode === "SHADOW"
      ? new LocalPassageReader({
          localFilesOnly: runtimeConfig.evidenceVerifierLocalFilesOnly,
        })
      : undefined;
  const passageReader = dependencies.passageReader ?? ownedPassageReader;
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
    // The Web console signs people in through its server, so the client
    // address (used for sign-in throttling and audit) arrives in
    // X-Forwarded-For from a trusted proxy. Loopback by default.
    trustProxy: trustedProxySetting(process.env.AKP_TRUST_PROXY),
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
    // A NUL, or half a character, that PostgreSQL does not store.
    if (errorCode === "22021" || errorCode === "22P05") {
      return reply.code(400).send({
        code: "INVALID_TEXT",
        message: "The request holds characters that cannot be stored.",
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
  // Creating accounts keeps its own count with this.
  void app.register(rateLimit, { global: false });
  limitRefusedCredentials(app, runtimeConfig.requestsPerMinute);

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
  limitRequests(app, runtimeConfig.requestsPerMinute);
  registerWriteIdempotency(app, db);
  registerWebAuthRoutes(app, db);
  registerSchemaGovernanceRoutes(app, db);
  registerProfileActivationRoutes(app, db);
  registerProfileGovernanceRoutes(app, db);
  registerErrorBookRoutes(app, db);
  registerAuditRoutes(app, db);
  registerAuditExportRoutes(app, db, rawObjectStore);
  registerInteroperabilityRoutes(app, db);
  registerCodeKnowledgeLinkRoutes(app, db);
  registerTemporalTruthRoutes(app, db);
  registerAssuranceRoutes(app, db);
  registerSourceConnectorRoutes(app, db);
  registerToolConnectionRoutes(app, db);
  registerTicketWriteBackRoutes(app, db);
  registerTeamPolicyRoutes(app, db);
  registerOperatorRoutes(app, db);
  registerOrganizationRoutes(app, db);
  registerAccountRoutes(app, db);
  registerVaultCoverRoutes(app, db);
  registerAskedQuestionRoutes(app, db);
  registerProjectHistoryRoutes(app, db);
  registerConnectionRoutes(app, db);
  // Translations only add lexical/vector retrieval variants; admission still
  // judges every candidate against the original query.
  const localTranslator =
    !dependencies.queryTransformer &&
    runtimeConfig.queryTransformProvider === "local-translation"
      ? new LocalQueryTranslator()
      : undefined;
  if (localTranslator)
    app.addHook("onClose", async () => {
      await localTranslator.dispose();
    });
  const queryTransformer =
    dependencies.queryTransformer ??
    localTranslator ??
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
      ? new LocalBgeCrossEncoderReranker({
          localFilesOnly: runtimeConfig.evidenceVerifierLocalFilesOnly,
        })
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
        ...(passageReader ? { passageReader } : {}),
        ...(localTranslator ? { translator: localTranslator } : {}),
      }).then((result) =>
        app.log.info({ modelWarmUp: result }, "retrieval models warmed up"),
      );
    });
  }
  const retrievalRouteDependencies: RetrievalRuntimeDependencies = {
    ...(crossEncoderReranker
      ? {
          crossEncoderReranker,
          crossEncoderRerankMaxCandidates: runtimeConfig.bgeRerankMaxCandidates,
        }
      : {}),
    ...(dependencies.admissionObservationSink
      ? { admissionObservationSink: dependencies.admissionObservationSink }
      : {}),
    ...(dependencies.contextTokenizer
      ? { contextTokenizer: dependencies.contextTokenizer }
      : {}),
    ...(queryTransformer
      ? {
          queryTransformer,
          queryTransformMode:
            dependencies.queryTransformMode ?? runtimeConfig.queryTransformMode,
        }
      : {}),
    resolveQueryTransformer: createSpaceTranslatorResolver(db),
    resolveQueryCorrector: createSpaceCorrectorResolver(db),
    ...(passageReader
      ? {
          passageReader,
          passageReaderConfirms:
            dependencies.passageReaderConfirms ??
            runtimeConfig.passageReaderConfirms,
        }
      : {}),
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
          evidenceAdmissionMinDistinctDocuments:
            runtimeConfig.evidenceAdmissionMinDistinctDocuments,
          evidenceAdmissionAbstainOnConflict:
            runtimeConfig.evidenceAdmissionAbstainOnConflict,
        }
      : {}),
    readerRankingMode: runtimeConfig.readerRankingMode,
    // A space's Reader model works also where the deployment has none; where it
    // has one, the space's model and the read budget of a base replace its own.
    // An injected pipeline or verifier is used as given.
    ...(spaceReaders
      ? {
          resolveRequestReader: createRequestReaderResolver({
            config: ownReader
              ? runtimeConfig.evidenceReader!
              : runtimeConfig.evidenceReaderDefaults,
            shortlist: readerShortlist,
            admissionTimeoutMs: runtimeConfig.evidenceAdmissionTimeoutMs,
            deploymentPipeline: ownReader
              ? evidenceAdmissionPipeline
              : undefined,
            allowedEndpoints: runtimeConfig.readerAllowedEndpoints,
            credentials: (spaceId, names) =>
              withStoredCredentials(db, spaceId, names),
            watched: (spaceId, model) => (call) =>
              watchedModelCall(
                db,
                { spaceId, role: "EVIDENCE_READER", model },
                call,
              ),
            loadReaderRole: async (spaceId) => {
              const role = (await loadModelRoles(db, spaceId)).EVIDENCE_READER;
              if (!role) return undefined;
              const { updatedAt: _updatedAt, ...setting } = role;
              return setting;
            },
            spaceResidency: (spaceId) => spaceModelResidency(db, spaceId),
            documentBoundaries: (documentIds) =>
              documentModelBoundaries(db, documentIds),
          }),
        }
      : {}),
  };
  const spaceReader = spaceReaders
    ? {
        rankingMode: runtimeConfig.readerRankingMode,
        readPassages: runtimeConfig.evidenceReaderDefaults.shortlistSize,
        confirmQuote:
          runtimeConfig.evidenceReaderDefaults.confirmQuoteSufficiency,
        admissionTimeoutMs: runtimeConfig.evidenceAdmissionTimeoutMs,
      }
    : null;
  const deploymentSettings: DeploymentRetrievalSettings = {
    vectorSearch: process.env.AKP_VECTOR_ENABLED === "true",
    embedding: deploymentEmbedding(),
    queryTransform: queryTransformer
      ? {
          kind: dependencies.queryTransformer
            ? "CUSTOM"
            : localTranslator || runtimeConfig.queryTranslation
              ? "TRANSLATION"
              : "DECOMPOSITION",
          mode:
            dependencies.queryTransformMode ?? runtimeConfig.queryTransformMode,
          model: localTranslator
            ? "opus-mt"
            : (runtimeConfig.queryTranslation?.model ?? null),
          languages: localTranslator
            ? ["es", "en"]
            : (runtimeConfig.queryTranslation?.corpusLanguages ?? []),
        }
      : null,
    reader:
      evidenceAdmissionPipeline && runtimeConfig.evidenceReader
        ? {
            model: runtimeConfig.evidenceReader.model,
            rankingMode: runtimeConfig.readerRankingMode,
            readPassages: runtimeConfig.evidenceReader.shortlistSize,
            confirmQuote: runtimeConfig.evidenceReader.confirmQuoteSufficiency,
            admissionTimeoutMs: runtimeConfig.evidenceAdmissionTimeoutMs,
          }
        : null,
    admissionMode: !runtimeEvidenceVerifier
      ? evidenceAdmissionPipeline
        ? "LAYERED"
        : "DETERMINISTIC"
      : (dependencies.evidenceVerifierMode ??
        runtimeConfig.evidenceVerifierMode),
    answer: {
      enabled:
        !!dependencies.answerWriterProvider ||
        process.env.AKP_ANSWER_ENABLED !== "false",
      expandedDocuments: runtimeConfig.answerExpandedDocuments,
      contextChars: runtimeConfig.answerContextChars,
    },
    visualPages: visualChannelEnabled(),
    entityGraph: process.env.AKP_ENTITY_GRAPH_ENABLED === "true",
    maxUnitsPerDocument: resolveMaxUnitsPerDocument(undefined) ?? null,
  };
  registerSearchSuggestionRoutes(app, db);
  registerSearchRoutes(app, db, retrievalRouteDependencies, {
    settings: { ...deploymentSettings, spaceReader },
    readerAllowedEndpoints: runtimeConfig.readerAllowedEndpoints,
  });
  registerContextRoutes(app, db, retrievalRouteDependencies);
  // Who writes answers where a space has not chosen: a model named here, or
  // the assistant of whoever asks, which needs neither a key nor a model.
  const answerWriterProvider =
    process.env.AKP_ANSWER_WRITER_PROVIDER ||
    (process.env.AKP_ANSWER_WRITER_MODEL ? "ollama" : "assistant");
  if (
    process.env.AKP_ANSWER_ENABLED !== "false" &&
    answerWriterProvider !== "ollama" &&
    answerWriterProvider !== "anthropic" &&
    answerWriterProvider !== "assistant"
  )
    throw new Error(
      "AKP_ANSWER_WRITER_PROVIDER must be ollama, anthropic or assistant",
    );
  const commit = buildCommit();
  const answerPromptGuidance =
    process.env.AKP_ANSWER_PROMPT_GUIDANCE ?? "BASELINE";
  if (
    answerPromptGuidance !== "BASELINE" &&
    answerPromptGuidance !== "SOURCE_ATOMIC_V2"
  )
    throw new Error(
      "AKP_ANSWER_PROMPT_GUIDANCE must be BASELINE or SOURCE_ATOMIC_V2",
    );
  const answerWriter =
    dependencies.answerWriterProvider ??
    (process.env.AKP_ANSWER_ENABLED === "false"
      ? undefined
      : answerWriterProvider === "assistant"
        ? new AssistantAnswerWriter(commit)
        : answerWriterProvider === "anthropic"
          ? new AnthropicAnswerWriter({
              model: process.env.AKP_ANSWER_WRITER_MODEL ?? "",
              codeCommitSha: commit,
            })
          : new PinnedOllamaAnswerWriter({
              model: process.env.AKP_ANSWER_WRITER_MODEL ?? "",
              modelDigestSha256: process.env.AKP_ANSWER_WRITER_DIGEST ?? "",
              codeCommitSha: commit,
              ...(process.env.AKP_ANSWER_WRITER_TIMEOUT_MS
                ? {
                    timeoutMs: Number(process.env.AKP_ANSWER_WRITER_TIMEOUT_MS),
                  }
                : {}),
              ...(process.env.AKP_ANSWER_WRITER_BASE_URL ===
              "http://127.0.0.1:11439"
                ? { baseUrl: "http://127.0.0.1:11439" as const }
                : {}),
            }));
  if (answerWriter)
    registerAnswerRoutes(app, db, {
      writer: answerWriter,
      promptGuidance: answerPromptGuidance,
      expandedDocuments: runtimeConfig.answerExpandedDocuments,
      contextChars: runtimeConfig.answerContextChars,
      resolveWriter: createSpaceWriterResolver(
        db,
        commit,
        dependencies.answerWriterProvider || answerWriterProvider === "ollama"
          ? "LOCAL_ONLY"
          : "EXTERNAL_ALLOWED",
      ),
    });
  // Turned off on purpose: said as it is, not as a page that does not exist.
  else
    app.post("/v1/answer", async (_request, reply) =>
      reply.code(503).send({ code: "ANSWERS_TURNED_OFF" }),
    );
  registerSourceScreeningRoutes(app, db);
  registerModelRoleRoutes(app, db, {
    answerWriter: answerWriter
      ? { id: answerWriter.id, model: answerWriter.model }
      : null,
    evidenceReader:
      evidenceAdmissionPipeline && runtimeConfig.evidenceReader
        ? { model: runtimeConfig.evidenceReader.model }
        : null,
    queryTranslator: localTranslator
      ? { id: localTranslator.id, model: "opus-mt" }
      : runtimeConfig.queryTranslation
        ? {
            id: "openai-compatible",
            model: runtimeConfig.queryTranslation.model,
          }
        : null,
    spaceReaders,
    readerAllowedEndpoints: runtimeConfig.readerAllowedEndpoints,
  });
  registerIngestRoutes(app, db, rawObjectStore);
  registerModelTaskRoutes(app, db, rawObjectStore);
  registerKnowledgeRoutes(app, db);
  registerSourceOriginalRoutes(app, db, rawObjectStore);
  registerSourceClassificationRoutes(app, db);
  registerRetrievalSettingsRoutes(app, db, {
    rerankAvailable: !!crossEncoderReranker,
    maxRerankCandidates: MOST_RERANKED,
    deploymentLexicalRanking:
      process.env.AKP_LEXICAL_BM25_ENABLED === "false" ? "ALL_TERMS" : "BM25",
    deploymentRerankCandidates: crossEncoderReranker
      ? runtimeConfig.bgeRerankMaxCandidates
      : null,
    deploymentHybrid: effectiveHybridFusion(undefined),
    deployment: deploymentSettings,
    spaceReader,
  });
  registerEntityGraphRoutes(app, db);
  registerReviewRoutes(app, db);
  registerEvaluationRoutes(app, db);
  registerCodeMapRoutes(app, db);
  registerSessionRoutes(app, db);
  registerContextFabricRoutes(app, db);
  registerDecisionWorkflowRoutes(app, db);
  registerWorkspacePresenceRoutes(app, db);
  registerGovernanceRoutes(app, db);

  app.addHook("onClose", async () => {
    await ownedRuntimeEvidenceVerifier?.dispose();
    await ownedPassageReader?.dispose();
    await db.close();
  });
  return app;
}

if (process.env.NODE_ENV !== "test") {
  const runtimeConfig = loadApiRuntimeConfig();
  const app = buildServer();
  // Read once here, or whoever searches first would wait for it. Without it
  // the search still works, with no word corrected.
  await loadLexicon().catch((error: unknown) =>
    app.log.error(error, "The dictionaries could not be read"),
  );
  await forwardLocalModels();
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
