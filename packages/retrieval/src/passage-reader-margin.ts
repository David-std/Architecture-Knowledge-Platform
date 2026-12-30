/** An answer is a phrase, not the passage. */
const MOST_ANSWER_TOKENS = 40;

/**
 * How much the best span of the passage beats the "no answer" outcome, which
 * SQuAD2 models put on their first token. In logits: above zero the model
 * would give an answer.
 */
export function answerMargin(input: {
  inputIds: readonly number[];
  startLogits: ArrayLike<number>;
  endLogits: ArrayLike<number>;
  /** Separates the question from the passage and closes the passage. */
  separatorTokenId: number;
}): number {
  const { inputIds, startLogits, endLogits, separatorTokenId } = input;
  const separators = inputIds.flatMap((token, index) =>
    token === separatorTokenId ? [index] : [],
  );
  // question [SEP] passage [SEP], and some models put two between them.
  const [closes, next] = separators;
  const between = closes !== undefined && next === closes + 1 ? next : closes;
  const from = (between ?? 0) + 1;
  const to = separators.find((at) => at >= from) ?? inputIds.length;
  let best = -Infinity;
  for (let start = from; start < to; start += 1)
    for (
      let end = start;
      end < Math.min(to, start + MOST_ANSWER_TOKENS);
      end += 1
    )
      best = Math.max(best, startLogits[start]! + endLogits[end]!);
  const none = startLogits[0]! + endLogits[0]!;
  // A passage without text of its own cannot hold an answer.
  return Number.isFinite(best) ? best - none : -100;
}
