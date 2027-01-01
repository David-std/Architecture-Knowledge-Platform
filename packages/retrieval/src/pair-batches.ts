/**
 * Gives a question with each passage to a model, a few at a time and those
 * alike in length together, so that little is spent on padding.
 */
export async function inBatches<Result>(
  passages: readonly string[],
  size: number,
  run: (batch: readonly string[]) => Promise<readonly Result[]>,
): Promise<Result[]> {
  const order = passages
    .map((passage, index) => ({ passage, index }))
    .sort((left, right) => left.passage.length - right.passage.length);
  const results = new Array<Result>(passages.length);
  for (let from = 0; from < order.length; from += size) {
    const batch = order.slice(from, from + size);
    const found = await run(batch.map(({ passage }) => passage));
    if (found.length !== batch.length)
      throw new Error("MODEL_BATCH_INCOMPLETE");
    batch.forEach(({ index }, row) => {
      results[index] = found[row]!;
    });
  }
  return results;
}
