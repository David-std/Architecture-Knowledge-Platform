import { GitKnowledgeStore } from "@akp/git-store";
import {
  type AsOfContext,
  asOfPathAuthorizer,
  fuseAsOf,
  historicalHits,
  historicalVectorOrder,
  resolveAsOfContext,
} from "../retrieval/as-of.js";
import { managedRepositoryPath } from "../managed-repository.js";
import { scopedRetrievalOptions } from "./scoped-retrieval-options.js";
import { notifyAdmissionObservation } from "../admission-observation.js";
import {
  AGENT_TRUST_FLOOR_APPLIED,
  FLAGGED_SOURCES_EXCLUDED,
  agentContentFloor,
  raiseTrust,
} from "../agent-content-policy.js";
import { documentScreenings } from "@akp/postgres";
import {
  effectiveHybridFusion,
  loadVaultRetrievalSettings,
  mergeRetrievalPolicy,
  vaultRetrievalDefaults,
} from "./retrieval-settings.js";
import type { FastifyInstance } from "fastify";
import {
  PostgresAuthorizationPort,
  PostgresTemporalTruthStore,
  type Postgres,
} from "@akp/postgres";
import {
  ContextContinuationResponse,
  ContextPacket as ContextPacketSchema,
  ContextRequest,
  type SearchHit,
  type SearchRequest as SearchInput,
} from "@akp/contracts";
import {
  buildContextPacket,
  buildContextPacketPair,
  ContextPacketBudgetError,
  contextBudgetForIntent,
  planQuery,
  retrievalAnswerabilityCandidateKey,
  type ContextContinuationPayload,
} from "@akp/retrieval";
import {
  runAuthorizedSourceDiscovery,
  sourceDiscoveryFromCandidates,
  sourceDiscoveryStillReadable,
} from "../source-passage-candidates.js";
import { observeSourcePassageEvidence } from "../source-reader-observations.js";
import { withSpan } from "@akp/observability";
import {
  actorOf,
  hasSpaceAccess,
  requirePermission,
  requirePrincipalAction,
} from "../auth.js";
import { resolveProjectCodeRetrieval } from "../project-code-retrieval.js";
import {
  assertReasoningRetrievalSupported,
  executeApplicationReasoning,
  type ReasoningRetrievalInvocation,
} from "../reasoning-runtime.js";
import {
  AuthorizedRetrievalScope,
  resolveAuthorizedKnowledgeRetrieval,
  retrievalAuthorizationErrorStatus,
  searchPostInferenceAuthorityUnchanged,
} from "../retrieval/authorized-scope.js";
import {
  pathAllowedByScopes,
  rawScopesForActor,
  requiresSourceRead,
  sameStringSet,
  UUID_PATTERN,
} from "../retrieval/scope-policy.js";
import {
  evidenceLocatorAllowed,
  sanitizeEvidenceLocator,
} from "../retrieval/evidence-locator.js";
import {
  activeCommunityIndexAvailable,
  activeVectorProviderAvailable,
  vectorChannelDisabledByConfiguration,
  channelsConsistentWithIndex,
  combineVaultIndexRows,
  effectiveRetrievalChannels,
  planAuthorizedKnowledgeQuery,
  plannerCapabilitiesForIndex,
  reasoningRevisionSetFromRows,
  RetrievalChannel,
  sameReasoningRevisionSet,
} from "../retrieval/index-readiness.js";
import {
  executeScopedKnowledgeRetrieval,
  kindOf,
  mayPrioritizeGovernedRule,
  RetrievalExecutionOptions,
  RetrievalTruthState,
  telemetry,
  TRUST_RANK,
} from "../retrieval/query-knowledge.js";
import {
  admissionModeOf,
  assessCandidateAnswerability,
  evidenceVerifierDegradationWarnings,
  recordAnswerabilityDiagnostics,
  SearchRouteDependencies,
} from "../retrieval/answerability-assessment.js";
import {
  CurrentContextDocumentRow,
  modeAllowsCurrentDocument,
  readableContextSnapshot,
  sameAuthorizedVaultAccess,
  sameGraphScopeSet,
  StoredContextContinuationRow,
  StoredContextPacketRow,
} from "../retrieval/context-snapshot.js";

/**
 * POST /v1/context and the generated ContextPacket reads. They share the
 * authorized retrieval scope, engine and answerability wiring of Search.
 */
export function registerContextRoutes(
  app: FastifyInstance,
  db: Postgres,
  dependencies: SearchRouteDependencies = {},
): void {
  app.get<{ Params: { id: string } }>(
    "/v1/generated-context-packets/:id",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      if (!UUID_PATTERN.test(request.params.id)) {
        return reply
          .code(404)
          .send({ code: "GENERATED_CONTEXT_PACKET_NOT_FOUND" });
      }
      const actor = actorOf(request);
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      const result = await db.pool.query<StoredContextPacketRow>(
        `
        select id,space_id,corpus_revision,packet_hash,request,packet
          from context_packets
         where id=$1 and (expires_at is null or expires_at > now())
         limit 1
        `,
        [request.params.id],
      );
      const row = result.rows[0];
      if (!row) {
        return reply
          .code(404)
          .send({ code: "GENERATED_CONTEXT_PACKET_NOT_FOUND" });
      }
      const parsedPacket = ContextPacketSchema.safeParse(row.packet);
      if (!parsedPacket.success) {
        return reply
          .code(404)
          .send({ code: "GENERATED_CONTEXT_PACKET_NOT_FOUND" });
      }
      const readable = await readableContextSnapshot(
        db,
        actor,
        row,
        parsedPacket.data.sections,
      );
      if (!readable) {
        return reply
          .code(404)
          .send({ code: "GENERATED_CONTEXT_PACKET_NOT_FOUND" });
      }
      return readable.packet;
    },
  );

  app.get<{ Params: { id: string; handle: string } }>(
    "/v1/generated-context-packets/:id/continuations/:handle",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      if (
        !UUID_PATTERN.test(request.params.id) ||
        !/^[a-f0-9]{64}$/.test(request.params.handle)
      ) {
        return reply.code(404).send({ code: "CONTEXT_CONTINUATION_NOT_FOUND" });
      }
      const actor = actorOf(request);
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      const result = await db.pool.query<StoredContextContinuationRow>(
        `
        select p.id,p.space_id,p.corpus_revision,p.packet_hash,p.request,p.packet,
               c.handle,c.reason,c.remaining_tokens,c.sections
          from context_packets p
          join context_packet_continuations c on c.packet_id=p.id
         where p.id=$1 and c.handle=$2
           and (p.expires_at is null or p.expires_at > now())
         limit 1
        `,
        [request.params.id, request.params.handle],
      );
      const row = result.rows[0];
      const sectionsResult = ContextPacketSchema.shape.sections.safeParse(
        row?.sections,
      );
      if (!row || !sectionsResult.success || sectionsResult.data.length === 0) {
        return reply.code(404).send({ code: "CONTEXT_CONTINUATION_NOT_FOUND" });
      }
      const readable = await readableContextSnapshot(
        db,
        actor,
        row,
        sectionsResult.data,
      );
      if (!readable) {
        return reply.code(404).send({ code: "CONTEXT_CONTINUATION_NOT_FOUND" });
      }
      const response = ContextContinuationResponse.safeParse({
        packetId: readable.packet.packetId,
        packetHash: readable.packet.packetHash,
        corpusRevision: readable.packet.corpusRevision,
        scope: readable.packet.scope,
        continuation: {
          handle: row.handle,
          reason: row.reason,
          remainingTokens: Number(row.remaining_tokens),
        },
        sections: sectionsResult.data,
      });
      if (!response.success) {
        return reply.code(404).send({ code: "CONTEXT_CONTINUATION_NOT_FOUND" });
      }
      return response.data;
    },
  );

  app.post(
    "/v1/context",
    {
      preHandler: [
        requirePermission("knowledge:read"),
        requirePrincipalAction("knowledge:read"),
      ],
    },
    async (request, reply) => {
      const body = request.body as Record<string, unknown>;
      const parsed = ContextRequest.safeParse(body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_CONTEXT_REQUEST",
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
      if (
        parsed.data.includeSourceCandidates &&
        parsed.data.packetMode === "COMPACT_AGENT_PACKET"
      ) {
        return reply.code(400).send({
          code: "SOURCE_DISCOVERY_FULL_PACKET_REQUIRED",
        });
      }
      const packetMode = parsed.data.packetMode;
      const requestedSpace = parsed.data.spaceId;
      if (!hasSpaceAccess(actorOf(request), requestedSpace, "knowledge:read")) {
        return reply.code(403).send({ code: "SPACE_ACCESS_DENIED" });
      }
      const actor = actorOf(request);
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      // Agents never receive less than their knowledge base's floor.
      const agentFloor = await agentContentFloor(db, actor);
      const trustFloor = raiseTrust(
        parsed.data.minimumTrust,
        agentFloor?.minimumTrust,
      );
      if (trustFloor.minimumTrust)
        parsed.data.minimumTrust = trustFloor.minimumTrust;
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

      const contextSessionId = parsed.data.sessionId ?? null;
      const contextObjectRefId = parsed.data.objectRefId ?? null;
      if (contextObjectRefId && !contextSessionId) {
        return reply
          .code(400)
          .send({ code: "CONTEXT_OBJECT_SESSION_REQUIRED" });
      }
      if (contextSessionId) {
        if (
          actor.principalKind === "AGENT_PROCESS" &&
          actor.principalSessionId !== contextSessionId
        ) {
          return reply.code(404).send({ code: "SESSION_NOT_FOUND" });
        }
        const sessionScope = await db.pool.query<{
          space_id: string;
          vault_id: string;
        }>(
          `select s.space_id,s.vault_id
             from agent_sessions s
             join workspace_session_participants p
               on p.session_id=s.id
              and p.user_id=$2
              and p.left_at is null
            where s.id=$1
            limit 1`,
          [contextSessionId, actor.id],
        );
        const sessionRow = sessionScope.rows[0];
        if (
          !sessionRow ||
          sessionRow.space_id !== requestedSpace ||
          parsed.data.federated ||
          vaultIds.length !== 1 ||
          vaultIds[0] !== sessionRow.vault_id ||
          accessByVault[sessionRow.vault_id]?.pathPrefix !== null
        ) {
          return reply.code(404).send({ code: "SESSION_NOT_FOUND" });
        }
        if (contextObjectRefId) {
          const objectRef = await db.pool.query<{ id: string }>(
            `select id
               from external_object_refs
              where id=$1 and session_id=$2 and vault_id=$3
              limit 1`,
            [contextObjectRefId, contextSessionId, sessionRow.vault_id],
          );
          if (!objectRef.rowCount) {
            return reply
              .code(404)
              .send({ code: "EXTERNAL_OBJECT_REF_NOT_FOUND" });
          }
        }
      }

      const {
        packetMode: _packetMode,
        contextLevel: requestedContextLevel,
        maxTokens: requestedMaxTokens,
        reasoningMode: requestedReasoningMode,
        sessionId: _sessionId,
        objectRefId: _objectRefId,
        asOf: requestedAsOf,
        ...contextSearchRequest
      } = parsed.data;
      // As-of (ADR 0007): a session pins the current revision set and a
      // reasoning plan reads current truth, so neither mixes with history.
      let asOfContext: AsOfContext | undefined;
      if (requestedAsOf) {
        if (contextSessionId)
          return reply.code(400).send({ code: "AS_OF_SESSION_UNSUPPORTED" });
        if (requestedReasoningMode === "PLAN")
          return reply.code(400).send({ code: "AS_OF_PLAN_UNSUPPORTED" });
        try {
          asOfContext = await resolveAsOfContext(
            db,
            new GitKnowledgeStore(managedRepositoryPath()),
            {
              asOf: requestedAsOf,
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
      const retrievalAuthority = asOfContext
        ? {
            ...actorScope,
            pathAuthorizer: asOfPathAuthorizer(asOfContext, pathAuthorizer),
          }
        : actorScope;
      const asOfRetargeted = new WeakMap<SearchHit, SearchHit>();
      // Every later scope check uses the as-of filter when one applies.
      const retrievalPathAuthorizer = retrievalAuthority.pathAuthorizer;
      const scopedRequest: SearchInput = {
        ...contextSearchRequest,
        vaultIds,
        ...(vaultIds.length === 1 ? { vaultId: vaultIds[0] } : {}),
      };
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
          pathAuthorizer: retrievalPathAuthorizer,
        });
      } catch (error) {
        const code =
          error instanceof Error
            ? error.message
            : "PROJECT_CODE_NOT_FOUND_OR_UNAUTHORIZED";
        return reply.code(404).send({ code });
      }
      const indexRows = await db.pool.query(
        `
        select i.vault_id,i.corpus_revision,i.lexical_revision,i.vector_revision,
               i.graph_revision,i.context_pack_revision,i.status,i.warnings,
               i.retrieval_configuration_version,
               (
                 select c.community_revision
                   from community_index_revisions c
                  where c.space_id=i.space_id and c.vault_id=i.vault_id
                    and c.status='ACTIVE' and c.stale=false
                    and c.graph_revision=i.graph_revision
                  order by c.activated_at desc nulls last,c.updated_at desc
                  limit 1
               ) community_revision
          from vault_index_revisions i
         where i.space_id=$1 and i.vault_id=any($2::uuid[])
         order by i.vault_id
        `,
        [requestedSpace, vaultIds],
      );
      const indexRow = combineVaultIndexRows(indexRows.rows);
      const capabilities = plannerCapabilitiesForIndex(indexRow, {
        vectorProviderAvailable: await activeVectorProviderAvailable(
          db,
          requestedSpace,
          vaultIds,
        ),
        communityAvailable: await activeCommunityIndexAvailable(
          db,
          requestedSpace,
          indexRows.rows,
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
      const intent = plan.intent;
      const maxTokens = contextBudgetForIntent(intent, requestedMaxTokens);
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
      ];
      const availableChannels = new Set<RetrievalChannel>();
      const authorizedAssistedQueries: string[] = [];
      let truthState: RetrievalTruthState | undefined;
      let directAnswerabilityCandidates: readonly SearchHit[] | undefined;
      let reasoningTrace: unknown = null;
      let reasoningExecutionMode: "DIRECT" | "PLAN" | "DIRECT_FALLBACK" =
        "DIRECT";

      // Context honours the same knowledge base defaults as Search, so one
      // question retrieves the same evidence on both surfaces.
      const vaultSettings =
        vaultIds.length === 1 && vaultIds[0]
          ? await loadVaultRetrievalSettings(db, vaultIds[0])
          : {};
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
        dependencies,
      );

      const sharedRetrieval = {
        vaultIds,
        graphScopes,
        rawScopes,
        codeCandidates: projectCode?.candidates,
        transformer: dependencies.queryTransformer
          ? {
              port: dependencies.queryTransformer,
              actorId: actor.id,
              traceId: request.id,
            }
          : undefined,
        pathAuthorizer: retrievalAuthority.pathAuthorizer,
        truthConsistency: parsed.data.truthConsistency ?? "STRICT",
        onTruthState: (state: RetrievalTruthState) => {
          truthState = state;
        },
        warningSink: retrievalWarnings,
        availableChannelSink: availableChannels,
      } as const;
      const directRetrieval = async () => {
        const indexed = await indexedRetrieval();
        if (!asOfContext) return indexed;
        const vectorOrder = plan.channels.includes("vector")
          ? await historicalVectorOrder(db, asOfContext, parsed.data.query)
          : null;
        const historical = historicalHits(
          asOfContext,
          parsed.data.query,
          parsed.data.limit * 4,
          scopedRequest.minimumTrust,
          vectorOrder,
        );
        if (directAnswerabilityCandidates)
          directAnswerabilityCandidates = fuseAsOf(
            directAnswerabilityCandidates,
            historical,
            asOfContext.revision,
            asOfRetargeted,
          );
        return fuseAsOf(
          indexed,
          historical,
          asOfContext.revision,
          asOfRetargeted,
        );
      };
      const indexedRetrieval = () =>
        executeScopedKnowledgeRetrieval(
          db,
          scopedRequest,
          retrievalAuthority,
          scopedRetrievalOptions(
            {
              ...sharedRetrieval,
              plan,
              vaultOptions: { ...vaultRanking, ...vaultReranker },
            },
            {
              assistedQuerySink: (variants) => {
                authorizedAssistedQueries.splice(
                  0,
                  authorizedAssistedQueries.length,
                  ...variants,
                );
              },
              answerabilityCandidateSink: (candidates) => {
                directAnswerabilityCandidates = candidates;
              },
            },
          ),
        );

      const reasoningRetrieval = async (
        invocation: ReasoningRetrievalInvocation,
        signal: AbortSignal,
      ): Promise<SearchHit[]> => {
        if (signal.aborted) throw new Error("REASONING_EXECUTION_ABORTED");
        assertReasoningRetrievalSupported(invocation);

        const operatorIntent =
          invocation.kind === "RESOLVE_ENTITY" ||
          invocation.kind === "EXACT_LOOKUP"
            ? "EXACT_LOOKUP"
            : invocation.kind === "SEARCH_CODE"
              ? "PROJECT_CODE"
              : invocation.kind === "TRAVERSE_TYPED" ||
                  invocation.kind === "PPR_EXPAND"
                ? "IMPACT_ANALYSIS"
                : invocation.kind === "COMMUNITY_SEARCH"
                  ? invocation.strategy === "GLOBAL"
                    ? "GLOBAL_SYNTHESIS"
                    : "CONCEPTUAL"
                  : invocation.kind === "LOAD_RAW"
                    ? "SOURCE_VERIFICATION"
                    : "CONCEPTUAL";
        const operatorRequest: SearchInput = {
          ...scopedRequest,
          query: invocation.query,
          intent: operatorIntent,
          limit: Math.max(1, Math.min(100, invocation.limit)),
          ...(invocation.kind === "LOAD_RAW" ? { mode: "RAW_ONLY" } : {}),
          ...(invocation.kind === "SEARCH_CODE"
            ? { mode: "PROJECT_CODE" }
            : {}),
        };
        const operatorPlan = planQuery(invocation.query, {
          requestedIntent: operatorIntent,
          capabilities,
          queryShape: {
            permissionSensitiveFederated:
              operatorRequest.federated || vaultIds.length > 1,
            ...(operatorRequest.projectId ? { ticketWorkProcess: true } : {}),
            ...(operatorRequest.mode === "PROJECT_CODE"
              ? { codeSymbolOrPath: true }
              : {}),
            ...(invocation.kind === "TRAVERSE_TYPED" ||
            invocation.kind === "PPR_EXPAND"
              ? { multiHop: true }
              : {}),
          },
        });
        retrievalWarnings.push(
          ...operatorPlan.omittedChannels.map(
            (channel) =>
              `REASONING_${invocation.kind}_CHANNEL_OMITTED:${channel}`,
          ),
        );

        // Reasoning steps rank with the knowledge base's settings but do not
        // apply its reranker, as before.
        const executionOptions: RetrievalExecutionOptions =
          scopedRetrievalOptions({
            ...sharedRetrieval,
            plan: operatorPlan,
            vaultOptions: vaultRanking,
          });

        switch (invocation.kind) {
          case "RESOLVE_ENTITY":
          case "EXACT_LOOKUP":
          case "SEARCH_LEXICAL":
            executionOptions.channels = ["exact", "lexical"];
            break;
          case "SEARCH_VECTOR":
            executionOptions.channels = ["vector"];
            break;
          case "SEARCH_CODE":
            executionOptions.channels = ["code", "exact", "lexical"];
            break;
          case "TRAVERSE_TYPED":
            executionOptions.channels = ["exact", "graph"];
            executionOptions.graphPolicy = {
              maxHops: invocation.maxHops ?? 3,
              directionPolicy: invocation.direction ?? "both",
              // A plan's empty relation list means "every relation type";
              // the graph policy reads an explicit empty list as "none".
              ...(invocation.relationTypes?.length
                ? { allowedRelationTypes: invocation.relationTypes }
                : {}),
              maxCandidates: invocation.limit,
            };
            break;
          case "PPR_EXPAND":
            executionOptions.channels = ["exact", "graph"];
            executionOptions.retrievalPolicy = mergeRetrievalPolicy(
              hybridPolicy,
              {
                graphMode: "ASSOCIATIVE",
                channels: {
                  GRAPH_PPR: { enabled: true, weight: 1.1 },
                },
              },
            );
            executionOptions.pprPolicy = {
              restartProbability: 1 - (invocation.damping ?? 0.85),
              maxIterations: invocation.maxIterations ?? 100,
              maxNodes: Math.max(100, invocation.limit * 4),
              minimumScore: 0,
              perScopeCap: invocation.limit,
            };
            break;
          case "COMMUNITY_SEARCH":
            executionOptions.channels = ["lexical", "graph"];
            executionOptions.retrievalPolicy = mergeRetrievalPolicy(
              hybridPolicy,
              {
                graphMode: invocation.strategy ?? "GLOBAL",
                channels: {
                  COMMUNITY: { enabled: true, weight: 1.1 },
                },
              },
            );
            break;
          case "LOAD_RAW":
            executionOptions.channels = ["raw"];
            break;
        }

        const result = await executeScopedKnowledgeRetrieval(
          db,
          operatorRequest,
          retrievalAuthority,
          executionOptions,
        );
        if (signal.aborted) throw new Error("REASONING_EXECUTION_ABORTED");
        return result;
      };

      let hits: SearchHit[];
      try {
        if (requestedReasoningMode === "PLAN") {
          try {
            if (indexRows.rows.length !== vaultIds.length) {
              throw new Error("REASONING_REVISION_SET_INCOMPLETE");
            }
            const reasoningConfigurationVersion = String(
              indexRow.retrieval_configuration_version ?? "rrf-v1",
            );
            const reasoningRevisionSet = reasoningRevisionSetFromRows(
              requestedSpace,
              indexRows.rows,
              reasoningConfigurationVersion,
            );
            const reasoningTruthStore = new PostgresTemporalTruthStore(db);
            const reasoningTruthSnapshot =
              await reasoningTruthStore.captureSnapshot(
                requestedSpace,
                vaultIds,
              );
            const reasoningProfileVersions = new Map(
              indexRows.rows.map((row) => [
                String(row.vault_id ?? ""),
                String(row.retrieval_configuration_version ?? "rrf-v1"),
              ]),
            );
            const reasoningRevisionGuard = async () => {
              try {
                const principalState = await db.pool.query<{
                  policy_revision: number;
                  state: string;
                  parent_state: string | null;
                }>(
                  `
                  select p.policy_revision,p.state,parent.state parent_state
                    from principals p
                    left join principals parent
                      on parent.id=p.parent_principal_id
                   where p.id=$1
                   limit 1
                  `,
                  [actor.principalId],
                );
                const currentPrincipal = principalState.rows[0];
                if (
                  !currentPrincipal ||
                  currentPrincipal.state !== "ACTIVE" ||
                  (actor.parentPrincipalId &&
                    currentPrincipal.parent_state !== "ACTIVE") ||
                  Number(currentPrincipal.policy_revision) !==
                    actor.principalPolicyRevision
                ) {
                  return false;
                }
                const currentScope = await new PostgresAuthorizationPort(
                  db,
                ).resolveVaultScope({
                  userId: actor.id,
                  spaceId: requestedSpace,
                  permission: "knowledge:read",
                  ...(principalVaultId
                    ? { vaultId: principalVaultId }
                    : parsed.data.vaultId
                      ? { vaultId: parsed.data.vaultId }
                      : {}),
                  vaultIds: principalVaultId
                    ? [principalVaultId]
                    : parsed.data.vaultIds,
                  federated: principalVaultId ? false : parsed.data.federated,
                });
                if (
                  !sameStringSet(currentScope.vaultIds, vaultIds) ||
                  !sameAuthorizedVaultAccess(
                    accessByVault,
                    currentScope.accessByVault,
                  )
                ) {
                  return false;
                }
                const currentRawScopes = rawScopesForActor(
                  actor,
                  requestedSpace,
                  currentScope.accessByVault,
                );
                if (!sameGraphScopeSet(rawScopes, currentRawScopes)) {
                  return false;
                }
                const currentIndexRows = await db.pool.query(
                  `
                  select i.vault_id,i.corpus_revision,i.lexical_revision,
                         i.vector_revision,i.graph_revision,
                         i.context_pack_revision,i.status,i.warnings,
                         i.retrieval_configuration_version,
                         (
                           select c.community_revision
                             from community_index_revisions c
                            where c.space_id=i.space_id
                              and c.vault_id=i.vault_id
                              and c.status='ACTIVE' and c.stale=false
                              and c.graph_revision=i.graph_revision
                            order by c.activated_at desc nulls last,
                                     c.updated_at desc
                            limit 1
                         ) community_revision
                    from vault_index_revisions i
                   where i.space_id=$1 and i.vault_id=any($2::uuid[])
                   order by i.vault_id
                  `,
                  [requestedSpace, vaultIds],
                );
                if (currentIndexRows.rows.length !== vaultIds.length) {
                  return false;
                }
                if (
                  currentIndexRows.rows.some(
                    (row) =>
                      reasoningProfileVersions.get(
                        String(row.vault_id ?? ""),
                      ) !==
                      String(row.retrieval_configuration_version ?? "rrf-v1"),
                  )
                ) {
                  return false;
                }
                const currentCombinedIndex = combineVaultIndexRows(
                  currentIndexRows.rows,
                );
                const currentRevisionSet = reasoningRevisionSetFromRows(
                  requestedSpace,
                  currentIndexRows.rows,
                  String(
                    currentCombinedIndex.retrieval_configuration_version ??
                      "rrf-v1",
                  ),
                );
                if (
                  !sameReasoningRevisionSet(
                    reasoningRevisionSet,
                    currentRevisionSet,
                  )
                ) {
                  return false;
                }
                return reasoningTruthStore.snapshotUnchanged(
                  reasoningTruthSnapshot,
                );
              } catch {
                return false;
              }
            };
            const reasoned = await executeApplicationReasoning({
              request: { ...scopedRequest, intent },
              revisionSet: reasoningRevisionSet,
              validationContext: {
                currentRevisionSet: reasoningRevisionSet,
                policy: {
                  authorizedSpaceId: requestedSpace,
                  authorizedVaultIds: vaultIds,
                  ...(parsed.data.projectId
                    ? { authorizedProjectIds: [parsed.data.projectId] }
                    : {}),
                  rawAllowed: capabilities.rawAllowed,
                  maxSteps: 32,
                  maxWallMs: 30_000,
                  maxTokens: Math.max(64_000, maxTokens * 2),
                  maxCost: 2,
                  maxFanout: 8,
                  maxGraphHops: 3,
                  allowExternalPeers: false,
                  allowedExternalPeerIds: [],
                  pathAuthorizer: (vaultId, prefix) =>
                    retrievalPathAuthorizer(prefix, vaultId),
                },
              },
              capabilities,
              corpusRevision: String(indexRow.corpus_revision ?? "unknown"),
              indexRevisions: {
                corpus: String(indexRow.corpus_revision ?? "unknown"),
                lexical: indexRow.lexical_revision
                  ? String(indexRow.lexical_revision)
                  : null,
                vector: indexRow.vector_revision
                  ? String(indexRow.vector_revision)
                  : null,
                graph: indexRow.graph_revision
                  ? String(indexRow.graph_revision)
                  : null,
                contextPack: indexRow.context_pack_revision
                  ? String(indexRow.context_pack_revision)
                  : null,
                codeGraph: projectCode?.revision ?? null,
              },
              retrievalConfiguration: {
                version: String(
                  indexRow.retrieval_configuration_version ?? "rrf-v1",
                ),
                source: "v1-context",
              },
              retrieve: reasoningRetrieval,
              revisionGuard: reasoningRevisionGuard,
              traceSink: {
                persist: async (trace) => {
                  await db.pool.query(
                    `insert into reasoning_execution_traces(
                       space_id,actor_id,principal_id,request_id,vault_ids,
                       plan_id,schema_version,intent,revision_set_hash,
                       started_at,completed_at,status,steps,warnings,budget
                     ) values(
                       $1,$2,$3,$4,$5::uuid[],$6,$7,$8,$9,
                       $10::timestamptz,$11::timestamptz,$12,
                       $13::jsonb,$14::jsonb,$15::jsonb
                     )`,
                    [
                      requestedSpace,
                      actor.id,
                      actor.principalId,
                      request.id,
                      vaultIds,
                      trace.planId,
                      trace.schemaVersion,
                      trace.intent,
                      trace.revisionSetHash,
                      trace.startedAt,
                      trace.completedAt,
                      trace.status,
                      JSON.stringify(trace.steps),
                      JSON.stringify(trace.warnings),
                      JSON.stringify(trace.budget),
                    ],
                  );
                },
              },
              ...(dependencies.contextTokenizer
                ? { tokenizer: dependencies.contextTokenizer }
                : {}),
              contextLevel: requestedContextLevel,
              contextMaxTokens: maxTokens,
            });
            if (reasoned.execution.tracePersistence !== "PERSISTED") {
              throw new Error("REASONING_TRACE_PERSIST_FAILED");
            }

            const finalIndexRows = await db.pool.query(
              `
              select i.vault_id,i.corpus_revision,i.lexical_revision,
                     i.vector_revision,i.graph_revision,i.context_pack_revision,
                     i.status,i.warnings,i.retrieval_configuration_version,
                     (
                       select c.community_revision
                         from community_index_revisions c
                        where c.space_id=i.space_id and c.vault_id=i.vault_id
                          and c.status='ACTIVE' and c.stale=false
                          and c.graph_revision=i.graph_revision
                        order by c.activated_at desc nulls last,c.updated_at desc
                        limit 1
                     ) community_revision
                from vault_index_revisions i
               where i.space_id=$1 and i.vault_id=any($2::uuid[])
               order by i.vault_id
              `,
              [requestedSpace, vaultIds],
            );
            if (finalIndexRows.rows.length !== vaultIds.length) {
              throw new Error("CONTEXT_REVISION_CHANGED");
            }
            const finalCombinedIndex = combineVaultIndexRows(
              finalIndexRows.rows,
            );
            const finalRevisionSet = reasoningRevisionSetFromRows(
              requestedSpace,
              finalIndexRows.rows,
              String(
                finalCombinedIndex.retrieval_configuration_version ?? "rrf-v1",
              ),
            );
            if (
              !sameReasoningRevisionSet(reasoningRevisionSet, finalRevisionSet)
            ) {
              throw new Error("CONTEXT_REVISION_CHANGED");
            }
            if (!(await reasoningRevisionGuard())) {
              throw new Error("CONTEXT_REVISION_CHANGED");
            }
            const verifiedTrace = await db.pool.query(
              `update reasoning_execution_traces
                  set revision_verified=true
                where space_id=$1 and request_id=$2 and plan_id=$3
                  and revision_verified=false`,
              [requestedSpace, request.id, reasoned.reasoningTrace.planId],
            );
            if (verifiedTrace.rowCount !== 1) {
              throw new Error("REASONING_TRACE_VERIFY_FAILED");
            }

            hits = reasoned.hits;
            reasoningTrace = reasoned.reasoningTrace;
            reasoningExecutionMode = "PLAN";
            retrievalWarnings.push(
              `REASONING_PLAN_EXECUTED:${reasoned.execution.status}`,
            );
            if (reasoned.execution.status === "PARTIAL") {
              retrievalWarnings.push("REASONING_PLAN_PARTIAL_CONTEXT");
            }
          } catch (error) {
            const code =
              error instanceof Error
                ? error.message
                : "REASONING_PLAN_EXECUTION_FAILED";
            if (code === "CONTEXT_REVISION_CHANGED") throw error;
            reasoningExecutionMode = "DIRECT_FALLBACK";
            retrievalWarnings.push(`REASONING_PLAN_FALLBACK:${code}`);
            hits = await directRetrieval();
          }
        } else {
          hits = await directRetrieval();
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
      const answerabilityPool =
        reasoningExecutionMode !== "PLAN" && directAnswerabilityCandidates
          ? directAnswerabilityCandidates
          : hits;
      const answerabilityContext = {
        allowGraphSupport:
          plan.intent === "IMPACT_ANALYSIS" ||
          (reasoningExecutionMode === "PLAN" &&
            hits.some((hit) =>
              (hit.fusionContributions ?? []).some(
                (contribution) =>
                  contribution.channel === "graph" ||
                  contribution.channel === "graph-ppr",
              ),
            )),
        comparisonHits: answerabilityPool,
      };
      const admissionStart = performance.now();
      const answerability = await assessCandidateAnswerability(
        dependencies,
        answerabilityPool,
        parsed.data.query,
        answerabilityContext,
      );
      notifyAdmissionObservation(dependencies.admissionObservationSink, {
        surface: "context",
        mode: admissionModeOf(dependencies),
        query: parsed.data.query,
        authorizedVaultIds: vaultIds,
        pool: answerabilityPool,
        assessment: answerability,
        admissionElapsedMs: performance.now() - admissionStart,
      });
      recordAnswerabilityDiagnostics(answerability, "context");
      retrievalWarnings.push(
        ...evidenceVerifierDegradationWarnings(answerability),
      );
      const supportedCandidateKeys = new Set(
        answerability.supportedCandidateKeys,
      );
      if (!answerability.supported && answerabilityPool.length > 0) {
        retrievalWarnings.push(
          `ANSWERABILITY_GATE_REJECTED:${answerability.reason}`,
        );
        telemetry.counter("retrieval_answerability_gate", 1, {
          outcome: "REJECTED",
          reason: answerability.reason,
          surface: "context",
        });
        hits = [];
      } else if (answerabilityPool.length > 0) {
        telemetry.counter("retrieval_answerability_gate", 1, {
          outcome: "SUPPORTED",
          reason: answerability.reason,
          surface: "context",
        });
        const supportedPool = answerabilityPool.filter((hit) =>
          supportedCandidateKeys.has(retrievalAnswerabilityCandidateKey(hit)),
        );
        hits = supportedPool.slice(0, scopedRequest.limit);
      }
      // Agents never receive documents the source screening flagged, unless
      // their knowledge base allows it.
      if (agentFloor?.flaggedSources === "EXCLUDE" && hits.length) {
        const screenings = await documentScreenings(db, [
          ...new Set(hits.map((hit) => hit.documentId)),
        ]);
        const kept = hits.filter(
          (hit) => screenings.get(hit.documentId)?.outcome !== "FLAGGED",
        );
        if (kept.length < hits.length) {
          retrievalWarnings.push(FLAGGED_SOURCES_EXCLUDED);
          hits = kept;
        }
      }
      if (trustFloor.raised) retrievalWarnings.push(AGENT_TRUST_FLOOR_APPLIED);

      type MaterialConflictRow = {
        id: string;
        topic: string;
        status: string;
        resolution: string | null;
        members: string[];
      };
      const conflicts =
        hits.length === 0
          ? { rows: [] as MaterialConflictRow[] }
          : await db.pool.query<MaterialConflictRow>(
              `
              select c.id,c.topic,c.status,c.resolution,
                     array_agg(distinct all_members.document_id)::uuid[] members
                from contradiction_clusters c
                join contradiction_members matched
                  on matched.cluster_id=c.id
                join contradiction_members all_members
                  on all_members.cluster_id=c.id
               where matched.document_id=any($1::uuid[])
                 and c.space_id=$2
                 and c.vault_id=any($3::uuid[])
                 and c.status <> 'RESOLVED'
               group by c.id,c.topic,c.status,c.resolution
               order by c.id
              `,
              [hits.map((hit) => hit.documentId), requestedSpace, vaultIds],
            );
      const hitIds = new Set(hits.map((hit) => hit.documentId));
      const missingConflictMemberIds = [
        ...new Set(
          conflicts.rows.flatMap((conflict) =>
            (conflict.members ?? []).filter(
              (documentId) => !hitIds.has(documentId),
            ),
          ),
        ),
      ];
      const counterpartRows =
        missingConflictMemberIds.length === 0
          ? { rows: [] as Array<Record<string, unknown>> }
          : await db.pool.query(
              `
              select d.id,d.space_id,d.vault_id,d.external_id,d.current_revision,
                     d.path,d.title,d.type,d.layer,d.trust_tier,d.lifecycle,
                     d.body_cache,d.refresh_status,
                     coalesce(
                       jsonb_agg(distinct jsonb_build_object(
                         'id',cited.id,'spaceId',cited.space_id,
                         'vaultId',cited.vault_id,'path',cited.path,
                         'revision',cited.current_revision
                       )) filter (where cited.id is not null),
                       '[]'::jsonb
                     ) citations,
                     coalesce(
                       jsonb_agg(distinct e.locator)
                         filter (where e.id is not null),
                       '[]'::jsonb
                     ) evidence_locators
                from knowledge_documents d
                left join knowledge_relations r
                  on r.from_document_id=d.id
                 and r.space_id=d.space_id
                 and r.relation_type in ('supports','derives_from','related_to')
                left join knowledge_documents cited
                  on cited.id=r.to_document_id
                 and cited.space_id=d.space_id
                 and cited.vault_id is not distinct from d.vault_id
                 and cited.lifecycle in ('ACTIVE','DISPUTED')
                 and cited.refresh_status not in ('STALE_BLOCKED','INVALID')
                left join document_evidence de on de.document_id=d.id
                left join evidence e
                  on e.id=de.evidence_id
                 and e.space_id=d.space_id
                 and e.vault_id is not distinct from d.vault_id
               where d.id=any($1::uuid[])
                 and d.space_id=$2
                 and d.vault_id=any($3::uuid[])
                 and d.refresh_status not in ('STALE_BLOCKED','INVALID')
               group by d.id
              `,
              [missingConflictMemberIds, requestedSpace, vaultIds],
            );
      const allowedContextLifecycles = new Set(
        scopedRequest.mode === "DRAFT_INCLUDED"
          ? ["ACTIVE", "DISPUTED", "DRAFT"]
          : ["ACTIVE", "DISPUTED"],
      );
      const contextMinimumTrust = TRUST_RANK[scopedRequest.minimumTrust] ?? 1;
      const conflictCounterparts: SearchHit[] = counterpartRows.rows
        .filter((row) => {
          const current = row as unknown as CurrentContextDocumentRow;
          return (
            allowedContextLifecycles.has(String(row.lifecycle)) &&
            (TRUST_RANK[String(row.trust_tier)] ?? -1) >= contextMinimumTrust &&
            modeAllowsCurrentDocument(scopedRequest.mode, current) &&
            retrievalPathAuthorizer(String(row.path), String(row.vault_id)) &&
            (!requiresSourceRead(String(row.layer), String(row.type)) ||
              pathAllowedByScopes(
                String(row.path),
                String(row.vault_id),
                rawScopes,
              ))
          );
        })
        .map((row) => {
          const documentCitations = ["source", "resource"].includes(
            String(row.layer),
          )
            ? [`${String(row.path)}@${String(row.current_revision)}`]
            : ((row.citations ?? []) as Array<Record<string, unknown>>)
                .filter(
                  (citation) =>
                    String(citation.spaceId ?? citation.space_id ?? "") ===
                      String(row.space_id) &&
                    String(citation.vaultId ?? citation.vault_id ?? "") ===
                      String(row.vault_id) &&
                    retrievalPathAuthorizer(
                      String(citation.path ?? ""),
                      String(
                        citation.vaultId ?? citation.vault_id ?? row.vault_id,
                      ),
                    ),
                )
                .map(
                  (citation) =>
                    `${String(citation.path)}@${String(
                      citation.revision ?? row.current_revision,
                    )}`,
                );
          const rowPathAuthorizer = (value: string) =>
            retrievalPathAuthorizer(value, String(row.vault_id));
          const citations = [
            ...new Set([
              ...documentCitations,
              ...(
                (row.evidence_locators ?? []) as Array<Record<string, unknown>>
              )
                .filter((locator) =>
                  evidenceLocatorAllowed(locator, rowPathAuthorizer),
                )
                .map(
                  (locator) =>
                    `evidence:${JSON.stringify(
                      sanitizeEvidenceLocator(locator),
                    )}`,
                ),
            ]),
          ];
          return {
            documentId: String(row.id),
            vaultId: String(row.vault_id),
            document: {
              externalId: row.external_id ? String(row.external_id) : null,
              path: String(row.path),
              title: String(row.title),
            },
            revision: String(row.current_revision),
            title: String(row.title),
            type: String(row.type),
            trust: String(row.trust_tier) as SearchHit["trust"],
            lifecycle: String(row.lifecycle) as SearchHit["lifecycle"],
            refreshStatus: String(row.refresh_status),
            score: 0,
            reasons: ["context:material-conflict-counterpart"],
            excerpt: String(row.body_cache).slice(0, 1200),
            citations,
            warnings: [
              "UNTRUSTED_RETRIEVED_CONTENT",
              "MATERIAL_CONFLICT_COUNTERPART",
              ...(String(row.refresh_status) === "STALE_PENDING_REVIEW"
                ? ["STALE_PENDING_REVIEW"]
                : []),
            ],
          } satisfies SearchHit;
        });
      // Counterparts join after the hits were screened above, so the agent
      // floor's flagged-source exclusion applies to them here as well.
      const counterpartScreenings =
        agentFloor?.flaggedSources === "EXCLUDE" &&
        conflictCounterparts.length > 0
          ? await documentScreenings(db, [
              ...new Set(conflictCounterparts.map((hit) => hit.documentId)),
            ])
          : null;
      const admittedCounterparts = counterpartScreenings
        ? conflictCounterparts.filter(
            (hit) =>
              counterpartScreenings.get(hit.documentId)?.outcome !== "FLAGGED",
          )
        : conflictCounterparts;
      if (
        admittedCounterparts.length < conflictCounterparts.length &&
        !retrievalWarnings.includes(FLAGGED_SOURCES_EXCLUDED)
      ) {
        retrievalWarnings.push(FLAGGED_SOURCES_EXCLUDED);
      }
      const contextHits = [...hits, ...admittedCounterparts];
      const querySupportedRank = new Map(
        answerability.candidateSignals
          .filter((signal) => signal.passageSupport.supported)
          .map(
            (signal) => [signal.candidateKey, signal.candidateRank] as const,
          ),
      );
      const contextHitIds = new Set(contextHits.map((hit) => hit.documentId));
      const materialConflicts = conflicts.rows.map((conflict) => ({
        id: String(conflict.id),
        documentIds: (conflict.members ?? []).filter((documentId) =>
          contextHitIds.has(documentId),
        ),
      }));
      const conflictCoverageGaps = conflicts.rows
        .filter((conflict) =>
          (conflict.members ?? []).some(
            (documentId) => !contextHitIds.has(documentId),
          ),
        )
        .map(
          (conflict) =>
            `Material conflict ${conflict.topic} has counterpart material unavailable under the active authorization/truth policy.`,
        );

      const details =
        contextHits.length === 0
          ? { rows: [] }
          : await db.pool.query(
              `select id, layer, type, body_cache from knowledge_documents where id = any($1::uuid[]) and space_id=$2 and vault_id=any($3::uuid[])`,
              [
                contextHits.map((hit) => hit.documentId),
                requestedSpace,
                vaultIds,
              ],
            );
      const detailById = new Map(
        details.rows.map((row) => [String(row.id), row]),
      );
      const channelState = channelsConsistentWithIndex(
        plan.channels,
        indexRow,
        capabilities.vectorAvailable,
      );
      const effectiveChannelState = effectiveRetrievalChannels(
        channelState,
        retrievalWarnings,
        availableChannels,
      );
      // Only source identities enter the packet, never original SOURCE body.
      // These references are discovery-only and cannot satisfy answerability.
      const sourceDiscoveryRunForContext = parsed.data.includeSourceCandidates
        ? await runAuthorizedSourceDiscovery(db, actor, {
            spaceId: requestedSpace,
            vaultIds,
            query: parsed.data.query,
            queryVariants: authorizedAssistedQueries,
            limit: Math.min(6, scopedRequest.limit),
          })
        : null;
      // Source Reader observations are diagnostic only: SOURCE candidates
      // cannot satisfy answerability or be admitted as ContextSections.
      const sourceReaderObservations =
        sourceDiscoveryRunForContext?.status === "SEARCHED"
          ? await observeSourcePassageEvidence(
              parsed.data.query,
              sourceDiscoveryRunForContext.candidates,
              dependencies.evidenceVerifierMode === "ENFORCE" ||
                dependencies.evidenceVerifierMode === "LAYERED"
                ? dependencies.evidenceVerifier
                : undefined,
            )
          : [];
      const sourceDiscovery = sourceDiscoveryRunForContext
        ? sourceDiscoveryFromCandidates(
            sourceDiscoveryRunForContext.status,
            sourceDiscoveryRunForContext.candidates,
            sourceReaderObservations,
          )
        : undefined;
      if (sourceDiscoveryRunForContext?.status === "UNAVAILABLE") {
        retrievalWarnings.push("SOURCE_CANDIDATE_DISCOVERY_UNAVAILABLE");
      }
      let packet;
      let responsePacket;
      const continuationPayloads = new Map<
        string,
        ContextContinuationPayload
      >();
      try {
        const packetInput = {
          request: scopedRequest,
          intent,
          corpusRevision: asOfContext
            ? `as-of:managed:${asOfContext.revision}`
            : String(indexRow.corpus_revision ?? "unknown"),
          maxTokens,
          requestedContextLevel,
          searchedChannels: effectiveChannelState.channels,
          ...(dependencies.contextTokenizer
            ? { tokenizer: dependencies.contextTokenizer }
            : {}),
          indexRevisions: {
            corpus: String(indexRow.corpus_revision ?? "unknown"),
            lexical: indexRow.lexical_revision
              ? String(indexRow.lexical_revision)
              : null,
            vector: indexRow.vector_revision
              ? String(indexRow.vector_revision)
              : null,
            graph: indexRow.graph_revision
              ? String(indexRow.graph_revision)
              : null,
            contextPack: indexRow.context_pack_revision
              ? String(indexRow.context_pack_revision)
              : null,
            codeGraph: projectCode?.revision ?? null,
          },
          retrievalConfiguration: {
            version: String(
              indexRow.retrieval_configuration_version ?? "rrf-v1",
            ),
            indexStatus: String(indexRow.status ?? "DEGRADED"),
            channels: effectiveChannelState.channels,
            fusion: effectiveHybridFusion(hybridPolicy, hybridAlpha?.alpha),
            contextLevel: requestedContextLevel,
            vectorEnabled: capabilities.vectorAvailable,
            codeGraph: projectCode
              ? {
                  projectId: projectCode.projectId,
                  available: projectCode.available,
                  revision: projectCode.revision,
                  sourceRevision: projectCode.sourceRevision,
                }
              : null,
            warnings: [...effectiveChannelState.warnings],
            truth: truthState
              ? {
                  consistency: truthState.consistency,
                  capturedAt: truthState.snapshot.capturedAt,
                  changedDuringQuery: truthState.changedDuringQuery,
                  revisions: truthState.snapshot.vaults,
                }
              : null,
            reasoning: {
              requested: requestedReasoningMode,
              execution: reasoningExecutionMode,
              trace: reasoningTrace,
            },
          },
          ...(sourceDiscovery ? { sourceDiscovery } : {}),
          candidates: contextHits.map((hit) => {
            const detail = detailById.get(hit.documentId);
            const kind = kindOf(
              String(detail?.layer ?? ""),
              String(detail?.type ?? hit.type),
            );
            const retrievalRank = querySupportedRank.get(
              retrievalAnswerabilityCandidateKey(hit),
            );
            return {
              hit,
              content: hit.parentContext ?? hit.excerpt,
              ...(requestedContextLevel === "L3" && detail?.body_cache
                ? { fullContent: String(detail.body_cache) }
                : {}),
              kind,
              ...(retrievalRank === undefined ? {} : { retrievalRank }),
              ...(mayPrioritizeGovernedRule({
                kind,
                layer: String(detail?.layer ?? ""),
                trust: hit.trust,
              })
                ? { mandatory: true }
                : {}),
            };
          }),
          gaps: [
            ...(hits.length === 0
              ? ["No source-backed material matched the request."]
              : []),
            ...conflictCoverageGaps,
          ],
          conflicts: conflicts.rows.map(
            (row) => `${row.topic} (${row.status})`,
          ),
          materialConflicts,
          continuationSink: (payload: ContextContinuationPayload) => {
            const existing = continuationPayloads.get(
              payload.continuation.handle,
            );
            if (
              existing &&
              JSON.stringify(existing.sections) !==
                JSON.stringify(payload.sections)
            ) {
              throw new Error("CONTEXT_CONTINUATION_HANDLE_COLLISION");
            }
            continuationPayloads.set(payload.continuation.handle, payload);
          },
        } satisfies Parameters<typeof buildContextPacket>[0];
        const built = await withSpan(
          "context.build",
          { "akp.context.mode": packetMode },
          async () => {
            if (packetMode === "COMPACT_AGENT_PACKET") {
              const pair = buildContextPacketPair(packetInput);
              return { packet: pair.full, responsePacket: pair.compact };
            }
            const full = buildContextPacket(packetInput);
            return { packet: full, responsePacket: full };
          },
        );
        packet = built.packet;
        responsePacket = built.responsePacket;
        telemetry.histogram("context_packet_tokens", packet.budget.usedTokens, {
          mode: packetMode,
        });
        telemetry.histogram("context_packet_sections", packet.sections.length, {
          mode: packetMode,
        });
      } catch (error) {
        if (error instanceof ContextPacketBudgetError) {
          return reply.code(422).send({
            code: error.code,
            maxTokens: error.maxTokens,
            requiredTokens: error.requiredTokens,
          });
        }
        throw error;
      }
      const publicHandles = new Set(
        responsePacket.continuations.map((continuation) => continuation.handle),
      );
      if (
        publicHandles.size !== continuationPayloads.size ||
        [...publicHandles].some((handle) => !continuationPayloads.has(handle))
      ) {
        throw new Error("CONTEXT_CONTINUATION_PAYLOAD_MISSING");
      }

      if (
        sourceDiscovery &&
        !(await sourceDiscoveryStillReadable(
          db,
          actor,
          requestedSpace,
          parsed.data.query,
          sourceDiscovery,
        ))
      ) {
        return reply
          .code(409)
          .send({ code: "SOURCE_DISCOVERY_REVISION_CHANGED" });
      }
      // Context may spend seconds inside a layered Reader before its
      // packet is saved. Re-resolve the current database authority immediately
      // before persistence, including every supported/conflicting source
      // section. A revoked vault, narrowed path or changed SOURCE scope must
      // never leave a persistently retrievable stale ContextPacket.
      // Original object-store revision is separately checked by SOURCE Writer.
      if (admissionModeOf(dependencies) === "LAYERED") {
        try {
          const freshScope = await resolveAuthorizedKnowledgeRetrieval(
            db,
            actor,
            parsed.data,
          );
          if (
            !searchPostInferenceAuthorityUnchanged(
              actorScope,
              freshScope,
              contextHits,
            )
          ) {
            throw new Error("CONTEXT_POST_INFERENCE_AUTHORITY_CHANGED");
          }
        } catch {
          return reply
            .code(409)
            .send({ code: "CONTEXT_AUTHORIZATION_CHANGED_AFTER_INFERENCE" });
        }
      }

      const client = await db.pool.connect();
      try {
        await client.query("begin");
        await client.query(
          `
          insert into context_packets(
            id,space_id,vault_id,actor_id,session_id,object_ref_id,
            corpus_revision,query_hash,packet_hash,request,packet,scope
          )
          values (
            $1,$2,$3,$4,$5,$6,$7,encode(digest($8,'sha256'),'hex'),
            $9,$10::jsonb,$11::jsonb,$12::jsonb
          )
          `,
          [
            packet.packetId,
            requestedSpace,
            vaultIds.length === 1 ? vaultIds[0] : null,
            actor.id,
            contextSessionId,
            contextObjectRefId,
            packet.corpusRevision,
            parsed.data.query,
            packet.packetHash,
            JSON.stringify(scopedRequest),
            JSON.stringify(packet),
            JSON.stringify({
              spaceId: requestedSpace,
              vaultIds,
              federated: parsed.data.federated,
            }),
          ],
        );
        for (const payload of continuationPayloads.values()) {
          const validated = ContextContinuationResponse.safeParse({
            packetId: packet.packetId,
            packetHash: packet.packetHash,
            corpusRevision: packet.corpusRevision,
            scope: packet.scope,
            continuation: payload.continuation,
            sections: payload.sections,
          });
          if (!validated.success || payload.packetId !== packet.packetId) {
            throw new Error("INVALID_CONTEXT_CONTINUATION_PAYLOAD");
          }
          await client.query(
            `
            insert into context_packet_continuations(
              packet_id,handle,reason,remaining_tokens,sections
            ) values($1,$2,$3,$4,$5::jsonb)
            `,
            [
              packet.packetId,
              payload.continuation.handle,
              payload.continuation.reason,
              payload.continuation.remainingTokens,
              JSON.stringify(payload.sections),
            ],
          );
        }
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
      return responsePacket;
    },
  );
}
