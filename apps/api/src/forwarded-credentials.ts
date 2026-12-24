import type { FastifyRequest } from "fastify";

/**
 * The credentials of a request, for what the server asks itself on behalf of
 * the same person: the same routes answer, with the same permissions.
 */
export function forwardedCredentials(
  request: FastifyRequest,
): Record<string, string> {
  const forwarded: Record<string, string> = {
    "content-type": "application/json",
  };
  for (const name of ["authorization", "cookie", "x-csrf-token"] as const) {
    const value = request.headers[name];
    if (typeof value === "string") forwarded[name] = value;
  }
  return forwarded;
}
