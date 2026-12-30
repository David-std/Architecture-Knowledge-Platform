import type { RankedChannel, RankedItemTrace } from "./rrf.js";
import type { RetrievalChannel } from "./query-planner.js";

export type RetrievalCandidateChannel =
  | "EXACT"
  | "LEXICAL"
  | "VECTOR"
  | "NEURAL_SPARSE"
  | "LATE_INTERACTION"
  | "GRAPH_TYPED"
  | "ENTITY_GRAPH"
  | "CODE"
  | "TEMPORAL"
  | "RAW"
  | "CONTEXT_PACK";

export interface RetrievalCandidate {
  candidateId: string;
  channel: RetrievalCandidateChannel;
  rank: number;
  rawScore?: number;
  scopeId: string;
  documentId?: string;
  unitId?: string;
  revision: string;
  supportSetId?: string;
  /** It has every word of the question, in one passage or in its name. */
  hasEveryWord?: boolean;
  /**
   * The share of the question it has, from 0 to 1. Its place is worth that
   * much: the first of those that share one word out of six is no better than
   * chance, above all where question and documents are in different languages.
   * Without it the place counts whole.
   */
  covered?: number;
  trace?: RankedItemTrace;
  selectionReason: unknown;
}

export interface RetrievalChannelPolicy {
  enabled: boolean;
  weight?: number;
}

export interface RetrievalPolicy {
  channels: Record<RetrievalCandidateChannel, RetrievalChannelPolicy>;
  exactFirst: boolean;
  maxCandidatesPerChannel: number;
  fusion: "RRF" | "WEIGHTED_RRF";
  reranker?: string;
  truthValidation: "STRICT" | "BEST_EFFORT";
  contextLevel: "L0" | "L1" | "L2" | "L3";
  /**
   * Strength of the correction for documents split into many more units than
   * the other candidates (0 = off). See applyDocumentLengthPrior.
   */
  documentLengthPrior: number;
}

export type RetrievalPolicyInput = Omit<
  Partial<RetrievalPolicy>,
  "channels"
> & {
  channels?: Partial<
    Record<RetrievalCandidateChannel, Partial<RetrievalChannelPolicy>>
  >;
};

export const RETRIEVAL_CANDIDATE_CHANNELS: readonly RetrievalCandidateChannel[] =
  [
    "EXACT",
    "LEXICAL",
    "VECTOR",
    "NEURAL_SPARSE",
    "LATE_INTERACTION",
    "GRAPH_TYPED",
    "ENTITY_GRAPH",
    "CODE",
    "TEMPORAL",
    "RAW",
    "CONTEXT_PACK",
  ] as const;

const DEFAULT_CHANNELS: Record<
  RetrievalCandidateChannel,
  RetrievalChannelPolicy
> = {
  EXACT: { enabled: true, weight: 3 },
  LEXICAL: { enabled: true, weight: 1.5 },
  VECTOR: { enabled: true, weight: 1 },
  NEURAL_SPARSE: { enabled: false, weight: 1 },
  LATE_INTERACTION: { enabled: false, weight: 1 },
  // Planned only for impact analysis, where the relations are the answer. It
  // scales relevance propagated from each path's seed, not a ranked list.
  GRAPH_TYPED: { enabled: true, weight: 1.4 },
  // Beta, off by default: its sealed gain is on multi-document questions only
  // (docs/quality.md). Enabled per knowledge base,
  // or by AKP_ENTITY_GRAPH_ENABLED for benchmarks.
  ENTITY_GRAPH: { enabled: false, weight: 1 },
  CODE: { enabled: true, weight: 1.2 },
  TEMPORAL: { enabled: false, weight: 1 },
  RAW: { enabled: true, weight: 1.2 },
  CONTEXT_PACK: { enabled: true, weight: 2.5 },
};

export const DEFAULT_RETRIEVAL_POLICY: RetrievalPolicy = {
  channels: DEFAULT_CHANNELS,
  exactFirst: true,
  maxCandidatesPerChannel: 1000,
  fusion: "WEIGHTED_RRF",
  truthValidation: "STRICT",
  // Compatibility default for the current bounded full-context assembler.
  // Progressive L0-L3 assembly semantics are governed by the context assembly policy.
  contextLevel: "L2",
  // Held-out: lookup R@1 17 -> 20 of 32, MRR 0.669 -> 0.727, near-miss
  // admissions unchanged (docs/quality.md).
  documentLengthPrior: 0.2,
};

const RUNTIME_TO_CANDIDATE: Record<
  RetrievalChannel,
  RetrievalCandidateChannel
> = {
  "context-pack": "CONTEXT_PACK",
  exact: "EXACT",
  lexical: "LEXICAL",
  vector: "VECTOR",
  graph: "GRAPH_TYPED",
  raw: "RAW",
  code: "CODE",
};

/**
 * What has every word of the question, among the lexical candidates. A passage
 * with half of the words that is also near in meaning has two votes, and one
 * that has them all came after it with a single one. This is its second, for
 * who looks for words. Who asks looks for the answer, and in a whole book the
 * words of a question are together in many passages that do not have it.
 */
export const COMPLETE_LEXICAL_CHANNEL = "lexical-complete";

const CANDIDATE_TO_RRF_CHANNEL: Record<RetrievalCandidateChannel, string> = {
  EXACT: "exact",
  LEXICAL: "lexical",
  VECTOR: "vector",
  NEURAL_SPARSE: "neural-sparse",
  LATE_INTERACTION: "late-interaction",
  GRAPH_TYPED: "graph",
  ENTITY_GRAPH: "entity-graph",
  CODE: "code",
  TEMPORAL: "temporal",
  RAW: "raw",
  CONTEXT_PACK: "context-pack",
};

const FUSION_VALUES = new Set<RetrievalPolicy["fusion"]>([
  "RRF",
  "WEIGHTED_RRF",
]);
const TRUTH_VALUES = new Set<RetrievalPolicy["truthValidation"]>([
  "STRICT",
  "BEST_EFFORT",
]);
const CONTEXT_LEVELS = new Set<RetrievalPolicy["contextLevel"]>([
  "L0",
  "L1",
  "L2",
  "L3",
]);

function validWeight(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${field} must be finite and non-negative`);
  }
  return value;
}

function reasonText(
  reason: unknown,
  channel: RetrievalCandidateChannel,
): string {
  if (typeof reason === "string" && reason.trim() !== "") return reason.trim();
  return `${CANDIDATE_TO_RRF_CHANNEL[channel]}:structured-reason`;
}

function validateCandidate(candidate: RetrievalCandidate): void {
  if (!candidate || typeof candidate !== "object") {
    throw new Error("retrieval candidate must be an object");
  }
  if (
    typeof candidate.candidateId !== "string" ||
    candidate.candidateId.trim() === ""
  ) {
    throw new Error("candidateId must be a non-empty string");
  }
  if (!RETRIEVAL_CANDIDATE_CHANNELS.includes(candidate.channel)) {
    throw new Error("candidate channel is invalid");
  }
  if (!Number.isInteger(candidate.rank) || candidate.rank < 1) {
    throw new Error("candidate rank must be a positive integer");
  }
  if (
    candidate.rawScore !== undefined &&
    (typeof candidate.rawScore !== "number" ||
      !Number.isFinite(candidate.rawScore))
  ) {
    throw new Error("rawScore must be finite when provided");
  }
  if (
    candidate.covered !== undefined &&
    !(candidate.covered >= 0 && candidate.covered <= 1)
  ) {
    throw new Error("covered must be between 0 and 1 when provided");
  }
  if (
    candidate.documentId !== undefined &&
    (typeof candidate.documentId !== "string" ||
      candidate.documentId.trim() === "")
  ) {
    throw new Error("documentId must be a non-empty string when provided");
  }
  if (
    candidate.unitId !== undefined &&
    (typeof candidate.unitId !== "string" || candidate.unitId.trim() === "")
  ) {
    throw new Error("unitId must be a non-empty string when provided");
  }
  if (
    typeof candidate.scopeId !== "string" ||
    candidate.scopeId.trim() === ""
  ) {
    throw new Error("scopeId must be a non-empty string");
  }
  if (
    typeof candidate.revision !== "string" ||
    candidate.revision.trim() === ""
  ) {
    throw new Error("revision must be a non-empty string");
  }
}

export function candidateChannelForRuntimeChannel(
  channel: RetrievalChannel,
): RetrievalCandidateChannel {
  return RUNTIME_TO_CANDIDATE[channel];
}

export function runtimeChannelEnabled(
  policy: RetrievalPolicy,
  channel: RetrievalChannel,
): boolean {
  return policy.channels[candidateChannelForRuntimeChannel(channel)].enabled;
}

export function resolveRetrievalPolicy(
  input: RetrievalPolicyInput = {},
): RetrievalPolicy {
  if (input.exactFirst !== undefined && typeof input.exactFirst !== "boolean") {
    throw new Error("exactFirst must be boolean");
  }
  if (
    input.maxCandidatesPerChannel !== undefined &&
    (!Number.isInteger(input.maxCandidatesPerChannel) ||
      input.maxCandidatesPerChannel < 1 ||
      input.maxCandidatesPerChannel > 5000)
  ) {
    throw new Error(
      "maxCandidatesPerChannel must be an integer between 1 and 5000",
    );
  }
  if (input.fusion !== undefined && !FUSION_VALUES.has(input.fusion)) {
    throw new Error("fusion policy is invalid");
  }
  if (
    input.truthValidation !== undefined &&
    !TRUTH_VALUES.has(input.truthValidation)
  ) {
    throw new Error("truthValidation policy is invalid");
  }
  if (
    input.contextLevel !== undefined &&
    !CONTEXT_LEVELS.has(input.contextLevel)
  ) {
    throw new Error("contextLevel policy is invalid");
  }
  if (
    input.reranker !== undefined &&
    (typeof input.reranker !== "string" || input.reranker.trim() === "")
  ) {
    throw new Error("reranker must be a non-empty string");
  }
  if (
    input.documentLengthPrior !== undefined &&
    (typeof input.documentLengthPrior !== "number" ||
      !Number.isFinite(input.documentLengthPrior) ||
      input.documentLengthPrior < 0 ||
      input.documentLengthPrior > 2)
  ) {
    throw new Error("documentLengthPrior must be a number between 0 and 2");
  }

  const channels = Object.fromEntries(
    RETRIEVAL_CANDIDATE_CHANNELS.map((channel) => {
      const defaults = DEFAULT_CHANNELS[channel];
      const override = input.channels?.[channel];
      if (
        override?.enabled !== undefined &&
        typeof override.enabled !== "boolean"
      ) {
        throw new Error(`channels.${channel}.enabled must be boolean`);
      }
      return [
        channel,
        {
          enabled: override?.enabled ?? defaults.enabled,
          weight:
            validWeight(
              override?.weight ?? defaults.weight,
              `channels.${channel}.weight`,
            ) ?? 1,
        },
      ];
    }),
  ) as Record<RetrievalCandidateChannel, RetrievalChannelPolicy>;

  return {
    channels,
    exactFirst: input.exactFirst ?? DEFAULT_RETRIEVAL_POLICY.exactFirst,
    documentLengthPrior:
      input.documentLengthPrior ?? DEFAULT_RETRIEVAL_POLICY.documentLengthPrior,
    maxCandidatesPerChannel:
      input.maxCandidatesPerChannel ??
      DEFAULT_RETRIEVAL_POLICY.maxCandidatesPerChannel,
    fusion: input.fusion ?? DEFAULT_RETRIEVAL_POLICY.fusion,
    ...(input.reranker !== undefined
      ? { reranker: input.reranker.trim() }
      : {}),
    truthValidation:
      input.truthValidation ?? DEFAULT_RETRIEVAL_POLICY.truthValidation,
    contextLevel: input.contextLevel ?? DEFAULT_RETRIEVAL_POLICY.contextLevel,
  };
}

export interface RetrievalFusionTarget {
  documentId: string;
  unitId?: string;
}

export interface UnitAwareFusionProjection {
  candidates: RetrievalCandidate[];
  fusionIds: string[];
  targetsByFusionId: ReadonlyMap<string, RetrievalFusionTarget>;
}

export function retrievalFusionIdentity(
  documentId: string,
  unitId?: string,
): string {
  const normalizedDocumentId = documentId.trim();
  if (!normalizedDocumentId) {
    throw new Error("fusion documentId must be a non-empty string");
  }
  const normalizedUnitId = unitId?.trim();
  if (unitId !== undefined && !normalizedUnitId) {
    throw new Error("fusion unitId must be a non-empty string when provided");
  }
  return normalizedUnitId
    ? `${normalizedDocumentId}:${normalizedUnitId}`
    : normalizedDocumentId;
}

/**
 * Preserve atomic units as distinct RRF identities. A document-only signal is
 * anchored to a leaf only when all measured leaf channels agree on exactly one
 * unit for that document; otherwise it remains document-scoped.
 */
export function projectUnitAwareFusionCandidates(
  candidates: readonly RetrievalCandidate[],
): UnitAwareFusionProjection {
  const unitIdsByDocument = new Map<string, Set<string>>();
  for (const candidate of candidates) {
    validateCandidate(candidate);
    const documentId = (candidate.documentId ?? candidate.candidateId).trim();
    const unitId = candidate.unitId?.trim();
    if (!unitId) continue;
    const units = unitIdsByDocument.get(documentId) ?? new Set<string>();
    units.add(unitId);
    unitIdsByDocument.set(documentId, units);
  }

  const singletonUnitByDocument = new Map<string, string>();
  for (const [documentId, units] of unitIdsByDocument) {
    if (units.size === 1) {
      singletonUnitByDocument.set(documentId, [...units][0]!);
    }
  }

  const targetsByFusionId = new Map<string, RetrievalFusionTarget>();
  const fusionIds: string[] = [];
  const projected = candidates.map((candidate) => {
    const documentId = (candidate.documentId ?? candidate.candidateId).trim();
    const unitId =
      candidate.unitId?.trim() ?? singletonUnitByDocument.get(documentId);
    const fusionId = retrievalFusionIdentity(documentId, unitId);
    const target: RetrievalFusionTarget = {
      documentId,
      ...(unitId ? { unitId } : {}),
    };
    const existing = targetsByFusionId.get(fusionId);
    if (
      existing &&
      (existing.documentId !== target.documentId ||
        existing.unitId !== target.unitId)
    ) {
      throw new Error("FUSION_IDENTITY_COLLISION");
    }
    targetsByFusionId.set(fusionId, target);
    fusionIds.push(fusionId);
    return fusionId === candidate.candidateId
      ? candidate
      : { ...candidate, candidateId: fusionId };
  });

  return { candidates: projected, fusionIds, targetsByFusionId };
}

export function retrievalCandidatesToRankedChannels(
  candidates: readonly RetrievalCandidate[],
  policy: RetrievalPolicy,
  options: { everyWordIsAVote?: boolean } = {},
): RankedChannel[] {
  const grouped = new Map<RetrievalCandidateChannel, RetrievalCandidate[]>();
  for (const candidate of candidates) {
    validateCandidate(candidate);
    if (!policy.channels[candidate.channel].enabled) continue;
    const entries = grouped.get(candidate.channel) ?? [];
    entries.push(candidate);
    grouped.set(candidate.channel, entries);
  }

  const orderedChannels = policy.exactFirst
    ? RETRIEVAL_CANDIDATE_CHANNELS
    : [...RETRIEVAL_CANDIDATE_CHANNELS].sort();

  const ranked: RankedChannel[] = [];
  for (const channel of orderedChannels) {
    const configuredWeight = policy.channels[channel].weight ?? 1;
    const entries = grouped.get(channel) ?? [];
    for (const [name, list] of [
      [
        COMPLETE_LEXICAL_CHANNEL,
        options.everyWordIsAVote
          ? entries.filter((candidate) => candidate.hasEveryWord)
          : [],
      ],
      [CANDIDATE_TO_RRF_CHANNEL[channel], entries],
    ] as const) {
      if (list.length === 0) continue;
      const selected = [...list]
        .sort(
          (left, right) =>
            left.rank - right.rank ||
            left.candidateId.localeCompare(right.candidateId),
        )
        .slice(0, policy.maxCandidatesPerChannel);
      const weight = policy.fusion === "RRF" ? 1 : configuredWeight;
      ranked.push({
        channel: name,
        channelWeight: weight,
        items: selected.map((candidate) => ({
          id: candidate.candidateId,
          rank: candidate.rank,
          ...(candidate.covered === undefined
            ? {}
            : { channelWeight: weight * candidate.covered }),
          reason: reasonText(candidate.selectionReason, candidate.channel),
          ...(candidate.rawScore !== undefined
            ? { rawScore: candidate.rawScore }
            : {}),
          candidateRevision: candidate.revision,
          ...(candidate.trace === undefined ? {} : { trace: candidate.trace }),
        })),
      });
    }
  }
  return ranked;
}
