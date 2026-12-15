import type { FastifyInstance } from "fastify";

/**
 * The given headers with a Web session in place of their person's API token,
 * opened the way the Web console signs a person in. Governance routes (review
 * decisions, source submission, re-indexing, evaluation runs) refuse a
 * person's API token, so tests that act as a person in the console use these.
 * One session is opened per token and reused, so idempotent replays keep one
 * credential.
 */
const sessions = new Map<string, Record<string, string>>();

export async function personWebSessionHeaders(
  app: FastifyInstance,
  apiTokenHeaders: Record<string, string>,
): Promise<Record<string, string>> {
  const key = apiTokenHeaders.authorization!;
  const cached = sessions.get(key);
  if (cached) return { ...apiTokenHeaders, ...cached };
  const response = await app.inject({
    method: "POST",
    url: "/v1/auth/session",
    headers: { authorization: apiTokenHeaders.authorization! },
    payload: {},
  });
  if (response.statusCode !== 201)
    throw new Error(
      `Web session not opened: ${response.statusCode} ${response.body}`,
    );
  const setCookie = response.headers["set-cookie"];
  const cookies = Array.isArray(setCookie) ? setCookie : [String(setCookie)];
  const session = cookies
    .map((value) => /^akp_session=([^;]+)/u.exec(value)?.[1])
    .find(Boolean);
  if (!session) throw new Error("Web session cookie missing.");
  const headers = {
    authorization: `Bearer ${decodeURIComponent(session)}`,
    "x-csrf-token": String(response.json().csrfToken),
  };
  sessions.set(key, headers);
  return { ...apiTokenHeaders, ...headers };
}
