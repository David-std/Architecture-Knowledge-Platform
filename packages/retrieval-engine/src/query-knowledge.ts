import type { SearchHit, SearchRequest as SearchInput } from "@akp/contracts";
import { isAssertionRecallSelectionReason } from "@akp/retrieval";
import { documentsWithDecidedSourceKinds, Postgres } from "@akp/postgres";
import {
  channelRetrievalCandidates,
  candidateDocumentId,
  restrictCandidatesToDocuments,
} from "./channel-candidates.js";
import type { ChannelContext } from "./channel-context.js";
import { graphSeedRanks } from "./channel-rows.js";
import {
  collectCodeRows,
  collectCommunityCandidates,
  collectContextPackRows,
  collectRawRows,
} from "./document-channels.js";
import {
  internalAnswerabilityCandidateLimit,
  resolveMaxUnitsPerDocument,
} from "./document-policy.js";
import { collectEntityGraphCandidates } from "./entity-graph-channel.js";
import { fuseRetrievalCandidates } from "./fusion.js";
import { collectGraphCandidates } from "./graph-channel.js";
import { projectFusedHits } from "./hit-projection.js";
import { collectExactRows, collectLexicalRows } from "./lexical-channel.js";
import { expandAssociativeCandidates } from "./ppr-expansion.js";
import { transformedRetrievalQueries } from "./query-variants.js";
import {
  rankByReaderVerdicts,
  READER_RANKING_DEGRADED_WARNING,
} from "./reader-ranking.js";
import { rerankProjectedHits } from "./reranking.js";
import type {
  RetrievalExecutionOptions,
  TruthConsistencyMode,
} from "./retrieval-options.js";
import { planRetrievalRequest } from "./retrieval-plan.js";
import { retrievalStageSnapshot } from "./stage-diagnostics.js";
import { telemetry } from "./telemetry.js";
import { captureRetrievalTruth } from "./truth-guard.js";
import { collectVectorRows } from "./vector-channel.js";

/**
 * The retrieval engine. Validates the request scope, captures the truth
 * snapshot, plans the channels the mode, policy, capabilities and index
 * allow, collects every channel inside the resolved SQL scope, fuses them,
 * projects readable hits and reranks them. Direct library callers get an
 * internal (unauthorized) scope; HTTP callers go through
 * `executeScopedKnowledgeRetrieval`.
 */
export async function queryKnowledge(
  db: Postgres,
  input: SearchInput,
  options: RetrievalExecutionOptions = {},
): Promise<SearchHit[]> {
  if (!input.spaceId) throw new Error("SPACE_ID_REQUIRED");
  const spaceId = input.spaceId;
  const benchmarkCandidatePoolLimit = options.benchmarkCandidatePoolLimit;
  const structuredRowLexicalContext =
    options.experimentalStructuredRowLexicalContext === true;
  const boundedUnitDepth = options.experimentalBoundedUnitPerDocumentLimit ?? 2;
  if (
    ![1, 2, 4].includes(boundedUnitDepth) ||
    (options.experimentalBoundedUnitPerDocumentLimit !== undefined &&
      options.experimentalBoundedUnitLexicalRecall !== true)
  ) {
    throw new Error("EXPERIMENTAL_BOUNDED_UNIT_DEPTH_INVALID");
  }
  if (
    (benchmarkCandidatePoolLimit !== undefined ||
      options.benchmarkDisableAssertionRecall === true) &&
    !options.allowVectorForBenchmark
  ) {
    throw new Error("BENCHMARK_RETRIEVAL_OVERRIDE_NOT_ALLOWED");
  }
  if (benchmarkCandidatePoolLimit !== undefined) {
    if (
      !Number.isSafeInteger(benchmarkCandidatePoolLimit) ||
      benchmarkCandidatePoolLimit < 1 ||
      benchmarkCandidatePoolLimit > 200
    ) {
      throw new Error("BENCHMARK_CANDIDATE_POOL_LIMIT_INVALID");
    }
  }
  const internalCandidateLimit =
    benchmarkCandidatePoolLimit ??
    internalAnswerabilityCandidateLimit(input.limit);
  const maxUnitsPerDocument = resolveMaxUnitsPerDocument(
    options.maxUnitsPerDocument,
  );
  // With a per-document cap, unit channels read deeper so the capped list
  // can still fill with other documents.
  const unitChannelFetchLimit =
    maxUnitsPerDocument === undefined
      ? internalCandidateLimit
      : Math.min(internalCandidateLimit * 8, 1600);
  telemetry.histogram(
    "retrieval_answerability_internal_candidate_limit",
    internalCandidateLimit,
    { presentation_limit: String(input.limit) },
  );
  const vaultIds = [
    ...new Set([
      ...(options.vaultIds ?? []),
      ...(input.vaultId ? [input.vaultId] : []),
      ...(input.vaultIds ?? []),
    ]),
  ];
  if (vaultIds.length === 0) {
    throw new Error("VAULT_SCOPE_REQUIRED");
  }
  if (vaultIds.length > 1 && !input.federated) {
    throw new Error("FEDERATED_QUERY_REQUIRES_EXPLICIT_OPT_IN");
  }
  if (
    vaultIds.some(
      (id) =>
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          id,
        ),
    )
  ) {
    throw new Error("INVALID_VAULT_ID");
  }
  const truthConsistency: TruthConsistencyMode =
    options.truthConsistency ??
    input.truthConsistency ??
    options.retrievalPolicy?.truthValidation ??
    "STRICT";
  const truth = await captureRetrievalTruth(
    db,
    { spaceId, vaultIds, consistency: truthConsistency },
    options,
  );
  const {
    index,
    indexRevisionByVault,
    plan,
    effectiveStrategy,
    retrievalPolicy,
    effectiveCapabilities,
    graphPolicy,
    graphScopes,
    rawScopes,
    channels,
    allowedLifecycles,
    minimumTrust,
    retrievalScope,
  } = await planRetrievalRequest(db, input, options, {
    spaceId,
    vaultIds,
    truthConsistency,
  });
  const context: ChannelContext = {
    db,
    input,
    options,
    spaceId,
    vaultIds,
    retrievalScope,
    channels,
    internalCandidateLimit,
  };

  const assistedChannels = [
    ...(channels.has("lexical") || channels.has("graph") ? ["LEXICAL"] : []),
    ...(channels.has("vector") ? ["VECTOR"] : []),
  ];
  const assistedQueries = await transformedRetrievalQueries({
    db,
    originalQuery: input.query,
    intent: plan.intent,
    strategy: effectiveStrategy,
    spaceId,
    vaultIds,
    graphScopes,
    truthSnapshot: truth.snapshot,
    assistedChannels,
    options,
  });
  options.assistedQuerySink?.(
    [...new Set(assistedQueries.map((item) => item.query))].slice(0, 4),
  );

  const exact = await collectExactRows(context);
  const lexical = await collectLexicalRows(context, assistedQueries, {
    unitChannelFetchLimit,
    maxUnitsPerDocument,
    boundedUnitDepth,
    structuredRowLexicalContext,
  });
  const vector = await collectVectorRows(
    context,
    assistedQueries,
    { unitChannelFetchLimit, maxUnitsPerDocument },
    truth,
  );

  // Seeds in order of their best rank in any channel, so the graph starts
  // from the strongest matches of every channel, not from all lexical rows
  // before the first vector row.
  const seedRanks = graphSeedRanks([
    exact.rows.map((row) => String(row.id)),
    lexical.rows
      .filter((row) => !isAssertionRecallSelectionReason(row.match_reason))
      .map((row) => String(row.id)),
    vector.rows.map((row) => String(row.id)),
  ]);
  const seedIds = seedRanks.map((seed) => seed.id);
  const communityCandidates = await collectCommunityCandidates(
    context,
    {
      retrievalPolicy,
      capabilities: effectiveCapabilities,
      seedIds,
      graphScopes,
    },
    truth,
  );
  const contextPack = await collectContextPackRows(context, truth);
  const rawFallback = await collectRawRows(context, rawScopes);
  const { codeFallback, codeCitationsByCandidate, codeSupportByCandidate } =
    await collectCodeRows(context);
  const { graph, graphNodeById, graphProvenanceByCandidate } =
    await collectGraphCandidates(context, seedIds, {
      spaceId,
      graphScopes,
      graphPolicy,
      allowedLifecycles,
      minimumTrust,
      pathAuthorizer: options.pathAuthorizer,
    });
  const pprCandidates = expandAssociativeCandidates({
    spaceId,
    retrievalPolicy,
    graphPolicy,
    graphRevisionValue: index.graph_revision,
    graphProvenanceByCandidate,
    graphNodeById,
    exactRows: exact.rows,
    lexicalRows: lexical.rows,
    vectorRows: vector.rows,
    options,
  });

  const entityGraphCandidates = await collectEntityGraphCandidates(
    context,
    retrievalPolicy,
    { vectorRows: vector.rows, lexicalRows: lexical.rows },
  );

  const channelCandidates = channelRetrievalCandidates(
    spaceId,
    {
      exact: exact.rows,
      lexical: lexical.rows,
      lexicalChannelSelected: channels.has("lexical"),
      vector: vector.rows,
      vectorGenerationById: vector.generationById,
      community: communityCandidates,
      contextPack: contextPack.rows,
      raw: rawFallback.rows,
      code: codeFallback.rows,
      graph: graph.rows,
      ppr: pprCandidates,
      entityGraph: entityGraphCandidates,
    },
    retrievalPolicy,
    truth,
  );
  const retrievalCandidates = options.decidedSourceKinds?.length
    ? restrictCandidatesToDocuments(
        channelCandidates,
        await documentsWithDecidedSourceKinds(db, {
          spaceId,
          documentIds: channelCandidates.map(candidateDocumentId),
          kinds: options.decidedSourceKinds,
        }),
      )
    : channelCandidates;
  const { fusionProjection, fusionTarget, fusedRanked, fused } =
    await fuseRetrievalCandidates({
      db,
      retrievalScope,
      retrievalCandidates,
      retrievalPolicy,
      graphRows: graph.rows,
      communityCandidates,
      communityPathScore: graphPolicy.decay,
      internalCandidateLimit,
    });
  if (fused.length === 0) {
    await truth.finalize();
    options.stageDiagnosticSink?.({
      channelCandidates: [],
      channelCandidateTrace: [],
      fusedCandidates: [],
      beforeRerank: [],
      afterRerank: [],
      returned: [],
    });
    return [];
  }

  const { projectedEntries, projectedHits, results } = await projectFusedHits({
    db,
    request: input,
    options,
    spaceId,
    retrievalScope,
    fusedRanked,
    fused,
    fusionTarget,
    minimumTrust,
    rawScopes,
    indexRevisionByVault,
    truth,
    graphProvenanceByCandidate,
    codeCitationsByCandidate,
    codeSupportByCandidate,
  });
  const rerankedHits = await rerankProjectedHits(
    input.query,
    results,
    retrievalPolicy,
    options,
  );
  const readyHits = await readerRankedHits(rerankedHits, options);
  options.answerabilityCandidateSink?.(readyHits);
  const finalResults = readyHits.slice(0, input.limit);
  await truth.finalize();
  if (options.stageDiagnosticSink) {
    options.stageDiagnosticSink(
      retrievalStageSnapshot({
        retrievalCandidates,
        fusionIds: fusionProjection.fusionIds,
        projectedEntries,
        projectedHits,
        results,
        readyHits,
        finalResults,
      }),
    );
  }
  return finalResults;
}

/**
 * Applies the caller's Reader ranking to the reranked pool. The assessment
 * runs once; an assessment failure keeps the fused order and warns.
 */
async function readerRankedHits(
  hits: SearchHit[],
  options: RetrievalExecutionOptions,
): Promise<SearchHit[]> {
  const ranking = options.readerRanking;
  if (!ranking || ranking.mode === "OFF" || hits.length === 0) return hits;
  let assessment;
  try {
    assessment = await ranking.assess(hits);
  } catch {
    options.warningSink?.push(READER_RANKING_DEGRADED_WARNING);
    return hits;
  }
  ranking.assessmentSink?.(assessment);
  const ranked = rankByReaderVerdicts(hits, assessment, ranking.mode);
  options.warningSink?.push(...ranked.warnings);
  return ranked.hits;
}
