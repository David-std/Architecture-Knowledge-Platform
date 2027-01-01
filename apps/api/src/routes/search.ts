import { vaultServiceReranker } from "../search-services.js";
import { RERANKED_BY_DEFAULT } from "@akp/retrieval";
import { keepSearches } from "./asked-questions.js";
import { rankAnswerCandidates, withPlaces } from "../one-ranking.js";
import {
  fuseVisual,
  isFoundByPicture,
  visualChannelEnabled,
  visualHits,
  withoutRepeats,
  type AsOfContext,
  asOfPathAuthorizer,
  fuseAsOf,
  historicalHits,
  historicalVectorOrder,
  resolveAsOfContext,
  notifyAdmissionObservation,
  activeVectorProviderAvailable,
  vectorChannelDisabledByConfiguration,
  channelsConsistentWithIndex,
  combineVaultIndexRows,
  effectiveRetrievalChannels,
  warnsOfPartialSearch,
  planAuthorizedKnowledgeQuery,
  plannerCapabilitiesForIndex,
  RetrievalChannel,
  correctSearch,
  executeScopedKnowledgeRetrieval,
  RetrievalTruthState,
  telemetry,
  admissionModeOf,
  applyReaderRanking,
  confirmableByReading,
  readPassages,
  assessCandidateAnswerability,
  retrievalDependenciesForRequest,
  evidenceVerifierDegradationWarnings,
  partitionSearchHitsByAnswerability,
  recordAnswerabilityDiagnostics,
  RetrievalRuntimeDependencies,
  type AuthorizedRetrievalScope,
} from "@akp/retrieval-engine";
import { knowledgeStoreOf } from "../managed-repository.js";
import { scopedRetrievalOptions } from "./scoped-retrieval-options.js";
import { briefSearchResponse } from "../search-brief.js";
import {
  effectiveHybridFusion,
  embeddingChoiceChanged,
  loadVaultRetrievalSettings,
  vaultRetrievalDefaults,
} from "./retrieval-settings.js";
import {
  SETTINGS_TEST_EMBEDDING_NOT_APPLIED,
  settingsTestRejection,
  settingsTestReport,
  type SettingsTestDeployment,
} from "../retrieval-settings-test.js";
import {
  documentScreenings,
  documentsToLookAt,
  type DocumentScreening,
  type ToLookAt,
} from "@akp/postgres";
import { LookAtOriginal } from "@akp/contracts";
import {
  AGENT_TRUST_FLOOR_APPLIED,
  FLAGGED_SOURCES_EXCLUDED,
  agentContentFloor,
  raiseTrust,
  stricterFlaggedSources,
} from "../agent-content-policy.js";
import type { FastifyInstance } from "fastify";
import { readVaultIndexRevisions, type Postgres } from "@akp/postgres";
import {
  SearchWithSourceCandidatesRequest,
  type SearchHit,
  type SearchRequest as SearchInput,
} from "@akp/contracts";
import { runAuthorizedSourceDiscovery } from "../source-passage-candidates.js";
import {
  actorOf,
  hasSpaceAccess,
  requirePermission,
  requirePrincipalAction,
} from "../auth.js";
import { afterWhatReplacedThem, sayWhatReplaced } from "../superseded.js";
import { isFromInside } from "../forwarded-credentials.js";
import { findInHistory, historyReader } from "../history-search.js";
import { resolveProjectCodeRetrieval } from "../project-code-retrieval.js";
import {
  resolveAuthorizedKnowledgeRetrieval,
  retrievalAuthorizationErrorStatus,
  searchPostInferenceAuthorityUnchanged,
} from "../retrieval/authorized-scope.js";

export function registerSearchRoutes(
  app: FastifyInstance,
  db: Postgres,
  dependencies: RetrievalRuntimeDependencies = {},
  settingsTestDeployment: SettingsTestDeployment = {
    settings: {
      reader: null,
      answer: { enabled: false, expandedDocuments: 1, contextChars: 16_000 },
    },
    readerAllowedEndpoints: [],
  },
): void {
  if (
    dependencies.evidenceVerifierMode === "LAYERED" &&
    !dependencies.evidenceAdmissionPipeline
  ) {
    throw new Error(
      "LAYERED evidence admission requires an evidence admission pipeline",
    );
  }
  app.post(
    "/v1/search",
    {
      preHandler: [
        requirePermission("knowledge:read"),
        requirePrincipalAction("knowledge:read"),
      ],
      onSend: keepSearches(db),
    },
    async (request, reply) => {
      const parsed = SearchWithSourceCandidatesRequest.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_SEARCH_REQUEST",
          issues: parsed.error.issues,
        });
      }
      if (
        parsed.data.includeSourceCandidates &&
        parsed.data.mode !== "SOURCE_BACKED" &&
        parsed.data.mode !== "RAW_ONLY"
      ) {
        return reply.code(400).send({ code: "SOURCE_CANDIDATES_MODE_INVALID" });
      }
      // The decided-kinds facet narrows canonical hits; noncanonical SOURCE
      // discovery does not apply it, so the two are not combined.
      if (parsed.data.includeSourceCandidates && parsed.data.decidedKinds) {
        return reply
          .code(400)
          .send({ code: "DECIDED_KINDS_WITH_SOURCE_CANDIDATES_UNSUPPORTED" });
      }
      const actor = actorOf(request);
      const requestedSpace = parsed.data.spaceId;
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      // Knowledge base defaults for one-vault requests; the request still wins.
      const singleVaultId =
        parsed.data.vaultId && !parsed.data.federated
          ? parsed.data.vaultId
          : parsed.data.vaultIds.length === 1 && !parsed.data.federated
            ? parsed.data.vaultIds[0]
            : undefined;
      // A settings test replaces the stored settings for this request only.
      const started = performance.now();
      const settingsTest = parsed.data.settingsTest;
      if (settingsTest) {
        const rejection = await settingsTestRejection(db, {
          actor,
          spaceId: requestedSpace,
          vaultId: singleVaultId,
          test: settingsTest,
          readerConfigurable: !!dependencies.resolveRequestReader,
          allowedEndpoints: settingsTestDeployment.readerAllowedEndpoints,
        });
        if (rejection)
          return reply.code(rejection.status).send({ code: rejection.code });
        reply.header("Cache-Control", "no-store");
      }
      const storedSettings = singleVaultId
        ? await loadVaultRetrievalSettings(db, singleVaultId)
        : {};
      const vaultSettings = settingsTest?.settings ?? storedSettings;
      // A settings test retrieves what an answer with them would.
      const answerDefaults = settingsTest ? vaultSettings.answer : undefined;
      // Agents never receive less than their knowledge base's stored floor.
      const agentFloor = await agentContentFloor(db, actor);
      const trustFloor = raiseTrust(
        answerDefaults?.minimumTrust ?? parsed.data.minimumTrust,
        agentFloor?.minimumTrust,
      );
      if (trustFloor.minimumTrust)
        parsed.data.minimumTrust = trustFloor.minimumTrust;
      const flaggedSources = stricterFlaggedSources(
        parsed.data.flaggedSources ?? answerDefaults?.flaggedSources,
        agentFloor?.flaggedSources,
      );
      const {
        hybridPolicy,
        hybridAlpha,
        ranking: vaultRanking,
        reranker: vaultReranker,
      } = vaultRetrievalDefaults(
        vaultSettings,
        {
          query: parsed.data.query,
          lexicalRankingRequested: parsed.data.lexicalRanking !== undefined,
        },
        {
          ...dependencies,
          ...(singleVaultId
            ? {
                serviceReranker: vaultServiceReranker(
                  db,
                  requestedSpace,
                  singleVaultId,
                ),
              }
            : {}),
        },
      );
      if (!hasSpaceAccess(actor, requestedSpace, "knowledge:read")) {
        return reply.code(403).send({ code: "SPACE_ACCESS_DENIED" });
      }
      // The space's Reader model and the knowledge base's Reader and
      // query-transform settings.
      const requestDependencies = await retrievalDependenciesForRequest(
        dependencies,
        {
          spaceId: requestedSpace,
          settings: vaultSettings,
          readerRole: settingsTest?.evidenceReader,
          alsoAs: parsed.data.alsoAs,
        },
      );
      let actorScope: AuthorizedRetrievalScope;
      try {
        actorScope = await resolveAuthorizedKnowledgeRetrieval(
          db,
          actor,
          parsed.data,
        );
      } catch (error) {
        const code =
          error instanceof Error ? error.message : "INVALID_VAULT_SCOPE";
        return reply
          .code(retrievalAuthorizationErrorStatus(code))
          .send({ code });
      }
      const {
        principalVaultId,
        vaultIds,
        accessByVault,
        graphScopes,
        rawScopes,
        pathAuthorizer,
      } = actorScope;
      const understood = await correctSearch(db, actorScope, parsed.data, () =>
        Promise.resolve(
          dependencies.resolveQueryCorrector?.(actorScope.spaceId),
        ),
      );
      // Separate the facet only now: the agent trust floor above raises
      // parsed.data.minimumTrust, and the request must carry the raised value.
      const {
        decidedKinds,
        settingsTest: _settingsTest,
        ...searchRequest
      } = parsed.data;
      const scopedRequest: SearchInput = {
        ...searchRequest,
        vaultIds,
        ...(vaultIds.length === 1 ? { vaultId: vaultIds[0] } : {}),
      };
      // As-of (ADR 0007): indexed channels see only documents unchanged since
      // the revision; the others are read from Git at that revision below.
      let asOfContext: AsOfContext | undefined;
      if (parsed.data.asOf) {
        try {
          asOfContext = await resolveAsOfContext(
            db,
            (vaultId) => knowledgeStoreOf(db, vaultId),
            {
              asOf: parsed.data.asOf,
              spaceId: requestedSpace,
              vaultIds,
              authorize: pathAuthorizer,
            },
          );
        } catch (error) {
          const code = error instanceof Error ? error.message : "INVALID_AS_OF";
          return reply.code(400).send({
            code:
              code.startsWith("AS_OF_") || code === "INVALID_AS_OF"
                ? code
                : "INVALID_AS_OF",
          });
        }
      }
      let visualPageHits: SearchHit[] | undefined;
      let asOfVectorOrder:
        Awaited<ReturnType<typeof historicalVectorOrder>> | undefined;
      const retrievalAuthority = asOfContext
        ? {
            ...actorScope,
            pathAuthorizer: asOfPathAuthorizer(asOfContext, pathAuthorizer),
          }
        : actorScope;
      let projectCode;
      try {
        projectCode = await resolveProjectCodeRetrieval(db, {
          spaceId: requestedSpace,
          vaultIds,
          ...(parsed.data.projectId
            ? { projectId: parsed.data.projectId }
            : {}),
          query: parsed.data.query,
          graphScopes,
          pathAuthorizer,
        });
      } catch (error) {
        const code =
          error instanceof Error
            ? error.message
            : "PROJECT_CODE_NOT_FOUND_OR_UNAUTHORIZED";
        return reply.code(404).send({ code });
      }
      const indexRows = await readVaultIndexRevisions(db, {
        spaceId: requestedSpace,
        vaultIds,
      });
      const index = combineVaultIndexRows(indexRows);
      const capabilities = plannerCapabilitiesForIndex(index, {
        vectorProviderAvailable: await activeVectorProviderAvailable(
          db,
          requestedSpace,
          vaultIds,
        ),
        rawAllowed:
          parsed.data.mode !== "COMPILED_ONLY" && rawScopes.length > 0,
        codeAdapterAvailable: projectCode?.available ?? false,
      });
      const plan = planAuthorizedKnowledgeQuery(
        parsed.data,
        capabilities,
        vaultIds.length,
      );
      const retrievalWarnings: string[] = [
        ...((await vectorChannelDisabledByConfiguration(
          db,
          requestedSpace,
          vaultIds,
        ))
          ? ["VECTOR_CHANNEL_DISABLED_BY_CONFIGURATION"]
          : []),
        ...plan.omittedChannels.map(
          (channel) => `PLAN_CHANNEL_OMITTED:${channel}`,
        ),
        ...(projectCode?.warnings ?? []),
        ...(settingsTest?.settings &&
        embeddingChoiceChanged(storedSettings, settingsTest.settings)
          ? [SETTINGS_TEST_EMBEDDING_NOT_APPLIED]
          : []),
      ];
      const availableChannels = new Set<RetrievalChannel>();
      // One retrieval and admission pass. Sinks are pass-local so that the
      // pass finally reported owns its warnings, query variants and truth.
      const runRetrievalPass = async (useTransformer: boolean) => {
        const passWarnings: string[] = [];
        let assistedQueries: string[] = [];
        let passTruth: RetrievalTruthState | undefined;
        let candidates: readonly SearchHit[] | undefined;
        // Visual pages (ADR 0008) exist for the current revision only. They are
        // looked for while the text is, not after it.
        const looking =
          visualChannelEnabled() && !asOfContext && visualPageHits === undefined
            ? visualHits(db, {
                query: parsed.data.query,
                spaceId: requestedSpace,
                vaultIds,
                authorize: pathAuthorizer,
                ...(parsed.data.minimumTrust
                  ? { minimumTrust: parsed.data.minimumTrust }
                  : {}),
                limit: parsed.data.limit,
              }).catch(() => null)
            : undefined;
        const indexedHits = await executeScopedKnowledgeRetrieval(
          db,
          scopedRequest,
          retrievalAuthority,
          scopedRetrievalOptions(
            {
              plan,
              vaultIds,
              graphScopes,
              rawScopes,
              loadCodeCandidates: projectCode?.loadCandidates,
              transformer:
                useTransformer && requestDependencies.queryTransformer
                  ? {
                      port: requestDependencies.queryTransformer,
                      actorId: actor.id,
                      traceId: request.id,
                    }
                  : undefined,
              pathAuthorizer: retrievalAuthority.pathAuthorizer,
              truthConsistency: parsed.data.truthConsistency ?? "STRICT",
              onTruthState: (state) => {
                passTruth = state;
              },
              warningSink: passWarnings,
              availableChannelSink: availableChannels,
              vaultOptions: { ...vaultRanking, ...vaultReranker },
            },
            {
              ...(decidedKinds ? { decidedSourceKinds: decidedKinds } : {}),
              assistedQuerySink: (variants) => {
                assistedQueries = [...variants];
              },
              answerabilityCandidateSink: (pool) => {
                candidates = pool;
              },
            },
          ),
        );
        const retargeted = new WeakMap<SearchHit, SearchHit>();
        if (asOfContext && asOfVectorOrder === undefined)
          asOfVectorOrder = plan.channels.includes("vector")
            ? await historicalVectorOrder(db, asOfContext, parsed.data.query)
            : null;
        const historical = asOfContext
          ? historicalHits(
              asOfContext,
              parsed.data.query,
              parsed.data.limit * 4,
              parsed.data.minimumTrust,
              asOfVectorOrder,
            )
          : [];
        if (looking) {
          const found = await looking;
          if (!found) passWarnings.push("VISUAL_CHANNEL_UNAVAILABLE");
          visualPageHits = found ?? [];
        }
        const visual = visualPageHits ?? [];
        const textHits = asOfContext
          ? fuseAsOf(indexedHits, historical, asOfContext.revision, retargeted)
          : indexedHits;
        const passHits = visual.length
          ? fuseVisual(textHits, visual)
          : textHits;
        const textPool = asOfContext
          ? fuseAsOf(
              candidates ?? indexedHits,
              historical,
              asOfContext.revision,
              retargeted,
            )
          : (candidates ?? textHits);
        const pool = visual.length ? fuseVisual(textPool, visual) : textPool;
        const admissionStart = performance.now();
        const assessment = await assessCandidateAnswerability(
          requestDependencies,
          pool,
          parsed.data.query,
          {
            allowGraphSupport: plan.intent === "IMPACT_ANALYSIS",
            comparisonHits: pool,
            alsoAs: parsed.data.alsoAs,
          },
        );
        return {
          hits: passHits,
          pool,
          assessment,
          warnings: passWarnings,
          assistedQueries,
          truth: passTruth,
          admissionElapsedMs: performance.now() - admissionStart,
        };
      };
      // Adaptive query transformation: with ON_WEAK_RETRIEVAL the original
      // query runs alone first, and the transformer (translation or
      // decomposition) runs only when nothing was admitted. The corrective
      // pass still retrieves with the original query, and admission still
      // judges every candidate against it.
      const transformMode = requestDependencies.queryTransformMode ?? "ALWAYS";
      let pass: Awaited<ReturnType<typeof runRetrievalPass>>;
      let admissionElapsedMs = 0;
      let correctiveRetrieval:
        | {
            trigger: "NO_ADMITTED_EVIDENCE" | "NO_CANDIDATES";
            supported: boolean;
          }
        | undefined;
      try {
        pass = await runRetrievalPass(transformMode === "ALWAYS");
        admissionElapsedMs = pass.admissionElapsedMs;
        if (
          requestDependencies.queryTransformer &&
          transformMode === "ON_WEAK_RETRIEVAL" &&
          !pass.assessment.supported
        ) {
          const trigger =
            pass.pool.length > 0 ? "NO_ADMITTED_EVIDENCE" : "NO_CANDIDATES";
          pass = await runRetrievalPass(true);
          admissionElapsedMs += pass.admissionElapsedMs;
          correctiveRetrieval = {
            trigger,
            supported: pass.assessment.supported,
          };
          telemetry.counter("retrieval_corrective_pass", 1, {
            trigger,
            outcome: pass.assessment.supported ? "SUPPORTED" : "UNSUPPORTED",
          });
        }
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === "CONTEXT_REVISION_CHANGED"
        ) {
          return reply.code(409).send({ code: "CONTEXT_REVISION_CHANGED" });
        }
        throw error;
      }
      let hits: SearchHit[] = pass.hits;
      const answerabilityPool = pass.pool;
      const answerability = pass.assessment;
      const authorizedAssistedQueries = pass.assistedQueries;
      const truthState = pass.truth;
      retrievalWarnings.push(...pass.warnings);
      if (correctiveRetrieval)
        retrievalWarnings.push(
          `CORRECTIVE_RETRIEVAL_APPLIED:${correctiveRetrieval.trigger}`,
        );
      notifyAdmissionObservation(dependencies.admissionObservationSink, {
        surface: "search",
        mode: admissionModeOf(requestDependencies),
        query: parsed.data.query,
        authorizedVaultIds: vaultIds,
        pool: answerabilityPool,
        assessment: answerability,
        admissionElapsedMs: pass.admissionElapsedMs,
      });
      // Reader-informed ranking (opt-in): confirmed passages first.
      const readerRanked = applyReaderRanking(
        requestDependencies,
        answerabilityPool,
        answerability,
      );
      retrievalWarnings.push(...readerRanked.warnings);
      const partitioned = partitionSearchHitsByAnswerability(
        readerRanked.hits,
        answerability.supportedCandidateKeys,
      );
      recordAnswerabilityDiagnostics(answerability, "search");
      retrievalWarnings.push(
        ...evidenceVerifierDegradationWarnings(answerability),
      );
      // Every hit carries the advisory source screening of its document.
      const screenings = await documentScreenings(db, [
        ...new Set(
          [...partitioned.hits, ...partitioned.exploratoryHits].map(
            (hit) => hit.documentId,
          ),
        ),
      ]);
      const toLookAt = await documentsToLookAt(
        db,
        [...partitioned.hits, ...partitioned.exploratoryHits].map(
          (hit) => hit.documentId,
        ),
      );
      const screened = (candidates: readonly SearchHit[]) =>
        candidates
          .filter(
            (hit) =>
              flaggedSources !== "EXCLUDE" ||
              screenings.get(hit.documentId)?.outcome !== "FLAGGED",
          )
          .map((hit) => ({
            ...hit,
            screening: screeningSummary(screenings.get(hit.documentId)),
            ...lookAtSignal(toLookAt.get(hit.documentId), hit),
          }));
      const screenedHits = screened(partitioned.hits);
      const screenedExploratory = screened(partitioned.exploratoryHits);
      if (
        screenedHits.length < partitioned.hits.length ||
        screenedExploratory.length < partitioned.exploratoryHits.length
      )
        retrievalWarnings.push(FLAGGED_SOURCES_EXCLUDED);
      if (trustFloor.raised) retrievalWarnings.push(AGENT_TRUST_FLOOR_APPLIED);
      const confirmedHits = withoutRepeats(screenedHits);
      const passageReader = requestDependencies.passageReader;
      const found = rankAnswerCandidates(
        confirmedHits,
        withoutRepeats(screenedExploratory),
      );
      const readStart = performance.now();
      const reading = await readPassages(passageReader, {
        question: parsed.data.query,
        // Said in the language of the documents too, to find what to read.
        alsoAs: [...(parsed.data.alsoAs ?? []), ...authorizedAssistedQueries],
        order: found,
        confirmed: new Set(confirmedHits),
        confirmable: requestDependencies.passageReaderConfirms
          ? confirmableByReading(found, answerability.candidateSignals)
          : undefined,
        alreadyRead: admissionModeOf(requestDependencies) === "LAYERED",
      });
      const readMs = performance.now() - readStart;
      retrievalWarnings.push(...reading.warnings);
      const placed = withPlaces(reading.order, reading.confirmed);
      const supported = answerability.supported || reading.confirmed.size > 0;
      if (!supported && answerabilityPool.length > 0)
        retrievalWarnings.push(
          `ANSWERABILITY_GATE_REJECTED:${answerability.reason}`,
        );
      if (answerabilityPool.length > 0)
        telemetry.counter("retrieval_answerability_gate", 1, {
          outcome: supported ? "SUPPORTED" : "REJECTED",
          reason:
            supported && !answerability.supported
              ? "READ_SUPPORT"
              : answerability.reason,
        });
      const supportNotDemonstrated =
        answerability.reason === "SUPPORT_NOT_DEMONSTRATED" ||
        (placed.hits.length === 0 && confirmedHits.length > 0);
      await sayWhatReplaced(
        db,
        [...placed.hits, ...placed.exploratoryHits],
        retrievalAuthority.pathAuthorizer,
      );
      const inForceFirst = afterWhatReplacedThem(placed);
      hits = inForceFirst.hits.slice(0, parsed.data.limit);
      const exploratoryHits = inForceFirst.exploratoryHits.slice(
        0,
        parsed.data.limit,
      );
      const retrievalOutcome =
        hits.length > 0
          ? "SUPPORTED"
          : exploratoryHits.length > 0
            ? "EXPLORATORY_ONLY"
            : "NO_CANDIDATES";

      const sourceDiscoveryRun = parsed.data.includeSourceCandidates
        ? await runAuthorizedSourceDiscovery(db, actor, {
            spaceId: requestedSpace,
            vaultIds,
            query: parsed.data.query,
            queryVariants: authorizedAssistedQueries,
            limit: parsed.data.limit,
          })
        : null;
      if (sourceDiscoveryRun?.status === "UNAVAILABLE") {
        retrievalWarnings.push("SOURCE_CANDIDATE_DISCOVERY_UNAVAILABLE");
      }
      if (sourceDiscoveryRun) reply.header("Cache-Control", "no-store");

      // A semantic Reader may spend seconds on protected SOURCE.
      // Re-resolve live DB authorization AFTER all inference and discovery,
      // before returning any admitted or exploratory Search hit. Revocation
      // must not inherit the pre-inference access snapshot.
      // Writer requires its own independent original SOURCE revalidation.
      if (passageReader || admissionModeOf(requestDependencies) === "LAYERED") {
        try {
          const freshScope = await resolveAuthorizedKnowledgeRetrieval(
            db,
            actor,
            parsed.data,
          );
          if (
            !searchPostInferenceAuthorityUnchanged(actorScope, freshScope, [
              ...hits,
              ...exploratoryHits,
            ])
          ) {
            throw new Error("SEARCH_POST_INFERENCE_AUTHORITY_CHANGED");
          }
        } catch {
          return reply
            .code(409)
            .send({ code: "SEARCH_AUTHORIZATION_CHANGED_AFTER_INFERENCE" });
        }
      }

      const channelState = channelsConsistentWithIndex(
        plan.channels,
        index,
        capabilities.vectorAvailable,
      );
      const effectiveChannelState = effectiveRetrievalChannels(
        channelState,
        retrievalWarnings,
        availableChannels,
      );
      telemetry.counter("retrieval_requests", 1, { intent: plan.intent });
      telemetry.gauge(
        "index_revision_mismatch",
        String(index.status ?? "DEGRADED") === "CONSISTENT" ? 0 : 1,
        { projection: "aggregate" },
      );
      // What was done about it before, by people and assistants. A search
      // without it is still a search.
      const history =
        parsed.data.asOf || settingsTest || isFromInside(request)
          ? []
          : await historyReader(db, actor)
              .then((reader) =>
                reader
                  ? findInHistory(
                      db,
                      {
                        ...reader,
                        vaultIds: reader.vaultIds.filter((id) =>
                          vaultIds.includes(id),
                        ),
                      },
                      {
                        queries: [
                          parsed.data.query,
                          ...authorizedAssistedQueries,
                        ],
                        limit: 3,
                      },
                    )
                  : [],
              )
              .catch((error: unknown) => {
                request.log.warn({ error }, "the history was not searched");
                return [];
              });
      const response = {
        mode: parsed.data.mode,
        scope: {
          spaceId: requestedSpace,
          vaultIds,
          federated: parsed.data.federated,
          ...(decidedKinds ? { decidedKinds } : {}),
        },
        ...(understood ? { understood } : {}),
        intent: plan.intent,
        plan,
        degraded:
          String(index.status ?? "DEGRADED") !== "CONSISTENT" ||
          effectiveChannelState.warnings.some(warnsOfPartialSearch),
        channels: effectiveChannelState.channels,
        fusion: effectiveHybridFusion(hybridPolicy, hybridAlpha?.alpha),
        warnings: [
          ...effectiveChannelState.warnings,
          ...(asOfContext?.warnings ?? []),
        ],
        indexRevisions: index,
        ...(asOfContext
          ? {
              asOf: {
                requested: asOfContext.requested,
                revision: asOfContext.revision,
                committedAt: asOfContext.committedAt,
                historicalDocuments: new Set(
                  asOfContext.units.map((unit) => unit.documentId),
                ).size,
              },
            }
          : {}),
        truth: truthState ?? null,
        ...(correctiveRetrieval ? { correctiveRetrieval } : {}),
        retrievalOutcome,
        // What the search did, in figures: for whoever wants to see inside.
        work: {
          totalMs: Math.round(performance.now() - started),
          checkMs: Math.round(admissionElapsedMs),
          readMs: Math.round(readMs),
          candidates: found.length,
          confirmedByRules: confirmedHits.length,
          confirmed: reading.confirmed.size,
          heldBack: confirmedHits.filter((hit) => !reading.confirmed.has(hit))
            .length,
          read: reading.read,
          moved: reading.order.filter((hit, index) => hit !== found[index])
            .length,
        },
        ...(settingsTest && singleVaultId
          ? {
              settingsTest: await settingsTestReport(db, {
                spaceId: requestedSpace,
                vaultId: singleVaultId,
                test: settingsTest,
                settings: vaultSettings,
                dependencies: requestDependencies,
                deployment: settingsTestDeployment.settings,
                channels: effectiveChannelState.channels,
                rerankCandidates: vaultReranker.crossEncoderReranker
                  ? (vaultReranker.crossEncoderRerankMaxCandidates ??
                    RERANKED_BY_DEFAULT)
                  : undefined,
                rerankModel: vaultReranker.crossEncoderReranker?.id,
                transformerUsed:
                  transformMode === "ALWAYS" || !!correctiveRetrieval,
                latencyMs: {
                  total: performance.now() - started,
                  admission: admissionElapsedMs,
                },
              }),
            }
          : {}),
        hits,
        exploratoryHits,
        // What somebody did about it before, apart: nobody has approved it.
        ...(history.length ? { history } : {}),
        // Noncanonical SOURCE passages are discovery results only, and are
        // deliberately excluded from retrievalOutcome, ContextPacket and Writer.
        ...(sourceDiscoveryRun
          ? {
              sourceCandidates: sourceDiscoveryRun.candidates,
              sourceCandidateStatus: sourceDiscoveryRun.status,
              sourceCandidateCount: sourceDiscoveryRun.candidates.length,
            }
          : {}),
        noAnswer:
          hits.length === 0
            ? {
                status: "INSUFFICIENT_KNOWLEDGE",
                reason: supportNotDemonstrated
                  ? "INSUFFICIENT_SUPPORT"
                  : "NO_SUPPORTED_MATCH",
                searchedChannels: effectiveChannelState.channels,
                gaps: [
                  supportNotDemonstrated
                    ? "Retrieved candidates did not contain a concrete passage that demonstrated enough support for the answer."
                    : "No supported source-backed match was retrieved.",
                ],
                conflicts: [],
                recommendedActions: [
                  supportNotDemonstrated
                    ? "Refine the query or add an authoritative source that directly supports the requested fact."
                    : "Broaden the query or lower the minimum trust explicitly.",
                ],
                guidance: supportNotDemonstrated
                  ? "The nearest semantic candidates were too weak or ambiguous to treat as supported knowledge."
                  : "Broaden the query or lower the minimum trust explicitly.",
              }
            : null,
      };
      if (parsed.data.view !== "BRIEF") return response;
      return {
        ...(response.asOf ? { asOf: response.asOf } : {}),
        ...(understood ? { understood } : {}),
        ...briefSearchResponse(
          response,
          [parsed.data.query, ...authorizedAssistedQueries],
          parsed.data.limit,
        ),
        ...(history.length ? { history } : {}),
        ...(sourceDiscoveryRun
          ? {
              sourceCandidates: response.sourceCandidates,
              sourceCandidateStatus: response.sourceCandidateStatus,
              sourceCandidateCount: response.sourceCandidateCount,
            }
          : {}),
      };
    },
  );
}

/** Why the original has to be looked at where this passage is, if it has. */
export function lookAtSignal(
  known: ToLookAt | undefined,
  hit: Pick<SearchHit, "sourceLocation" | "fusionContributions">,
): { lookAtOriginal?: LookAtOriginal } {
  const page = hit.sourceLocation?.page;
  const reason =
    // It was found by what the page shows, not by what its text says.
    isFoundByPicture(hit)
      ? "PICTURE"
      : page && known?.pages
        ? known.pages.get(page)
        : known?.reason;
  const signal = LookAtOriginal.safeParse(reason);
  return signal.success ? { lookAtOriginal: signal.data } : {};
}

/** What a client sees of a document's screening; findings stay server-side. */
export function screeningSummary(screening: DocumentScreening | undefined): {
  outcome: "CLEAR" | "FLAGGED" | "NOT_SCREENED";
  reason?: string;
} {
  if (!screening) return { outcome: "NOT_SCREENED" };
  return {
    outcome: screening.outcome,
    ...(screening.outcome === "FLAGGED" && screening.reason
      ? { reason: screening.reason }
      : {}),
  };
}
