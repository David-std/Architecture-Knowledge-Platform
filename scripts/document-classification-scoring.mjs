/**
 * Scoring rules of the document-kind classification benchmark, kept free of
 * I/O so they can be unit tested (document-classification-scoring.test.mjs).
 *
 * A gold label lists the document's kinds in order: the first is its primary
 * kind, any further kind is an accepted second kind, and an empty list means
 * the document has no kind. A prediction's primary label is its first
 * selected label (labels are ordered by confidence, the model's order on
 * ties). Two measures are reported:
 *
 * - primary correct: the predicted primary equals the gold primary, or both
 *   the gold and the prediction have no kind;
 * - exact set: the selected kinds equal the gold kinds as a set, so a second
 *   label counts only when the gold also has it.
 */

/**
 * @typedef {{ id: string, kinds: string[] }} GoldDocument
 * @typedef {{ kind: string, score: number }} ScoredLabel
 * @typedef {{ id: string, selected: string[], labels: ScoredLabel[] }} ScoredPrediction
 */

/** @param {ScoredPrediction} prediction @returns {string | null} */
export function primaryKind(prediction) {
  const top = prediction.labels.find((label) =>
    prediction.selected.includes(label.kind),
  );
  return top?.kind ?? prediction.selected[0] ?? null;
}

/** @param {GoldDocument} gold @param {ScoredPrediction} prediction */
export function isPrimaryCorrect(gold, prediction) {
  const primary = primaryKind(prediction);
  if (!gold.kinds.length) return primary === null;
  return primary === gold.kinds[0];
}

/** @param {GoldDocument} gold @param {ScoredPrediction} prediction */
export function isExactSet(gold, prediction) {
  const predicted = new Set(prediction.selected);
  const expected = new Set(gold.kinds);
  return (
    predicted.size === expected.size &&
    [...predicted].every((kind) => expected.has(kind))
  );
}
