import { randomUUID } from "node:crypto";
import type { FastifyRequest } from "fastify";

/** Known only inside this process: nobody outside can say it is the server. */
const INSIDE = randomUUID();
const HEADER = "x-akp-inside";

/** Whether the server is asking itself, on the way to something else. */
export const isFromInside = (request: FastifyRequest): boolean =>
  request.headers[HEADER] === INSIDE;

/**
 * The credentials of a request, for what the server asks itself on behalf of
 * the same person: the same routes answer, with the same permissions.
 */
export function forwardedCredentials(
  request: FastifyRequest,
): Record<string, string> {
  const forwarded: Record<string, string> = {
    "content-type": "application/json",
    [HEADER]: INSIDE,
  };
  for (const name of ["authorization", "cookie", "x-csrf-token"] as const) {
    const value = request.headers[name];
    if (typeof value === "string") forwarded[name] = value;
  }
  return forwarded;
}
