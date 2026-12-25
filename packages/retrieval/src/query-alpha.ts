/**
 * Per-query hybrid weighting (alpha) from the form of a question.
 *
 * Identifier tokens (codes, versions, paths, symbols, acronyms), quoted
 * phrases and numbers ask for literal matching; a long question with none of
 * them is usually a paraphrase that only meaning can match. The features are
 * shapes of characters, never words: no vocabulary of any language or corpus
 * enters this module (see policies/retrieval-generality.md).
 *
 * The result scales the exact and lexical weights by `lexicalFactor` and the
 * vector weight by `vectorFactor = 1 / lexicalFactor`, so it only reorders
 * channels under WEIGHTED_RRF; plain RRF ignores weights.
 */

export interface QueryAlphaFeatures {
  /** Code-, version-, path- or acronym-shaped tokens (see `isIdentifier`). */
  identifierTokens: number;
  /** Spans enclosed in double quotes, guillemets or backticks. */
  quotedPhrases: number;
  /** Tokens made only of digits and joiners. */
  numberTokens: number;
  /** All letter/number tokens. */
  tokens: number;
}

export interface QueryAlpha {
  /** Share of the reweighting that goes to the vector channel; 0.5 is neutral. */
  alpha: number;
  lexicalFactor: number;
  vectorFactor: number;
  features: QueryAlphaFeatures;
}

/** Tokens of at least this many words without a literal anchor count as paraphrases. */
const LONG_QUESTION_TOKENS = 12;
/** Bias is clamped to ±1, so a weight moves by at most a factor of two. */
const MAX_BIAS = 1;

const tokenPattern = /[\p{L}\p{N}]+(?:[-_./\\:][\p{L}\p{N}]+)*/gu;
const quotedPattern = /["“«`][^"“”«»`]+["”»`]/gu;
const letterPattern = /\p{L}/u;
const digitPattern = /\p{N}/u;
const symbolJoinerPattern = /[_./\\:]/u;
const upperPattern = /\p{Lu}/gu;
const camelPattern = /\p{Ll}\p{Lu}/u;

/**
 * Letters with digits (RX-40, v2), a symbol joiner (snake_case, a/b.c), two
 * or more capitals (SKU, CON-SRP) or a camelCase hump. A hyphen alone does
 * not make an identifier: ordinary compound words use it too.
 */
function isIdentifier(token: string): boolean {
  if (!letterPattern.test(token)) return false;
  return (
    digitPattern.test(token) ||
    symbolJoinerPattern.test(token) ||
    (token.match(upperPattern)?.length ?? 0) >= 2 ||
    camelPattern.test(token)
  );
}

export function queryAlphaFeatures(query: string): QueryAlphaFeatures {
  const tokens = query.normalize("NFC").match(tokenPattern) ?? [];
  return {
    identifierTokens: tokens.filter(isIdentifier).length,
    quotedPhrases: (query.match(quotedPattern) ?? []).length,
    numberTokens: tokens.filter(
      (token) => digitPattern.test(token) && !letterPattern.test(token),
    ).length,
    tokens: tokens.length,
  };
}

export function queryHybridAlpha(query: string): QueryAlpha {
  const features = queryAlphaFeatures(query);
  let bias =
    0.5 * Math.min(features.identifierTokens, 2) +
    0.5 * Math.min(features.quotedPhrases, 2) +
    (features.numberTokens > 0 ? 0.25 : 0);
  if (
    features.identifierTokens === 0 &&
    features.quotedPhrases === 0 &&
    features.tokens >= LONG_QUESTION_TOKENS
  ) {
    bias -= 0.5;
  }
  bias = Math.max(-MAX_BIAS, Math.min(MAX_BIAS, bias));
  const lexicalFactor = 2 ** bias;
  const vectorFactor = 1 / lexicalFactor;
  return {
    alpha:
      Math.round((vectorFactor / (lexicalFactor + vectorFactor)) * 1000) / 1000,
    lexicalFactor,
    vectorFactor,
    features,
  };
}
