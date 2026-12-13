import type { FusedItem } from "./rrf.js";

/** One traversed path from a directly retrieved seed document to a target. */
export interface GraphPropagationPath {
  seedDocumentId: string;
  targetDocumentId: string;
  /** Product of relation weight, edge weight and per-hop decay (0..1]. */
  graphScore: number;
}

/** One relation source, such as typed relations or community membership. */
export interface GraphPropagationChannel {
  channel: string;
  /** Scales the propagated relevance; the policy's channel weight. */
  weight: number;
  reason: string;
  paths: readonly GraphPropagationPath[];
}

export interface GraphPropagationInput {
  /** Direct-channel fusion, best first. */
  fused: readonly FusedItem[];
  /** The document each fusion id belongs to. */
  documentOf: (fusionId: string) => string;
  /** The fusion id a target document enters with when no channel found it. */
  documentFusionId: (documentId: string) => string;
  channels: readonly GraphPropagationChannel[];
}

const compareIds = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/**
 * Spreads relevance along document relations after direct fusion: per
 * channel, a target gains `weight × graphScore × score(seed)` from its best
 * path. The best path counts, not the sum, so a hub linked by many weak
 * matches gains no more than a neighbor of one strong match, and a neighbor of
 * a weak match cannot outvote a strong direct match. Every channel reads the
 * direct scores, so channels do not compound. Targets no channel found join
 * the list with only their propagated score.
 */
export function propagateGraphRelevance(
  input: GraphPropagationInput,
): FusedItem[] {
  const documentScore = new Map<string, number>();
  for (const item of input.fused) {
    const document = input.documentOf(item.id);
    documentScore.set(
      document,
      Math.max(documentScore.get(document) ?? 0, item.score),
    );
  }
  const bonuses = new Map<
    string,
    Array<{ channel: GraphPropagationChannel; bonus: number; rank: number }>
  >();
  for (const channel of input.channels) {
    const weight = Number.isFinite(channel.weight)
      ? Math.max(0, channel.weight)
      : 0;
    if (weight === 0) continue;
    const best = new Map<string, number>();
    for (const path of channel.paths) {
      const seedScore = documentScore.get(path.seedDocumentId) ?? 0;
      if (
        path.seedDocumentId === path.targetDocumentId ||
        !Number.isFinite(path.graphScore) ||
        path.graphScore <= 0 ||
        seedScore <= 0
      )
        continue;
      const bonus = weight * Math.min(1, path.graphScore) * seedScore;
      if (bonus > (best.get(path.targetDocumentId) ?? 0))
        best.set(path.targetDocumentId, bonus);
    }
    [...best]
      .sort(
        ([leftId, left], [rightId, right]) =>
          right - left || compareIds(leftId, rightId),
      )
      .forEach(([document, bonus], index) => {
        bonuses.set(document, [
          ...(bonuses.get(document) ?? []),
          { channel, bonus, rank: index + 1 },
        ]);
      });
  }
  if (bonuses.size === 0) return [...input.fused];

  const apply = (item: FusedItem, document: string): FusedItem => {
    const gained = bonuses.get(document) ?? [];
    return {
      ...item,
      score: gained.reduce((sum, entry) => sum + entry.bonus, item.score),
      reasons: [
        ...new Set([
          ...item.reasons,
          ...gained.map((entry) => entry.channel.reason),
        ]),
      ],
      contributions: [
        ...item.contributions,
        ...gained.map((entry) => ({
          channel: entry.channel.channel,
          rank: entry.rank,
          channelWeight: entry.channel.weight,
          reason: entry.channel.reason,
          rawScore: entry.bonus,
        })),
      ],
    };
  };
  const seen = new Set<string>();
  const result = input.fused.map((item) => {
    const document = input.documentOf(item.id);
    seen.add(document);
    return bonuses.has(document) ? apply(item, document) : item;
  });
  for (const document of bonuses.keys()) {
    if (seen.has(document)) continue;
    result.push(
      apply(
        {
          id: input.documentFusionId(document),
          score: 0,
          reasons: [],
          contributions: [],
        },
        document,
      ),
    );
  }
  return result.sort(
    (left, right) => right.score - left.score || compareIds(left.id, right.id),
  );
}
