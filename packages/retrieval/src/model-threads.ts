import { availableParallelism } from "node:os";

/**
 * Processors that a model running on this computer takes at a time
 * (`AKP_MODEL_THREADS`). Left to itself the runtime takes all of them, which
 * makes a personal computer unusable while a book is read, and gains little:
 * half of them, and four at most, unless the administrator says another.
 */
export function modelThreads(
  configured: string | undefined = process.env.AKP_MODEL_THREADS,
  processors: number = availableParallelism(),
): number {
  const asked = Number(configured?.trim() || Number.NaN);
  if (Number.isInteger(asked) && asked > 0) return Math.min(asked, 256);
  return Math.max(1, Math.min(4, Math.floor(processors / 2)));
}

/** The session options of the ONNX models that run here. */
export function modelSession(): {
  readonly intraOpNumThreads: number;
  readonly interOpNumThreads: number;
} {
  return { intraOpNumThreads: modelThreads(), interOpNumThreads: 1 };
}
