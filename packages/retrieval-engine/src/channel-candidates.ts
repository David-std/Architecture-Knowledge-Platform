import type {
  ActiveEmbeddingGenerationDescriptor,
  RetrievalCandidate,
} from "@akp/retrieval";
import type { DocumentChannelRow, ExactCandidateRow } from "@akp/postgres";
import type {
  CodeChannelRow,
  GraphCandidateRow,
  LexicalSearchRow,
  VectorSearchRow,
} from "./channel-rows.js";
import {
  contextFragmentTruthRef,
  vectorTruthRef,
  type RetrievalTruthGuard,
} from "./truth-guard.js";

/** The rows every channel returned for one request. */
export interface CollectedChannelRows {
  exact: readonly ExactCandidateRow[];
  /** Lexical rows enter fusion only when the lexical channel itself ran. */
  lexical: readonly LexicalSearchRow[];
  lexicalChannelSelected: boolean;
  vector: readonly VectorSearchRow[];
  vectorGenerationById: ReadonlyMap<
    string,
    ActiveEmbeddingGenerationDescriptor
  >;
  contextPack: readonly DocumentChannelRow[];
  raw: readonly DocumentChannelRow[];
  code: readonly CodeChannelRow[];
  graph: readonly GraphCandidateRow[];
  entityGraph: readonly RetrievalCandidate[];
}

/**
 * Projects channel rows into ranked retrieval candidates, in channel order,
 * each with its rank, raw score, revision, generation, query-variant and
 * truth trace and its selection reason.
 */
export function channelRetrievalCandidates(
  spaceId: string,
  rows: CollectedChannelRows,
  truthGuard: RetrievalTruthGuard,
): RetrievalCandidate[] {
  const exact = { rows: rows.exact };
  const lexical = { rows: rows.lexical };
  const vector = { rows: rows.vector };
  const vectorGenerationById = rows.vectorGenerationById;
  const contextPack = { rows: rows.contextPack };
  const rawFallback = { rows: rows.raw };
  const codeFallback = { rows: rows.code };
  const graph = { rows: rows.graph };
  return [
    ...exact.rows.map((row, index) => ({
      candidateId: String(row.id),
      channel: "EXACT" as const,
      rank: index + 1,
      scopeId: spaceId,
      documentId: String(row.id),
      revision: String(row.document_revision),
      selectionReason: row.match_reason ? String(row.match_reason) : "exact",
    })),
    ...(rows.lexicalChannelSelected
      ? lexical.rows.map((row, index) => ({
          candidateId: String(row.id),
          channel: "LEXICAL" as const,
          rank: index + 1,
          rawScore: Number(row.score),
          scopeId: spaceId,
          documentId: String(row.id),
          ...(row.unit_id ? { unitId: String(row.unit_id) } : {}),
          revision: String(row.document_revision),
          ...(row.has_every_word ? { hasEveryWord: true } : {}),
          ...(row.covered !== undefined && !row.has_every_word
            ? { covered: Math.min(1, Math.max(0, Number(row.covered))) }
            : {}),
          ...(row.query_transform_trace
            ? {
                trace: {
                  queryTransform: row.query_transform_trace,
                },
              }
            : {}),
          selectionReason: row.match_reason
            ? String(row.match_reason)
            : "lexical",
        }))
      : []),
    ...vector.rows.map((row, index) => ({
      candidateId: String(row.id),
      channel: "VECTOR" as const,
      rank: index + 1,
      rawScore: Number(row.score),
      scopeId: spaceId,
      documentId: String(row.id),
      ...(row.unit_id ? { unitId: String(row.unit_id) } : {}),
      revision: String(row.document_revision),
      trace: {
        ...(vectorGenerationById.get(row.generation_id)
          ? {
              generation: {
                kind: "VECTOR" as const,
                id: row.generation_id,
                provider: vectorGenerationById.get(row.generation_id)!.provider,
                model: vectorGenerationById.get(row.generation_id)!.model,
                modelRevision: vectorGenerationById.get(row.generation_id)!
                  .modelRevision,
                ...(vectorGenerationById.get(row.generation_id)!
                  .configurationHash
                  ? {
                      configurationHash: vectorGenerationById.get(
                        row.generation_id,
                      )!.configurationHash,
                    }
                  : {}),
              },
            }
          : {}),
        ...(row.query_transform_trace
          ? { queryTransform: row.query_transform_trace }
          : {}),
        ...(() => {
          const truth = truthGuard.trace("VECTOR", vectorTruthRef(row));
          return truth
            ? {
                truthState: truth.state,
                ...(truth.supportSetId
                  ? { supportSetId: truth.supportSetId }
                  : {}),
              }
            : {};
        })(),
      },
      selectionReason: row.query_variant_kind
        ? `vector:transformed:${row.query_variant_kind}`
        : "vector",
    })),
    ...contextPack.rows.map((row, index) => ({
      candidateId: String(row.id),
      channel: "CONTEXT_PACK" as const,
      rank: index + 1,
      scopeId: spaceId,
      documentId: String(row.id),
      revision: String(row.document_revision),
      ...(() => {
        const truth = truthGuard.trace(
          "CONTEXT_FRAGMENT",
          contextFragmentTruthRef(row),
        );
        return truth
          ? {
              trace: {
                truthState: truth.state,
                ...(truth.supportSetId
                  ? { supportSetId: truth.supportSetId }
                  : {}),
              },
            }
          : {};
      })(),
      selectionReason: "context-pack:lexical-match",
    })),
    ...rawFallback.rows.map((row, index) => ({
      candidateId: String(row.id),
      channel: "RAW" as const,
      rank: index + 1,
      scopeId: spaceId,
      documentId: String(row.id),
      revision: String(row.document_revision),
      selectionReason: "raw:source-match",
    })),
    ...codeFallback.rows.map((row, index) => ({
      candidateId: String(row.id),
      channel: "CODE" as const,
      rank: index + 1,
      scopeId: spaceId,
      documentId: String(row.id),
      revision: String(row.document_revision),
      selectionReason: row.match_reason ?? "code:project-match",
    })),
    ...graph.rows.map((row, index) => ({
      candidateId: String(row.id),
      channel: "GRAPH_TYPED" as const,
      rank: index + 1,
      rawScore: Number(row.weight),
      scopeId: spaceId,
      documentId: String(row.id),
      revision: row.candidateRevision,
      selectionReason: "graph:bounded-path",
    })),
    ...rows.entityGraph,
  ];
}

export function candidateDocumentId(candidate: RetrievalCandidate): string {
  return candidate.documentId ?? candidate.candidateId;
}

/** Keeps the channel candidates whose document is in `documentIds`. */
export function restrictCandidatesToDocuments(
  candidates: readonly RetrievalCandidate[],
  documentIds: ReadonlySet<string>,
): RetrievalCandidate[] {
  return candidates.filter((candidate) =>
    documentIds.has(candidateDocumentId(candidate)),
  );
}
