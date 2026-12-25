import type { Postgres } from "./index.js";
import { parsePasswordHash } from "./password-credentials.js";

/** An open Web session of a person, as they are shown it. */
export interface OwnSession {
  id: string;
  createdAt: Date;
  lastSeenAt: Date;
  userAgent: string | null;
  current: boolean;
}

export interface OwnAccount {
  id: string;
  email: string;
  displayName: string;
  createdAt: Date;
  /** Without one the person signs in with the company account. */
  hasPassword: boolean;
  passwordUpdatedAt: Date | null;
  sessions: OwnSession[];
}

/** What a person is shown of their own account. */
export async function readOwnAccount(
  db: Postgres,
  input: { userId: string; sessionId: string | null },
): Promise<OwnAccount | null> {
  const [users, sessions] = await Promise.all([
    db.pool.query<{
      id: string;
      email: string;
      display_name: string;
      created_at: Date;
      has_password: boolean;
      password_updated_at: Date | null;
    }>(
      `select id,email,display_name,created_at,password_updated_at,
              password_hash is not null has_password
         from users where id=$1`,
      [input.userId],
    ),
    db.pool.query<{
      id: string;
      created_at: Date;
      last_seen_at: Date;
      user_agent: string | null;
    }>(
      `select id,created_at,last_seen_at,user_agent from web_sessions
        where user_id=$1 and revoked_at is null and expires_at>now()
          and last_seen_at>now()-make_interval(mins => idle_timeout_minutes)
        order by (id=$2::uuid) desc nulls last,last_seen_at desc
        limit 50`,
      [input.userId, input.sessionId],
    ),
  ]);
  const user = users.rows[0];
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    displayName: user.display_name,
    createdAt: user.created_at,
    hasPassword: user.has_password,
    passwordUpdatedAt: user.password_updated_at,
    sessions: sessions.rows.map((session) => ({
      id: session.id,
      createdAt: session.created_at,
      lastSeenAt: session.last_seen_at,
      userAgent: session.user_agent,
      current: session.id === input.sessionId,
    })),
  };
}

export async function renameOwnAccount(
  db: Postgres,
  input: { userId: string; displayName: string },
): Promise<void> {
  await db.pool.query("update users set display_name=$2 where id=$1", [
    input.userId,
    input.displayName,
  ]);
}

const CLOSE_OTHERS = `update web_sessions set revoked_at=now()
  where user_id=$1 and id<>$2 and revoked_at is null`;

/** Ends every other session of the person; returns how many were open. */
export async function closeOtherSessions(
  db: Postgres,
  input: { userId: string; sessionId: string },
): Promise<number> {
  const closed = await db.pool.query(CLOSE_OTHERS, [
    input.userId,
    input.sessionId,
  ]);
  return closed.rowCount ?? 0;
}

/**
 * Changes a password and ends the other sessions in one step. The hash that
 * was checked must still be the stored one, so two changes at once cannot
 * both succeed. Returns null when it is not.
 */
export async function changeOwnPassword(
  db: Postgres,
  input: {
    userId: string;
    sessionId: string;
    checkedHash: string;
    passwordHash: string;
  },
): Promise<number | null> {
  if (!parsePasswordHash(input.passwordHash))
    throw new Error("PASSWORD_HASH_INVALID");
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const changed = await client.query(
      `update users set password_hash=$2,password_updated_at=now()
        where id=$1 and password_hash=$3`,
      [input.userId, input.passwordHash, input.checkedHash],
    );
    if (!changed.rowCount) {
      await client.query("rollback");
      return null;
    }
    const closed = await client.query(CLOSE_OTHERS, [
      input.userId,
      input.sessionId,
    ]);
    await client.query("commit");
    return closed.rowCount ?? 0;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
