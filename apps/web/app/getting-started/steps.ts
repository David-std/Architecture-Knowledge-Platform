export type StepState = "done" | "next" | "later";

/**
 * The state of the five steps. The first three are read from the server; the
 * last two are things a person does, so they are never marked as done.
 */
export function stepStates(prepared: readonly boolean[]): StepState[] {
  const next = prepared.findIndex((done) => !done);
  const current = next < 0 ? prepared.length : next;
  return [...prepared, false, false].map((done, index) =>
    done ? "done" : index === current ? "next" : "later",
  );
}
