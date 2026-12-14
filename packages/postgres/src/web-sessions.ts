import type { Postgres } from "./index.js";

/** Creates a web session; the token hashes are stored, never the tokens. */
export async function createWebSession(
  db: Postgres,
  input: {
    userId: string;
    tokenHash: string;
    csrfHash: string;
    durationMinutes: number;
    userAgent: string | null;
    remoteAddress: string;
    scopesJson: string;
  },
): Promise<{ id: string; expires_at: Date; created_at: Date } | undefined> {
  const result = await db.pool.query<{
    id: string;
    expires_at: Date;
    created_at: Date;
  }>(
    `
      insert into web_sessions(
        user_id,token_hash,csrf_hash,expires_at,user_agent,remote_address,scopes
      ) values($1,$2,$3,now()+make_interval(mins => $4),$5,$6,$7::jsonb)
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
    ],
  );
  return result.rows[0];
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
