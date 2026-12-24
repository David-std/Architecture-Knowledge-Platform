/** What a finished evaluation says of one question. */
interface QuestionResult {
  id: string;
  passed: boolean;
  metrics: { reciprocalRank: number };
}

export interface EvalRun {
  id: string;
  vault_id: string;
  status: string;
  corpus_revision: string;
  created_at: string;
  metrics: {
    cases?: number;
    passed?: number;
    meanRecallAt5?: number;
    meanRecallAt10?: number;
    meanReciprocalRank?: number;
    meanLatencyMs?: number;
    results?: QuestionResult[];
  };
}

/** Whether a run was made, not only asked for when the documents changed. */
export const wasRun = (run: EvalRun): boolean => (run.metrics.cases ?? 0) > 0;

/** Where the right document came out for each question; null when it did not. */
export function placesOf(run: EvalRun | undefined): Map<string, number | null> {
  return new Map(
    (run?.metrics.results ?? []).map(({ id, metrics }) => [
      id,
      metrics.reciprocalRank > 0
        ? Math.round(1 / metrics.reciprocalRank)
        : null,
    ]),
  );
}
