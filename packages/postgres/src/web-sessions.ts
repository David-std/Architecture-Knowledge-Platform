import type { Postgres } from "./index.js";

/** How the person signed in; a Web session has no other origin. */
export type WebSessionAuthenticationMethod = "PASSWORD" | "OIDC";

/**
 * Creates a Web session after an interactive sign-in; the token hashes are
 * stored, never the tokens. `durationMinutes` is the absolute lifetime and
 * `idleTimeoutMinutes` ends the session earlier when it is not used.
 */
export async function createWebSession(
  db: Postgres,
  input: {
    userId: string;
    tokenHash: string;
    csrfHash: string;
    durationMinutes: number;
    idleTimeoutMinutes: number;
    authenticationMethod: WebSessionAuthenticationMethod;
    userAgent: string | null;
    remoteAddress: string;
    scopesJson: string;
  },
): Promise<{ id: string; expires_at: Date; created_at: Date }> {
  const result = await db.pool.query<{
    id: string;
    expires_at: Date;
    created_at: Date;
  }>(
    `
      insert into web_sessions(
        user_id,token_hash,csrf_hash,expires_at,user_agent,remote_address,scopes,
        authentication_method,idle_timeout_minutes
      ) values($1,$2,$3,now()+make_interval(mins => $4),$5,$6,$7::jsonb,$8,$9)
      returning id,expires_at,created_at
      `,
    [
      input.userId,
      input.tokenHash,
      input.csrfHash,
      input.durationMinutes,
      input.userAgent,
      input.remoteAddress,
      input.scopesJson,
      input.authenticationMethod,
      input.idleTimeoutMinutes,
    ],
  );
  return result.rows[0]!;
}

/** Revokes a web session. */
export async function revokeWebSession(
  db: Postgres,
  sessionId: string,
): Promise<void> {
  await db.pool.query("update web_sessions set revoked_at=now() where id=$1", [
    sessionId,
  ]);
}

/**
 * Revokes the session a browser presented when it signs in again, so a
 * sign-in always replaces the browser's session (session rotation).
 */
export async function revokeWebSessionByTokenHash(
  db: Postgres,
  tokenHash: string,
): Promise<void> {
  await db.pool.query(
    "update web_sessions set revoked_at=now() where token_hash=$1 and revoked_at is null",
    [tokenHash],
  );
}
