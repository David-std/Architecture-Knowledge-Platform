/** How long to wait after each call to a model that went wrong, in minutes. */
export const WAITS = [2, 10, 60, 360] as const;

/**
 * When to call again after so many failures, or null to give it up. A model
 * that is off, busy or without credit for a while is no reason to leave a
 * document without its work.
 */
export function nextTry(tries = 0): { tries: number; nextAt: string } | null {
  const wait = WAITS[tries];
  return wait === undefined
    ? null
    : {
        tries: tries + 1,
        nextAt: new Date(Date.now() + wait * 60_000).toISOString(),
      };
}

export const isTime = (nextAt?: string): boolean =>
  !nextAt || Date.parse(nextAt) <= Date.now();
