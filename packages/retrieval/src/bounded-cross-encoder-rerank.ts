import type { SearchHit } from "@akp/contracts";
import { askedForByName } from "./answerability.js";
import { languageShares, loadDictionaries } from "./lexicon.js";
import { readablePart } from "./passage-reader.js";
import { wordsOf } from "./words.js";

/**
 * Model scorer injected after authorization, revision and trust filtering.
 * It ranks the (question, passage) pair; its score is NOT entailment.
 */
export interface BoundedCrossEncoderPort {
  /** What it is called in the trace of a result; the local one when absent. */
  readonly id?: string;
  /**
   * Its scores only say which passage goes before which: they are not the
   * probabilities that the local model gives, and are not weighed as such.
   */
  readonly onlyOrders?: boolean;
  /** Of some documents, those whose text it may read. Absent: all of them. */
  mayRead?(documentIds: readonly string[]): Promise<ReadonlySet<string>>;
  scoreMany(query: string, passages: readonly string[]): Promise<number[]>;
}

export const BOUNDED_CROSS_ENCODER_RERANKER =
  "local-bge-reranker-v2-m3-relevance" as const;

export interface BoundedCrossEncoderRerankResult {
  hits: SearchHit[];
  evaluatedCandidates: number;
  warning?:
    "RERANKER_FALLBACK:PROVIDER_ERROR" | "RERANKER_FALLBACK:INVALID_SCORE";
}

/** More would not be found among them, and each one costs its reading. */
export const MOST_RERANKED = 100;
/**
 * How many are read unless something else is said: with 72 questions over whole
 * books, a hundred put no more right passages in the first five and cost three
 * times as much (docs/quality.md).
 */
export const RERANKED_BY_DEFAULT = 30;
/**
 * What is read of each passage: as much as the model takes. Shorter stretches
 * were faster and put fewer passages in Spanish questions in their place.
 */
export const RERANKED_CHARACTERS = 2_400;
/**
 * How much what was read weighs against the place where it was found: with
 * this, being taken for e times as likely to answer is worth the first place
 * against the third or so. The score itself counts and not the place it gives:
 * where all are read alike, the order found stands. Chosen on half of the
 * public questions (docs/quality.md).
 */
const READ_WEIGHT = 1;
/** A score of 0 or 1 is one that the model could not tell closer. */
const NEAREST = 1e-6;

const logOdds = (score: number): number => {
  const inside = Math.min(1 - NEAREST, Math.max(NEAREST, score));
  return Math.log(inside / (1 - inside));
};

/** The wording to read each passage with: the first that is in its language. */
async function wayForEach(
  ways: readonly string[],
  passages: readonly string[],
): Promise<string[]> {
  if (ways.length === 1) return passages.map(() => ways[0]!);
  const dictionaries = await loadDictionaries();
  const languageOf = (text: string) => {
    const { es, en } = languageShares(
      wordsOf(text).map(({ word }) => ({ word, count: 1 })),
      dictionaries,
    );
    return es === en ? null : es > en ? "es" : "en";
  };
  const said = ways.map((way) => ({ way, language: languageOf(way) }));
  return passages.map((passage) => {
    const language = languageOf(passage);
    return (
      said.find((one) => language !== null && one.language === language)?.way ??
      ways[0]!
    );
  });
}

function identity(hit: SearchHit): string {
  return hit.unitId ? `${hit.documentId}:${hit.unitId}` : hit.documentId;
}

/**
 * Reorder only the first ALREADY AUTHORIZED hits.
 *
 * Each passage is read once, with the question as it is said in the language
 * of that passage when there is such a wording: with both, the order was no
 * better and it took twice the time. What was asked for by its name keeps its
 * place, and so does what the scorer may not read, which is never sent.
 *
 * The remainder remains in its existing fused order, and no hit is dropped,
 * promoted as evidence, fabricated or given a normalized BGE score as its
 * retrieval score. The Reader continues to judge full proposition support.
 */
export async function rerankBoundedHitsWithCrossEncoder(
  query: string,
  hits: readonly SearchHit[],
  scorer: BoundedCrossEncoderPort,
  maxCandidates = RERANKED_BY_DEFAULT,
  alsoAs: readonly string[] = [],
): Promise<BoundedCrossEncoderRerankResult> {
  if (
    !Number.isSafeInteger(maxCandidates) ||
    maxCandidates < 1 ||
    maxCandidates > MOST_RERANKED
  ) {
    throw new Error("BGE_RERANK_CANDIDATE_BOUND_INVALID");
  }
  const identities = hits.map(identity);
  if (new Set(identities).size !== identities.length) {
    throw new Error("RERANK_DUPLICATE_CANDIDATE_ID");
  }
  if (hits.length === 0) return { hits: [], evaluatedCandidates: 0 };
  const evaluatedCandidates = Math.min(hits.length, maxCandidates);
  const all = hits.slice(0, evaluatedCandidates);
  const named = all.map((hit) => askedForByName(hit, query));
  const reranker = scorer.id ?? BOUNDED_CROSS_ENCODER_RERANKER;
  try {
    const readable = await scorer.mayRead?.(all.map((hit) => hit.documentId));
    const stays = all.map(
      (hit, index) =>
        named[index]! || (!!readable && !readable.has(hit.documentId)),
    );
    const candidates = all.filter((_, index) => !stays[index]);
    // Never send whole vaults or parent context to a reranker.
    // One that compares the passages with each other reads them in one go.
    const ways = [...new Set([query, ...(scorer.onlyOrders ? [] : alsoAs)])];
    const passages = candidates.map((hit) =>
      readablePart(hit.title, hit.excerpt, ways, RERANKED_CHARACTERS),
    );
    const wayOf = await wayForEach(ways, passages);
    const scores = new Array<number>(candidates.length);
    for (const way of ways) {
      const at = passages.flatMap((_, index) =>
        wayOf[index] === way ? [index] : [],
      );
      if (!at.length) continue;
      const read = await scorer.scoreMany(
        way,
        at.map((index) => passages[index]!),
      );
      if (
        read.length !== at.length ||
        read.some(
          (value) =>
            !Number.isFinite(value) ||
            (!scorer.onlyOrders && (value < 0 || value > 1)),
        )
      ) {
        throw new Error("RERANK_SCORE_INVALID");
      }
      at.forEach((index, row) => {
        scores[index] = read[row]!;
      });
    }
    const asRead = candidates
      .map((hit, found) => ({
        hit,
        found,
        weight: scorer.onlyOrders
          ? scores[found]!
          : READ_WEIGHT * logOdds(scores[found]!) - Math.log(found + 1),
      }))
      .sort(
        (left, right) => right.weight - left.weight || left.found - right.found,
      );
    const placeOf = new Map(all.map((hit, index) => [hit, index + 1]));
    const ordered = all.map((hit, index) => {
      const placed = stays[index] ? hit : asRead.shift()!.hit;
      return { hit: placed, rank: placeOf.get(placed)! };
    });
    const reordered = [
      ...ordered.map(({ hit, rank }, index): SearchHit => {
        const postRank = index + 1;
        const reason = scorer.id
          ? "rerank:service-relevance-only"
          : "rerank:local-bge-relevance-only";
        const reasons = hit.reasons.includes(reason)
          ? hit.reasons
          : [...hit.reasons, reason];
        return {
          ...hit,
          // Preserve fused score; BGE sigmoid probabilities are not comparable
          // with RRF or BM25, nor with evidence entailment.
          reasons,
          rerankTrace: {
            reranker,
            preRank: rank,
            postRank,
            preScore: hit.score,
            postScore: hit.score,
          },
          ...(hit.retrievalTrace
            ? {
                retrievalTrace: {
                  ...hit.retrievalTrace,
                  rerank: {
                    reranker,
                    preRank: rank,
                    postRank,
                    preScore: hit.score,
                    postScore: hit.score,
                  },
                  finalSelectionReason: reasons.join("; ").slice(0, 8_192),
                },
              }
            : {}),
        };
      }),
      ...hits.slice(evaluatedCandidates),
    ];
    if (
      reordered.length !== hits.length ||
      new Set(reordered.map(identity)).size !== hits.length ||
      reordered.some((hit) => !identities.includes(identity(hit)))
    ) {
      throw new Error("RERANK_CANDIDATE_SET_CHANGED");
    }
    return { hits: reordered, evaluatedCandidates };
  } catch (error) {
    const warning =
      error instanceof Error && error.message === "RERANK_SCORE_INVALID"
        ? ("RERANKER_FALLBACK:INVALID_SCORE" as const)
        : ("RERANKER_FALLBACK:PROVIDER_ERROR" as const);
    return {
      hits: hits.map((hit) => ({
        ...hit,
        warnings: [...new Set([...(hit.warnings ?? []), warning])],
      })),
      evaluatedCandidates,
      warning,
    };
  }
}
