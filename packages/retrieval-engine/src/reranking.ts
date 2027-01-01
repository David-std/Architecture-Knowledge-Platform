import type { SearchHit } from "@akp/contracts";
import { recordProviderActivation } from "@akp/observability";
import {
  BOUNDED_CROSS_ENCODER_RERANKER,
  DETERMINISTIC_LEXICAL_RERANKER,
  RERANKED_BY_DEFAULT,
  rerankBoundedHitsWithCrossEncoder,
  rerankSearchHitsSafely,
  resolveSearchHitReranker,
  type RetrievalPolicy,
} from "@akp/retrieval";
import type { RetrievalExecutionOptions } from "./retrieval-options.js";

/**
 * Reorders the authorized, truth-filtered hits: the policy (or deterministic)
 * reranker first, then the optional bounded cross-encoder over the top
 * candidates. A reranker failure keeps the previous order and warns.
 */
export async function rerankProjectedHits(
  query: string,
  results: SearchHit[],
  retrievalPolicy: RetrievalPolicy,
  options: RetrievalExecutionOptions,
  /** The question in the language of the documents, or in other words. */
  alsoAs: readonly string[] = [],
): Promise<SearchHit[]> {
  const input = { query };
  const reranker = resolveSearchHitReranker(
    retrievalPolicy.reranker ??
      (options.deterministicRerank
        ? DETERMINISTIC_LEXICAL_RERANKER
        : undefined),
  );
  const rerankResult = reranker
    ? rerankSearchHitsSafely(input.query, results, reranker)
    : { hits: results };
  if (rerankResult.warning) {
    options.warningSink?.push(rerankResult.warning);
  }
  const boundedRerankResult: Awaited<
    ReturnType<typeof rerankBoundedHitsWithCrossEncoder>
  > = options.crossEncoderReranker
    ? await rerankBoundedHitsWithCrossEncoder(
        input.query,
        rerankResult.hits,
        options.crossEncoderReranker,
        options.crossEncoderRerankMaxCandidates ?? RERANKED_BY_DEFAULT,
        // Each way costs a whole reading.
        alsoAs.slice(0, 1),
      )
    : { hits: rerankResult.hits, evaluatedCandidates: 0 };
  // Which model a base chose is not a label: there may be many.
  const provider = options.crossEncoderReranker?.id
    ? "hosted-service"
    : BOUNDED_CROSS_ENCODER_RERANKER;
  if (options.crossEncoderReranker)
    recordProviderActivation("reranker", provider, "SELECTED");
  if (boundedRerankResult.warning) {
    options.warningSink?.push(boundedRerankResult.warning);
    recordProviderActivation("reranker", provider, "FAILED");
    recordProviderActivation("reranker", provider, "FALLBACK");
  }
  const readyHits = boundedRerankResult.hits;
  return readyHits;
}
