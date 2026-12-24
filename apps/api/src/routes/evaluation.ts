import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  insertEvalRun,
  intersectVaultPathPrefixes,
  listActiveEvalCases,
  listEvalRuns,
  readEvalDocumentIdentities,
  readLatestImportedVaultRevision,
  readVaultEvalPackRows,
  isTeamCase,
  listEvalQuestions,
  removeEvalQuestion,
  saveEvalQuestion,
  resolveAuthorizedVaultScope,
  type Postgres,
} from "@akp/postgres";
import type { SearchHit } from "@akp/contracts";
import { z } from "zod";
import { forwardedCredentials } from "../forwarded-credentials.js";
import { rankAnswerCandidates } from "../one-ranking.js";
import { DeterministicQueryDecomposer } from "@akp/retrieval";
import {
  loadEvaluationPack,
  RETRIEVAL_BENCHMARK_MATRIX,
  REQUIRED_GENERIC_SLICES,
  scoreRetrieval,
  type GoldCase,
} from "@akp/evaluation";
import {
  actorOf,
  audit,
  hasSpaceAccess,
  pathPrefixesForPermission,
  requirePermission,
  unrestrictedSpaceIdsForPermission,
} from "../auth.js";
import {
  queryKnowledge,
  type RetrievalExecutionOptions,
} from "@akp/retrieval-engine";

interface EvaluatedCase {
  slice: string;
  expectNoAnswer: boolean;
  noAnswerCorrect: boolean;
  metrics: { recallAt10: number };
}

function intersectionSize(
  left: readonly string[],
  right: readonly string[],
): number {
  const rightSet = new Set(right);
  return new Set(left.filter((value) => rightSet.has(value))).size;
}

const EvaluationTarget = z.object({
  spaceId: z.string().guid(),
  vaultId: z.string().guid(),
  evalPack: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}$/)
    .default("generic"),
});

async function validateEvaluationTarget(
  db: Postgres,
  target: z.infer<typeof EvaluationTarget>,
): Promise<boolean> {
  const rows = await readVaultEvalPackRows(db, {
    vaultId: target.vaultId,
    spaceId: target.spaceId,
  });
  if (rows.length !== 1) return false;
  const registered = (rows[0]?.eval_pack ?? {}) as Record<string, unknown>;
  return (
    target.evalPack === "generic" ||
    String(registered.name ?? "") === target.evalPack
  );
}

function averageSlice(results: EvaluatedCase[], slice: string): number {
  const matching = results.filter((result) => result.slice === slice);
  return matching.length === 0
    ? 0
    : matching.reduce((sum, result) => sum + result.metrics.recallAt10, 0) /
        matching.length;
}

/**
 * Benchmark-only authorization: NEVER a substitute for normal retrieval
 * admission. Only the eval:run HTTP path may create this branded authority,
 * after verifying unrestricted space and durable vault membership.
 */
const benchmarkScopeSeal: unique symbol = Symbol(
  "akp.benchmark.authorized.scope",
);
type BenchmarkAuthority = Readonly<{
  [benchmarkScopeSeal]: true;
  spaceId: string;
  vaultId: string;
  rawScopes: { vaultId: string; pathPrefix: string | null }[];
}>;

export function assertBenchmarkScopeBound(
  requested: {
    spaceId: string;
    vaultId: string;
    vaultIds: string[];
    federated: boolean;
  },
  authorized: Pick<BenchmarkAuthority, "spaceId" | "vaultId">,
): void {
  if (
    requested.spaceId !== authorized.spaceId ||
    requested.vaultId !== authorized.vaultId ||
    requested.federated ||
    requested.vaultIds.length !== 1 ||
    requested.vaultIds[0] !== authorized.vaultId
  )
    throw Error("BENCHMARK_SCOPE_ESCALATION_DENIED");
}

async function authorizeBenchmarkTarget(
  db: Postgres,
  actor: NonNullable<ReturnType<typeof actorOf>>,
  target: { spaceId: string; vaultId: string },
): Promise<BenchmarkAuthority> {
  if (
    !unrestrictedSpaceIdsForPermission(actor, "eval:run").includes(
      target.spaceId,
    )
  )
    throw Error("SPACE_ACCESS_DENIED");
  // Benchmarks deliberately require unrestricted *eval:run*, not the
  // end-user knowledge:read grant used by Search/Context.
  const access = await resolveAuthorizedVaultScope(db, {
    userId: actor.id,
    spaceId: target.spaceId,
    vaultId: target.vaultId,
    vaultIds: [target.vaultId],
    permission: "eval:run",
    federated: false,
  });
  if (access.vaultIds.length !== 1 || access.vaultIds[0] !== target.vaultId)
    throw Error("BENCHMARK_SCOPE_ESCALATION_DENIED");
  if (access.accessByVault[target.vaultId]?.pathPrefix !== null)
    throw Error("PATH_SCOPE_DENIED");
  // eval:run is not a grant to inspect raw SOURCE. Raw resource candidates
  // require a separate source:read authority, otherwise rawScopes is empty.
  const rawScopes: BenchmarkAuthority["rawScopes"] = [];
  if (hasSpaceAccess(actor, target.spaceId, "source:read")) {
    try {
      const rawGrant = await resolveAuthorizedVaultScope(db, {
        userId: actor.id,
        spaceId: target.spaceId,
        vaultId: target.vaultId,
        vaultIds: [target.vaultId],
        permission: "source:read",
        federated: false,
      });
      const vaultPrefix = rawGrant.accessByVault[target.vaultId]?.pathPrefix;
      if (vaultPrefix !== undefined) {
        for (const actorPrefix of pathPrefixesForPermission(
          actor,
          target.spaceId,
          "source:read",
        )) {
          const intersection = intersectVaultPathPrefixes(
            actorPrefix,
            vaultPrefix,
          );
          if (intersection !== undefined)
            rawScopes.push({
              vaultId: target.vaultId,
              pathPrefix: intersection,
            });
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (!["VAULT_ACCESS_DENIED", "VAULT_SCOPE_NOT_FOUND"].includes(message))
        throw error; // DB/backend uncertainty must not silently grant SOURCE.
    }
  }
  return Object.freeze({
    [benchmarkScopeSeal]: true as const,
    spaceId: target.spaceId,
    vaultId: target.vaultId,
    rawScopes: Object.freeze(
      rawScopes.map((x) => Object.freeze(x)),
    ) as unknown as BenchmarkAuthority["rawScopes"],
  });
}

/** The benchmark uses the *one* existing engine, with explicit eval authority. */
async function executeAuthorizedBenchmarkRetrieval(
  db: Postgres,
  scope: BenchmarkAuthority,
  query: string,
  configuration: {
    channels?: RetrievalExecutionOptions["channels"];
    allowVectorForBenchmark?: boolean;
    deterministicRerank?: boolean;
    queryDecomposition?: boolean;
  },
) {
  if (!scope || scope[benchmarkScopeSeal] !== true)
    throw Error("BENCHMARK_AUTHORIZATION_REQUIRED");
  const input = {
    query,
    types: [],
    minimumTrust: "MACHINE_SUPPORTED" as const,
    mode: "SOURCE_BACKED" as const,
    limit: 10,
    spaceId: scope.spaceId,
    vaultId: scope.vaultId,
    vaultIds: [scope.vaultId],
    federated: false,
  };
  assertBenchmarkScopeBound(input, scope);
  return queryKnowledge(db, input, {
    vaultIds: [scope.vaultId],
    graphScopes: [{ vaultId: scope.vaultId, pathPrefix: null }],
    pathAuthorizer: (_path: string, vaultId?: string) =>
      vaultId === scope.vaultId,
    rawScopes: scope.rawScopes,
    authorizationResolved: true,
    ...(configuration.channels ? { channels: configuration.channels } : {}),
    ...(configuration.allowVectorForBenchmark === undefined
      ? {}
      : { allowVectorForBenchmark: configuration.allowVectorForBenchmark }),
    ...(configuration.deterministicRerank ? { deterministicRerank: true } : {}),
    ...(configuration.queryDecomposition
      ? { queryTransformer: new DeterministicQueryDecomposer() }
      : {}),
  });
}

/**
 * The directory that holds `evals`, going up from this file: it is not at the
 * same distance from the source as from what is built from it.
 */
function evaluationRoot(): string {
  let directory = path.dirname(fileURLToPath(import.meta.url));
  while (!existsSync(path.join(directory, "evals", "generic"))) {
    const parent = path.dirname(directory);
    if (parent === directory) throw new Error("EVAL_QUESTIONS_REQUIRED");
    directory = parent;
  }
  return directory;
}

export async function runEvaluation(
  db: Postgres,
  configuration: {
    name?: string;
    channels?: RetrievalExecutionOptions["channels"];
    allowVectorForBenchmark?: boolean;
    deterministicRerank?: boolean;
    queryDecomposition?: boolean;
    /** What a person gets: their own search, for the questions of the team. */
    search?: (query: string) => Promise<SearchHit[]>;
  },
  packName: string,
  authority: BenchmarkAuthority,
): Promise<Record<string, unknown>> {
  if (!authority || authority[benchmarkScopeSeal] !== true)
    throw Error("BENCHMARK_AUTHORIZATION_REQUIRED");
  const { spaceId, vaultId } = authority;
  const persisted = await listActiveEvalCases(db, { spaceId, vaultId });
  // The questions of the pack are about its own example documents: a base
  // whose team wrote its own is measured with those.
  const ofTeam = persisted.some(isTeamCase);
  const checkedInCases = ofTeam
    ? []
    : await loadEvaluationPack(evaluationRoot(), packName);
  const persistedCases = persisted.map((row) => {
    const expected = (row.expected ?? {}) as Record<string, unknown>;
    return {
      id: String(row.id),
      category: String(row.category),
      query: String(row.query),
      gold_documents: Array.isArray(expected.gold_documents)
        ? expected.gold_documents.map(String)
        : [],
      must_not_include: Array.isArray(expected.must_not_include)
        ? expected.must_not_include.map(String)
        : [],
      expect_no_answer: Boolean(expected.expect_no_answer),
      ...(Array.isArray(expected.gold_evidence)
        ? { gold_evidence: expected.gold_evidence.map(String) }
        : {}),
      ...(Array.isArray(expected.gold_citations)
        ? { gold_citations: expected.gold_citations.map(String) }
        : {}),
      ...(typeof expected.slice === "string" ? { slice: expected.slice } : {}),
      critical: Boolean(row.critical),
    } satisfies GoldCase;
  });
  const byId = new Map<string, GoldCase>();
  for (const testCase of [...checkedInCases, ...persistedCases])
    byId.set(testCase.id, testCase);
  const cases = [...byId.values()];
  const results = [];
  for (const testCase of cases) {
    const started = performance.now();
    const hits =
      ofTeam && configuration.search
        ? await configuration.search(testCase.query)
        : await executeAuthorizedBenchmarkRetrieval(
            db,
            authority,
            testCase.query,
            configuration,
          );
    const latencyMs = performance.now() - started;
    const rows =
      hits.length === 0
        ? []
        : await readEvalDocumentIdentities(db, {
            documentIds: hits.map((hit) => hit.documentId),
            spaceId,
            vaultId,
          });
    const identityById = new Map(
      rows.map((row) => {
        const stem = path.posix.basename(String(row.path), ".md");
        const externalId = String(row.external_id);
        const preferred = testCase.gold_documents.includes(stem)
          ? stem
          : externalId;
        return [String(row.id), preferred];
      }),
    );
    const ranked = hits.map(
      (hit) => identityById.get(hit.documentId) ?? hit.documentId,
    );
    const metricsAt5 = scoreRetrieval(
      {
        caseId: testCase.id,
        rankedDocumentIds: ranked,
        goldDocumentIds: testCase.gold_documents,
      },
      5,
    );
    const metrics = scoreRetrieval(
      {
        caseId: testCase.id,
        rankedDocumentIds: ranked,
        goldDocumentIds: testCase.gold_documents,
      },
      10,
    );
    const forbidden = (testCase.must_not_include ?? []).filter((id) =>
      ranked.includes(id),
    );
    const expectNoAnswer = Boolean(testCase.expect_no_answer);
    const noAnswerCorrect = expectNoAnswer
      ? hits.length === 0
      : hits.length > 0;
    const relevantHitIndices = ranked
      .map((id, index) => (testCase.gold_documents.includes(id) ? index : -1))
      .filter((index) => index >= 0);
    const citedHitIndices = hits
      .map((hit, index) => (hit.citations.length > 0 ? index : -1))
      .filter((index) => index >= 0);
    const citedRelevantIndices = citedHitIndices.filter((index) =>
      relevantHitIndices.includes(index),
    );
    const retrievedEvidenceIds = citedRelevantIndices.map(
      (index) => ranked[index]!,
    );
    const evidenceLabelled = testCase.gold_evidence !== undefined;
    const evidenceRecall = evidenceLabelled
      ? testCase.gold_evidence!.length === 0
        ? 1
        : intersectionSize(retrievedEvidenceIds, testCase.gold_evidence!) /
          testCase.gold_evidence!.length
      : testCase.gold_documents.length === 0
        ? expectNoAnswer
          ? 1
          : 0
        : citedRelevantIndices.length / testCase.gold_documents.length;
    const retrievedCitationIds = hits.flatMap((hit) => hit.citations);
    const citationLabelled = testCase.gold_citations !== undefined;
    const citationPrecision = citationLabelled
      ? retrievedCitationIds.length === 0
        ? testCase.gold_citations!.length === 0
          ? 1
          : 0
        : intersectionSize(retrievedCitationIds, testCase.gold_citations!) /
          retrievedCitationIds.length
      : citedHitIndices.length === 0
        ? expectNoAnswer
          ? 1
          : 0
        : citedRelevantIndices.length / citedHitIndices.length;
    const unsupportedAnswer =
      !expectNoAnswer && hits.length > 0 && citedRelevantIndices.length === 0;
    const estimatedTokens = hits.reduce(
      (sum, hit) => sum + Math.ceil(hit.excerpt.length / 4),
      0,
    );
    results.push({
      id: testCase.id,
      category: testCase.category,
      query: testCase.query,
      ranked,
      metrics: {
        recallAt5: metricsAt5.recallAtK,
        recallAt10: metrics.recallAtK,
        precisionAt10: metrics.precisionAtK,
        reciprocalRank: metrics.reciprocalRank,
        ndcgAt10: metrics.ndcgAtK,
      },
      forbidden,
      passed:
        (expectNoAnswer ? noAnswerCorrect : metrics.hit) &&
        forbidden.length === 0 &&
        !unsupportedAnswer,
      critical: Boolean(testCase.critical),
      slice: testCase.slice ?? testCase.category,
      expectNoAnswer,
      noAnswerCorrect,
      latencyMs,
      estimatedTokens,
      evidenceRecall,
      evidenceLabelled,
      citationPrecision,
      citationLabelled,
      unsupportedAnswer,
    });
  }
  const metrics = {
    cases: results.length,
    passed: results.filter((result) => result.passed).length,
    criticalFailures: results.filter(
      (result) => result.critical && !result.passed,
    ).length,
    meanRecallAt10:
      results.reduce((sum, result) => sum + result.metrics.recallAt10, 0) /
      Math.max(results.length, 1),
    meanRecallAt5:
      results.reduce((sum, result) => sum + result.metrics.recallAt5, 0) /
      Math.max(results.length, 1),
    meanReciprocalRank:
      results.reduce((sum, result) => sum + result.metrics.reciprocalRank, 0) /
      Math.max(results.length, 1),
    meanNdcgAt10:
      results.reduce((sum, result) => sum + result.metrics.ndcgAt10, 0) /
      Math.max(results.length, 1),
    meanEvidenceRecall:
      results.reduce((sum, result) => sum + result.evidenceRecall, 0) /
      Math.max(results.length, 1),
    evidenceRecallCoverage:
      results.filter((result) => result.evidenceLabelled).length /
      Math.max(results.length, 1),
    meanCitationPrecision:
      results.reduce((sum, result) => sum + result.citationPrecision, 0) /
      Math.max(results.length, 1),
    citationPrecisionCoverage:
      results.filter((result) => result.citationLabelled).length /
      Math.max(results.length, 1),
    unsupportedAnswerRate:
      results.filter((result) => result.unsupportedAnswer).length /
      Math.max(results.length, 1),
    unsupportedClaimRate:
      results.filter((result) => result.unsupportedAnswer).length /
      Math.max(results.length, 1),
    meanLatencyMs:
      results.reduce((sum, result) => sum + result.latencyMs, 0) /
      Math.max(results.length, 1),
    meanEstimatedTokens:
      results.reduce((sum, result) => sum + result.estimatedTokens, 0) /
      Math.max(results.length, 1),
    meanTokenCost:
      results.reduce((sum, result) => sum + result.estimatedTokens, 0) /
      Math.max(results.length, 1),
    noAnswerAccuracy: (() => {
      const cases = results.filter((result) => result.expectNoAnswer);
      return cases.length === 0
        ? 1
        : cases.filter((result) => result.noAnswerCorrect).length /
            cases.length;
    })(),
    noAnswerCases: results.filter((result) => result.expectNoAnswer).length,
    exactIdentifierRecall: averageSlice(results, "exact-identifiers"),
    crossLanguageRecall: averageSlice(results, "cross-language"),
  };
  const diagnosticCitationCases = results.filter(
    (result) => result.citationLabelled,
  );
  const diagnosticMetrics = {
    retrievalRecall: metrics.meanRecallAt10,
    contextPrecision: null,
    contextPrecisionCoverage: 0,
    claimSupportRecall: null,
    claimSupportRecallCoverage: 0,
    citationPrecision:
      diagnosticCitationCases.length === 0
        ? null
        : diagnosticCitationCases.reduce(
            (sum, result) => sum + result.citationPrecision,
            0,
          ) / diagnosticCitationCases.length,
    citationPrecisionCoverage:
      diagnosticCitationCases.length / Math.max(results.length, 1),
    contextUtilization: null,
    contextUtilizationCoverage: 0,
    noiseSensitivity: null,
    noiseSensitivityCoverage: 0,
    faithfulness: null,
    faithfulnessCoverage: 0,
    noAnswerAccuracy: metrics.noAnswerAccuracy,
  };
  const corpusRevision = await readLatestImportedVaultRevision(db, {
    spaceId,
    vaultId,
  });
  const runId = randomUUID();
  await insertEvalRun(db, {
    runId,
    spaceId,
    vaultId,
    evalPack: packName,
    corpusRevision: String(corpusRevision ?? "unknown"),
    retrievalConfigJson: JSON.stringify({
      name: configuration.name ?? "default",
      channels: configuration.channels ?? ["context-pack", "exact", "lexical"],
      vectorBenchmarkOnly: Boolean(configuration.allowVectorForBenchmark),
      deterministicRerank: Boolean(configuration.deterministicRerank),
      k: 10,
    }),
    metricsJson: JSON.stringify({ ...metrics, diagnosticMetrics, results }),
    status: metrics.criticalFailures === 0 ? "PASSED" : "FAILED",
  });
  return {
    runId,
    evalPack: packName,
    vaultId,
    configurationName: configuration.name ?? "default",
    status: metrics.criticalFailures === 0 ? "PASSED" : "FAILED",
    authorityMode: "EVAL_RUN_UNRESTRICTED_VAULT",
    independentSemanticGoldVerified: false,
    releaseGateAccepted: false,
    ...metrics,
    diagnosticMetrics,
    results,
  };
}

export async function runRetrievalBenchmark(
  db: Postgres,
  packName: string,
  authority: BenchmarkAuthority,
): Promise<Record<string, unknown>> {
  if (!authority || authority[benchmarkScopeSeal] !== true)
    throw Error("BENCHMARK_AUTHORIZATION_REQUIRED");
  const { spaceId, vaultId } = authority;
  // Keep the API benchmark in lockstep with the package-level matrix.  A
  // spread creates mutable channel arrays for the execution adapter while the
  // canonical matrix remains immutable and testable offline.
  const configurations: Array<{
    name: string;
    channels: NonNullable<RetrievalExecutionOptions["channels"]>;
    allowVectorForBenchmark?: boolean;
    deterministicRerank?: boolean;
    queryDecomposition?: boolean;
  }> = RETRIEVAL_BENCHMARK_MATRIX.map((configuration) => ({
    name: configuration.name,
    channels: [...configuration.channels] as NonNullable<
      RetrievalExecutionOptions["channels"]
    >,
    ...(configuration.allowVectorForBenchmark === undefined
      ? {}
      : { allowVectorForBenchmark: configuration.allowVectorForBenchmark }),
    ...(configuration.deterministicRerank === undefined
      ? {}
      : { deterministicRerank: configuration.deterministicRerank }),
    ...(configuration.queryDecomposition === undefined
      ? {}
      : { queryDecomposition: configuration.queryDecomposition }),
  }));
  const runs = [];
  for (const configuration of configurations) {
    runs.push(await runEvaluation(db, configuration, packName, authority));
  }
  const ranked = [...runs]
    .filter(
      (run) =>
        Number(run.criticalFailures) === 0 &&
        Number(run.unsupportedAnswerRate) === 0,
    )
    .sort(
      (left, right) =>
        Number(right.meanReciprocalRank) - Number(left.meanReciprocalRank) ||
        Number(right.meanNdcgAt10) - Number(left.meanNdcgAt10) ||
        Number(right.meanRecallAt10) - Number(left.meanRecallAt10) ||
        Number(right.meanCitationPrecision) -
          Number(left.meanCitationPrecision) ||
        Number(left.meanLatencyMs) - Number(right.meanLatencyMs),
    );
  const nonVector = ranked.filter(
    (run) =>
      !String(run.configurationName).includes("vector") &&
      !String(run.configurationName).includes("full-hybrid"),
  );
  const vectorCandidates = ranked.filter(
    (run) =>
      String(run.configurationName).includes("vector") ||
      String(run.configurationName).includes("full-hybrid"),
  );
  const baseline = nonVector[0];
  const bestVector = vectorCandidates[0];
  const vectorEligible = Boolean(
    baseline &&
    bestVector &&
    Number(bestVector.meanReciprocalRank) >=
      Number(baseline.meanReciprocalRank) + 0.02 &&
    Number(bestVector.meanRecallAt10) >= Number(baseline.meanRecallAt10) &&
    Number(bestVector.meanCitationPrecision) >=
      Number(baseline.meanCitationPrecision) &&
    Number(bestVector.exactIdentifierRecall) >=
      Number(baseline.exactIdentifierRecall) &&
    Number(bestVector.meanLatencyMs) <=
      Math.max(Number(baseline.meanLatencyMs) * 2, 25),
  );
  const winner = vectorEligible ? bestVector : (baseline ?? ranked[0]);
  const datasetSlices = [
    ...new Set(
      runs.flatMap((run) =>
        Array.isArray(run.results)
          ? run.results.map((result) => String(result.slice ?? ""))
          : [],
      ),
    ),
  ].sort();
  return {
    status: "COMPLETED",
    authorityMode: "EVAL_RUN_UNRESTRICTED_VAULT",
    independentSemanticGoldVerified: false,
    releaseGateAccepted: false,
    datasetCases: Number(runs[0]?.cases ?? 0),
    evalPack: packName,
    vaultId,
    matrixSize: RETRIEVAL_BENCHMARK_MATRIX.length,
    benchmarkMatrix: RETRIEVAL_BENCHMARK_MATRIX.map((configuration) => ({
      name: configuration.name,
      channels: [...configuration.channels],
      vectorBenchmarkOnly: Boolean(configuration.allowVectorForBenchmark),
      rerank: Boolean(configuration.deterministicRerank),
      queryDecomposition: Boolean(configuration.queryDecomposition),
    })),
    datasetSlices,
    requiredGenericSlices:
      packName === "generic" ? [...REQUIRED_GENERIC_SLICES] : [],
    metricDefinitions: {
      retrievalRecall: "Recall@10 over labelled gold documents.",
      contextPrecision:
        "Diagnostic only; requires assembled-context labels and is unscored by this retrieval-only API runner.",
      claimSupportRecall:
        "Diagnostic only; requires explicit claim-support labels and is unscored by this retrieval-only API runner.",
      citationPrecision:
        "Diagnostic citation precision uses only explicit gold_citations labels; zero coverage means unscored.",
      contextUtilization:
        "Diagnostic only; requires answer-to-context usage evidence and is unscored by this retrieval-only API runner.",
      noiseSensitivity:
        "Diagnostic only; requires paired clean/noisy execution and is unscored by this retrieval-only API runner.",
      faithfulness:
        "Diagnostic only; requires an explicit grounded-answer evaluator and is unscored by this retrieval-only API runner.",
      noAnswerAccuracy: "Accuracy over cases explicitly labelled as no-answer.",
      legacyEvidenceRecall:
        "Existing benchmark field; when gold_evidence is absent it uses a cited-relevant-document proxy and must not be reported as claim-support recall.",
      legacyCitationPrecision:
        "Existing benchmark field may use a cited-relevant-hit proxy for default-selection compatibility; diagnostic citationPrecision does not.",
      unsupportedClaimRate:
        "returned non-no-answer result with no cited relevant hit",
      tokenCost: "estimated excerpt tokens (characters / 4)",
    },
    runs,
    selectedDefault: null,
    measuredCandidate: winner?.configurationName ?? null,
    vectorActivatedByDefault: false,
    decision: {
      measuredEligibility:
        "Critical failures and unsupported-answer rate must both be zero.",
      vectorQualityRule:
        "Vector requires >=0.02 MRR gain, no Recall@10/citation/exact-ID regression, and <=2x baseline latency.",
      baseline: baseline?.configurationName ?? null,
      bestVector: bestVector?.configurationName ?? null,
      vectorQualityEligible: vectorEligible,
      promotionEligible: false,
      missingPromotionGates: [
        "comparableEvaluation",
        "operationalCostAcceptable",
        "degradedBehaviorUnderstood",
        "authorizationTruthPassed",
        "rollbackAvailable",
      ],
      promotionRule:
        "A measured winner is diagnostic only until comparable evaluation, operational cost, degraded behavior, authorization/truth and rollback gates are all proven.",
    },
    bestEligibleRunId: String(winner?.runId ?? ""),
  };
}

export function registerEvaluationRoutes(
  app: FastifyInstance,
  db: Postgres,
): void {
  app.get(
    "/v1/evals",
    { preHandler: requirePermission("knowledge:read") },
    async (request, reply) => {
      const spaces = unrestrictedSpaceIdsForPermission(
        actorOf(request),
        "knowledge:read",
      );
      if (!spaces.length) {
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      }
      const query = z
        .object({ vaultId: z.string().guid().optional() })
        .safeParse(request.query);
      if (!query.success) {
        return reply.code(400).send({ code: "INVALID_EVAL_QUERY" });
      }
      const actor = actorOf(request);
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      const authorizedVaultIds: string[] = [];
      for (const spaceId of spaces) {
        try {
          const scope = await resolveAuthorizedVaultScope(db, {
            userId: actor.id,
            spaceId,
            permission: "knowledge:read",
            ...(query.data.vaultId ? { vaultId: query.data.vaultId } : {}),
            ...(query.data.vaultId ? { vaultIds: [query.data.vaultId] } : {}),
            federated: !query.data.vaultId,
          });
          for (const vaultId of scope.vaultIds) {
            if (scope.accessByVault[vaultId]?.pathPrefix === null) {
              authorizedVaultIds.push(vaultId);
            }
          }
        } catch {
          // A user can belong to a space without being authorized for each
          // private vault in it; inaccessible vaults remain indistinguishable.
        }
      }
      if (authorizedVaultIds.length === 0) return { runs: [] };
      const runs = await listEvalRuns(db, {
        spaceIds: spaces,
        vaultIds: [...new Set(authorizedVaultIds)],
      });
      return { runs };
    },
  );
  /** The base of a request about its questions, once it may be evaluated. */
  const evaluated = async (
    request: FastifyRequest,
    reply: FastifyReply,
    asked: unknown,
  ): Promise<{ spaceId: string; vaultId: string } | null> => {
    const parsed = z
      .object({ spaceId: z.string().guid(), vaultId: z.string().guid() })
      .safeParse(asked);
    if (!parsed.success) {
      await reply.code(400).send({ code: "INVALID_EVAL_TARGET" });
      return null;
    }
    const target = { ...parsed.data, evalPack: "generic" };
    const actor = actorOf(request)!;
    try {
      if (
        !unrestrictedSpaceIdsForPermission(actor, "eval:run").includes(
          target.spaceId,
        )
      )
        throw new Error("SPACE_ACCESS_DENIED");
      await authorizeBenchmarkTarget(db, actor, target);
    } catch (error) {
      await reply.code(403).send({
        code: error instanceof Error ? error.message : "VAULT_ACCESS_DENIED",
      });
      return null;
    }
    return parsed.data;
  };
  app.get(
    "/v1/evals/questions",
    { preHandler: requirePermission("eval:run") },
    async (request, reply) => {
      const base = await evaluated(request, reply, request.query);
      return base ? { questions: await listEvalQuestions(db, base) } : reply;
    },
  );
  app.post(
    "/v1/evals/questions",
    { preHandler: requirePermission("eval:run") },
    async (request, reply) => {
      const { query, documentId, ...asked } = (request.body ?? {}) as Record<
        string,
        unknown
      >;
      const base = await evaluated(request, reply, asked);
      if (!base) return reply;
      const question = z
        .object({
          query: z.string().trim().min(3).max(500),
          documentId: z.string().guid(),
        })
        .safeParse({ query, documentId });
      if (!question.success)
        return reply.code(400).send({ code: "INVALID_EVAL_QUESTION" });
      const id = `team-${randomUUID()}`;
      if (!(await saveEvalQuestion(db, { id, ...base, ...question.data })))
        return reply.code(404).send({ code: "DOCUMENT_NOT_FOUND" });
      await audit(
        db,
        request,
        "eval.question.add",
        "eval_case",
        id,
        { vaultId: base.vaultId },
        base.spaceId,
      );
      return reply.code(201).send({ id });
    },
  );
  app.delete<{ Params: { questionId: string } }>(
    "/v1/evals/questions/:questionId",
    { preHandler: requirePermission("eval:run") },
    async (request, reply) => {
      const base = await evaluated(request, reply, request.query);
      if (!base) return reply;
      const id = request.params.questionId;
      if (!(await removeEvalQuestion(db, { id, ...base })))
        return reply.code(404).send({ code: "EVAL_QUESTION_NOT_FOUND" });
      await audit(
        db,
        request,
        "eval.question.remove",
        "eval_case",
        id,
        { vaultId: base.vaultId },
        base.spaceId,
      );
      return { id };
    },
  );
  app.post(
    "/v1/evals/run",
    { preHandler: requirePermission("eval:run") },
    async (request, reply) => {
      const parsed = EvaluationTarget.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_EVAL_TARGET",
          issues: parsed.error.issues,
        });
      }
      const spaces = unrestrictedSpaceIdsForPermission(
        actorOf(request),
        "eval:run",
      );
      if (!spaces.includes(parsed.data.spaceId)) {
        return reply.code(403).send({ code: "SPACE_ACCESS_DENIED" });
      }
      const actor = actorOf(request);
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      let authority: BenchmarkAuthority;
      try {
        authority = await authorizeBenchmarkTarget(db, actor, parsed.data);
      } catch (error) {
        return reply.code(403).send({
          code: error instanceof Error ? error.message : "VAULT_ACCESS_DENIED",
        });
      }
      if (!(await validateEvaluationTarget(db, parsed.data))) {
        return reply.code(404).send({ code: "EVAL_TARGET_NOT_FOUND" });
      }
      let result: Record<string, unknown>;
      try {
        const { spaceId, vaultId, evalPack } = parsed.data;
        const search = async (query: string): Promise<SearchHit[]> => {
          const answer = await app.inject({
            method: "POST",
            url: "/v1/search",
            headers: forwardedCredentials(request),
            payload: {
              spaceId,
              vaultId,
              vaultIds: [vaultId],
              query,
              limit: 10,
            },
          });
          if (answer.statusCode !== 200)
            throw new Error(`EVAL_SEARCH_FAILED_${answer.statusCode}`);
          const { hits, exploratoryHits } = answer.json<{
            hits: SearchHit[];
            exploratoryHits: SearchHit[];
          }>();
          return rankAnswerCandidates(hits, exploratoryHits).slice(0, 10);
        };
        result = await runEvaluation(db, { search }, evalPack, authority);
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === "EVAL_QUESTIONS_REQUIRED"
        )
          return reply.code(409).send({ code: "EVAL_QUESTIONS_REQUIRED" });
        throw error;
      }
      await audit(
        db,
        request,
        "eval.run",
        "eval_run",
        String(result.runId),
        { vaultId: parsed.data.vaultId },
        parsed.data.spaceId,
      );
      return result;
    },
  );
  app.post(
    "/v1/evals/benchmark",
    { preHandler: requirePermission("eval:run") },
    async (request, reply) => {
      const parsed = EvaluationTarget.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "INVALID_EVAL_TARGET",
          issues: parsed.error.issues,
        });
      }
      const spaces = unrestrictedSpaceIdsForPermission(
        actorOf(request),
        "eval:run",
      );
      if (!spaces.includes(parsed.data.spaceId)) {
        return reply.code(403).send({ code: "SPACE_ACCESS_DENIED" });
      }
      const actor = actorOf(request);
      if (!actor) return reply.code(401).send({ code: "AUTH_REQUIRED" });
      let authority: BenchmarkAuthority;
      try {
        authority = await authorizeBenchmarkTarget(db, actor, parsed.data);
      } catch (error) {
        return reply.code(403).send({
          code: error instanceof Error ? error.message : "VAULT_ACCESS_DENIED",
        });
      }
      if (!(await validateEvaluationTarget(db, parsed.data))) {
        return reply.code(404).send({ code: "EVAL_TARGET_NOT_FOUND" });
      }
      const result = await runRetrievalBenchmark(
        db,
        parsed.data.evalPack,
        authority,
      );
      await audit(
        db,
        request,
        "eval.benchmark",
        "retrieval_benchmark",
        undefined,
        { vaultId: parsed.data.vaultId },
        parsed.data.spaceId,
      );
      return result;
    },
  );
}
