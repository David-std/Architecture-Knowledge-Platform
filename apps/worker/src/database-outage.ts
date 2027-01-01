const LOST =
  /ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|EAI_AGAIN|ENOTFOUND|Connection terminated|timeout expired/u;
/** PostgreSQL closing, starting or out of connections. */
const UNAVAILABLE = new Set([
  "57P01",
  "57P02",
  "57P03",
  "08000",
  "08001",
  "08003",
  "08006",
  "53300",
]);

/** Whether the database could not be reached, which passes on its own. */
export function isDatabaseOutage(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { code } = error as { code?: unknown };
  return (
    (typeof code === "string" && (UNAVAILABLE.has(code) || LOST.test(code))) ||
    LOST.test(error.message) ||
    (error instanceof AggregateError && error.errors.some(isDatabaseOutage)) ||
    isDatabaseOutage(error.cause)
  );
}

/** From one second to half a minute, the longer it lasts. */
export const outageWaitMs = (failures: number): number =>
  Math.min(30_000, 1000 * 2 ** Math.max(0, failures - 1));
