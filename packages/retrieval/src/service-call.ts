/**
 * Runs some work with the key of a service. Whoever has the key decides each
 * time whether it may be used, counts the call and keeps how it went.
 */
export type ServiceCall = <T>(
  work: (apiKey: string) => Promise<T>,
) => Promise<T>;

/** A failed call, by a code of our own: what a service says is not kept. */
export class ServiceCallError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ServiceCallError";
  }
}

/** A key does not follow a service to another address. */
export const withoutRedirects =
  (fetchImpl: typeof fetch): typeof fetch =>
  (input, init) =>
    fetchImpl(input, { ...init, redirect: "error" });

/** A text cut in the middle of a letter of two units, without that half. */
export const withoutHalfLetter = (text: string): string =>
  text.replace(/[\uD800-\uDBFF]$/, "");
