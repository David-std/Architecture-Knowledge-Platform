import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { Postgres, hashPassword, setLocalAccountPassword } from "@akp/postgres";

/**
 * The given headers with a Web session in place of their person's API token.
 * Governance routes (review decisions, source submission, re-indexing,
 * evaluation runs) refuse a person's API token, and an API token cannot open
 * a Web session, so tests that act as a person in the console sign that
 * person in the way the console does: the operator sets a local password
 * (here directly in the database, as `akp-operator user set-password` does)
 * and the person signs in with it. The token is used only to find out whose
 * session to open. One session is opened per person and reused, so
 * idempotent replays keep one credential.
 */
const sessions = new Map<string, Promise<Record<string, string>>>();

export async function personWebSessionHeaders(
  app: FastifyInstance,
  apiTokenHeaders: Record<string, string>,
): Promise<Record<string, string>> {
  const identity = await app.inject({
    method: "GET",
    url: "/v1/auth/session",
    headers: { authorization: apiTokenHeaders.authorization! },
  });
  if (identity.statusCode !== 200)
    throw new Error(
      `Person not identified: ${identity.statusCode} ${identity.body}`,
    );
  const person = identity.json().actor as { id: string; email: string };
  // Kept while it opens too: two at once would each set another password.
  const session = sessions.get(person.id) ?? signInPerson(app, person.email);
  sessions.set(person.id, session);
  return { ...apiTokenHeaders, ...(await session) };
}

/** Sets a fresh local password for a person and signs them in with it. */
export async function signInPerson(
  app: FastifyInstance,
  email: string,
): Promise<Record<string, string>> {
  const password = await setTestPassword(email);
  const response = await app.inject({
    method: "POST",
    url: "/v1/auth/sign-in/password",
    payload: { email, password },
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
  return {
    authorization: `Bearer ${decodeURIComponent(session)}`,
    "x-csrf-token": String(response.json().csrfToken),
  };
}

/** Stores a new random local password for the account and returns it. */
export async function setTestPassword(email: string): Promise<string> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required.");
  const password = randomBytes(24).toString("base64url");
  const db = new Postgres(databaseUrl);
  try {
    const updated = await setLocalAccountPassword(db, {
      email,
      passwordHash: await hashPassword(password),
    });
    if (!updated) throw new Error(`No account for ${email}.`);
  } finally {
    await db.close();
  }
  return password;
}
