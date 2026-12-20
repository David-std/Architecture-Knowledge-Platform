import type { GraphPathProvenance } from "@akp/contracts";
import { recordProviderActivation } from "@akp/observability";
import {
  isAssertionRecallSelectionReason,
  personalizedPageRank,
  resolvePersonalizedPageRankPolicy,
  type RetrievalCandidate,
  type RetrievalPolicy,
} from "@akp/retrieval";
import type { GraphDocumentRow } from "@akp/postgres";
import type { LexicalSearchRow } from "./channel-rows.js";
import type { RetrievalExecutionOptions } from "./retrieval-options.js";
import type { GraphTraversalPolicy } from "./scope-policy.js";

/**
 * ASSOCIATIVE expansion: Personalized PageRank over the admitted graph paths
 * only, seeded by the direct channel ranks. A PPR candidate must already be
 * the target of an admitted path, so PPR can reorder but never widen scope.
 */
export function expandAssociativeCandidates(input: {
  spaceId: string;
  retrievalPolicy: RetrievalPolicy;
  graphPolicy: GraphTraversalPolicy;
  graphRevisionValue: unknown;
  graphProvenanceByCandidate: ReadonlyMap<string, GraphPathProvenance[]>;
  graphNodeById: ReadonlyMap<string, GraphDocumentRow>;
  exactRows: readonly { id: unknown }[];
  lexicalRows: readonly LexicalSearchRow[];
  vectorRows: readonly { id: unknown }[];
  options: RetrievalExecutionOptions;
}): RetrievalCandidate[] {
  const {
    spaceId,
    retrievalPolicy,
    graphPolicy,
    graphProvenanceByCandidate,
    graphNodeById,
    options,
  } = input;
  const exact = { rows: input.exactRows };
  const lexical = { rows: input.lexicalRows };
  const vector = { rows: input.vectorRows };
  const pprCandidates: RetrievalCandidate[] = [];
  if (
    retrievalPolicy.graphMode === "ASSOCIATIVE" &&
    retrievalPolicy.channels.GRAPH_PPR.enabled &&
    graphProvenanceByCandidate.size > 0
  ) {
    const graphRevision = String(input.graphRevisionValue ?? "").trim();
    if (!graphRevision) {
      options.warningSink?.push("PPR_UNAVAILABLE:GRAPH_REVISION_MISSING");
    } else {
      try {
        const pprNodeById = new Map<
          string,
          { id: string; scopeId: string; graphDomain: string }
        >();
        const pprEdges: Array<{
          fromNodeId: string;
          toNodeId: string;
          scopeId: string;
          relation: string;
          weight: number;
        }> = [];
        for (const paths of graphProvenanceByCandidate.values()) {
          for (const provenance of paths) {
            for (let index = 0; index < provenance.path.length; index += 1) {
              const current = provenance.path[index];
              if (!current) continue;
              const currentDocument = graphNodeById.get(current.documentId);
              if (!currentDocument) continue;
              const scopeId = String(currentDocument.vault_id);
              pprNodeById.set(current.documentId, {
                id: current.documentId,
                scopeId,
                graphDomain: "EPISTEMIC",
              });
              const next = provenance.path[index + 1];
              if (!next || !current.relation) continue;
              const nextDocument = graphNodeById.get(next.documentId);
              if (!nextDocument || String(nextDocument.vault_id) !== scopeId) {
                continue;
              }
              const configuredWeight =
                graphPolicy.relationWeights[current.relation] ?? 1;
              if (
                typeof configuredWeight !== "number" ||
                !Number.isFinite(configuredWeight) ||
                configuredWeight <= 0
              ) {
                continue;
              }
              pprEdges.push({
                fromNodeId: current.documentId,
                toNodeId: next.documentId,
                scopeId,
                relation: current.relation,
                weight: configuredWeight,
              });
            }
          }
        }

        const pprSeedWeights = new Map<string, number>();
        const addPprSeeds = (
          rows: readonly { id: unknown }[],
          channelWeight: number | undefined,
        ): void => {
          if (
            typeof channelWeight !== "number" ||
            !Number.isFinite(channelWeight) ||
            channelWeight <= 0
          ) {
            return;
          }
          rows.forEach((row, rankIndex) => {
            const nodeId = String(row.id);
            if (!pprNodeById.has(nodeId)) return;
            const weight = channelWeight / (60 + rankIndex + 1);
            pprSeedWeights.set(
              nodeId,
              (pprSeedWeights.get(nodeId) ?? 0) + weight,
            );
          });
        };
        addPprSeeds(exact.rows, retrievalPolicy.channels.EXACT.weight);
        addPprSeeds(
          lexical.rows.filter(
            (row) => !isAssertionRecallSelectionReason(row.match_reason),
          ),
          retrievalPolicy.channels.LEXICAL.weight,
        );
        addPprSeeds(vector.rows, retrievalPolicy.channels.VECTOR.weight);

        if (pprSeedWeights.size > 0) {
          const pprPolicy = resolvePersonalizedPageRankPolicy({
            ...options.pprPolicy,
            allowedGraphDomains: options.pprPolicy?.allowedGraphDomains ?? [
              "EPISTEMIC",
            ],
            allowedRelations:
              options.pprPolicy?.allowedRelations ??
              graphPolicy.allowedRelationTypes,
          });
          recordProviderActivation("ppr", "personalized-pagerank", "SELECTED");
          const pprResult = personalizedPageRank({
            nodes: [...pprNodeById.values()],
            edges: pprEdges,
            seeds: [...pprSeedWeights].map(([nodeId, weight]) => ({
              nodeId,
              weight,
            })),
            policy: pprPolicy,
            ...(options.pprShouldCancel
              ? { shouldCancel: options.pprShouldCancel }
              : {}),
          });
          if (!pprResult.converged) {
            options.warningSink?.push("PPR_MAX_ITERATIONS_REACHED");
          }
          const seedIds = new Set(pprSeedWeights.keys());
          const supported = pprResult.candidates.filter(
            (candidate) =>
              !seedIds.has(candidate.nodeId) &&
              graphProvenanceByCandidate.has(candidate.nodeId),
          );
          pprCandidates.push(
            ...supported.map((candidate, rankIndex) => ({
              candidateId: candidate.nodeId,
              channel: "GRAPH_PPR" as const,
              rank: rankIndex + 1,
              rawScore: candidate.score,
              scopeId: spaceId,
              documentId: candidate.nodeId,
              revision: graphRevision,
              trace: {
                generation: {
                  kind: "GRAPH" as const,
                  id: graphRevision,
                },
              },
              selectionReason: "graph-ppr:associative",
            })),
          );
        }
      } catch (error) {
        const code =
          error instanceof Error ? error.message : "PPR_EXECUTION_FAILED";
        options.warningSink?.push(`PPR_UNAVAILABLE:${code}`);
      }
    }
  }
  return pprCandidates;
}
