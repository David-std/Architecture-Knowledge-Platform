/**
 * DEV-only grammatical boundary for two explicitly repeated questions.
 * NOT a semantic entailment or answerability classifier.
 */
const firstWh =
  /^¿?\s*(?:who|what|which|where|when|how|quién|quien|qué|que|cuál|cual|cuáles|cuales|dónde|donde|cuándo|cuando|cómo|como)(?![\p{L}\p{M}])/iu;
const repeatedWh =
  /\s+(?:and|y)\s+(?=(?:who|what|which|where|when|how|quién|quien|qué|que|cuál|cual|cuáles|cuales|dónde|donde|cuándo|cuando|cómo|como)(?![\p{L}\p{M}]))/giu;
const causal = /(?:\bbecause\b|\bwhy\b|\bporque\b|\bpor\s+qué\b)/iu;

export function splitExplicitTwoQuestionClauses(
  originalQuestion: string,
): readonly [string, string] | null {
  if (
    typeof originalQuestion !== "string" ||
    originalQuestion.length < 25 ||
    originalQuestion.length > 256 ||
    /[;\n\r]/u.test(originalQuestion) ||
    causal.test(originalQuestion)
  )
    return null;
  const text = originalQuestion.normalize("NFC").trim();
  const boundaries = [...text.matchAll(repeatedWh)];
  if (
    boundaries.length !== 1 ||
    !boundaries[0] ||
    boundaries[0].index === undefined
  )
    return null;
  const cut = boundaries[0].index;
  const left = text
    .slice(0, cut)
    .trim()
    .replace(/[?¿\s]+$/gu, "");
  const right = text
    .slice(cut + boundaries[0][0].length)
    .trim()
    .replace(/[?\s]+$/gu, "");
  if (
    left.length < 10 ||
    right.length < 10 ||
    !firstWh.test(left) ||
    !firstWh.test(right) ||
    /[?!]/u.test(left.replace(/^¿/u, "")) ||
    /[?!¿]/u.test(right)
  )
    return null;
  return [left + "?", right + "?"];
}

/** Server-assembled observation, never claimed to be a single model response.
 * Copies only verbatim claims validated independently for BOTH clauses.
 * Frozen original Writer schema and citation checks must run AGAIN on this
 * synthetic envelope before it may be used as an evaluation observation. */
export function assembleTwoClauseNativeEvidence(
  clauses: readonly {
    status: "STRUCTURALLY_VALID" | "REJECTED";
    abstained: boolean | null;
    statements: readonly { text: string; citationId: string }[];
    promptTokens: number | null;
    completionTokens: number | null;
  }[],
): Uint8Array | null {
  if (
    clauses.length !== 2 ||
    clauses.some(
      (c) =>
        c.status !== "STRUCTURALLY_VALID" ||
        c.abstained !== false ||
        c.statements.length < 1 ||
        c.statements.length > 8 ||
        c.promptTokens === null ||
        c.completionTokens === null,
    )
  )
    return null;
  const statements = clauses.flatMap((c) =>
    c.statements.map((s) => ({ text: s.text, citationId: s.citationId })),
  );
  if (
    statements.length > 16 ||
    statements.some(
      (s) => !s.text.trim() || !/^SECTION(?:[1-9]|1[0-6])$/u.test(s.citationId),
    ) ||
    new Set(statements.map((s) => s.text.trim())).size !== statements.length
  )
    return null;
  // prompt_eval_count denotes the largest ACTUAL per-call context size,
  // not the sum of independent prompts. eval_count is the actual total.
  const envelope = {
    message: {
      role: "assistant",
      content: JSON.stringify({ statements, abstained: false }),
    },
    done: true,
    done_reason: "stop",
    prompt_eval_count: Math.max(...clauses.map((c) => c.promptTokens!)),
    eval_count: clauses.reduce((sum, c) => sum + c.completionTokens!, 0),
  };
  return new TextEncoder().encode(JSON.stringify(envelope));
}

/**
 * DEV-only lexeme overlap to prioritize which already authorized, frozen
 * original SOURCE section the LLM reads first for an explicit question
 * clause. This is ranking, not source selection, entailment, admission or ACL.
 * The original SECTION ids, original SHA/spans and full section set remain
 * unchanged. A tied or uninformative match retains the existing order.
 */
const clauseStopwords = new Set([
  "what",
  "which",
  "where",
  "when",
  "who",
  "whose",
  "whom",
  "with",
  "this",
  "that",
  "from",
  "have",
  "does",
  "were",
  "been",
  "into",
  "their",
  "there",
  "them",
  "then",
  "also",
  "about",
  "these",
  "quién",
  "quien",
  "cuál",
  "cual",
  "cuáles",
  "cuales",
  "cómo",
  "como",
  "dónde",
  "donde",
  "cuándo",
  "cuando",
  "para",
  "sobre",
  "entre",
  "desde",
  "quienes",
  "estos",
  "estas",
  "este",
  "esta",
]);
const clauseWords = (text: string): Set<string> =>
  new Set(
    (
      text
        .normalize("NFC")
        .toLocaleLowerCase("en-US")
        .match(/[\p{L}\p{N}]+/gu) ?? []
    ).filter((w) => w.length >= 4 && w.length <= 64 && !clauseStopwords.has(w)),
  );

export function rankFrozenSourcePassagesForExplicitClause<
  T extends { readonly id: string; readonly text: string },
>(clause: string, passages: readonly T[]): T[] {
  const original = [...passages];
  if (
    typeof clause !== "string" ||
    clause.length < 10 ||
    clause.length > 256 ||
    passages.length < 2 ||
    passages.length > 16 ||
    passages.some((p) => !p.id || !p.text)
  )
    return original;
  const terms = clauseWords(clause);
  if (!terms.size) return original;
  const scored = original.map((passage, index) => {
    const words = clauseWords(passage.text);
    let score = 0;
    for (const term of terms) if (words.has(term)) score++;
    return { passage, index, score };
  });
  const best = Math.max(...scored.map((s) => s.score));
  if (best === 0 || scored.filter((s) => s.score === best).length !== 1)
    return original;
  return scored
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((s) => s.passage);
}
