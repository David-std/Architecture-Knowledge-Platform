import type { Postgres } from "./index.js";

export type SignInThrottleScope = "ACCOUNT" | "ADDRESS";

/**
 * Failed attempts allowed before a lockout, and how the lockout grows: the
 * n-th failure past `freeFailures` locks for `baseLockSeconds * 2^n`, capped
 * at `maxLockSeconds`. A subject with no failure for `resetAfterSeconds`
 * starts again from zero.
 */
export interface SignInThrottlePolicy {
  freeFailures: number;
  baseLockSeconds: number;
  maxLockSeconds: number;
  resetAfterSeconds: number;
}

export const SIGN_IN_THROTTLE_POLICIES: Readonly<
  Record<SignInThrottleScope, SignInThrottlePolicy>
> = Object.freeze({
  ACCOUNT: {
    freeFailures: 4,
    baseLockSeconds: 30,
    maxLockSeconds: 15 * 60,
    resetAfterSeconds: 60 * 60,
  },
  ADDRESS: {
    freeFailures: 19,
    baseLockSeconds: 30,
    maxLockSeconds: 15 * 60,
    resetAfterSeconds: 60 * 60,
  },
});

/** Lock duration after `failureCount` consecutive failures. */
export function signInLockSeconds(
  failureCount: number,
  policy: SignInThrottlePolicy,
): number {
  const excess = failureCount - policy.freeFailures;
  if (excess <= 0) return 0;
  return Math.min(
    policy.maxLockSeconds,
    policy.baseLockSeconds * 2 ** Math.min(excess - 1, 30),
  );
}

/** The throttle state after one more failure at `now`. */
export function nextSignInThrottleState(
  previous: { failureCount: number; lastFailureAt: Date } | null,
  now: Date,
  policy: SignInThrottlePolicy,
): { failureCount: number; lockedUntil: Date | null } {
  const stale =
    !previous ||
    now.getTime() - previous.lastFailureAt.getTime() >
      policy.resetAfterSeconds * 1000;
  const failureCount = stale ? 1 : previous.failureCount + 1;
  const lockSeconds = signInLockSeconds(failureCount, policy);
  return {
    failureCount,
    lockedUntil: lockSeconds
      ? new Date(now.getTime() + lockSeconds * 1000)
      : null,
  };
}

/** Seconds until every given subject may try again; 0 when none is locked. */
export async function signInRetryAfterSeconds(
  db: Postgres,
  subjects: ReadonlyArray<{ scope: SignInThrottleScope; subjectHash: string }>,
): Promise<number> {
  if (!subjects.length) return 0;
  const result = await db.pool.query<{ seconds: number | null }>(
    `select ceil(extract(epoch from max(locked_until)-now()))::int seconds
       from sign_in_throttle
      where (scope,subject_hash) in (select * from unnest($1::text[],$2::text[]))
        and locked_until > now()`,
    [subjects.map((s) => s.scope), subjects.map((s) => s.subjectHash)],
  );
  return Math.max(0, Number(result.rows[0]?.seconds ?? 0));
}

/** Records one failed attempt for a subject, extending its lockout. */
export async function recordSignInFailure(
  db: Postgres,
  scope: SignInThrottleScope,
  subjectHash: string,
): Promise<void> {
  const policy = SIGN_IN_THROTTLE_POLICIES[scope];
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into sign_in_throttle(scope,subject_hash,failure_count,last_failure_at)
       values($1,$2,0,'epoch') on conflict do nothing`,
      [scope, subjectHash],
    );
    const current = await client.query<{
      failure_count: number;
      last_failure_at: Date;
      now: Date;
    }>(
      `select failure_count,last_failure_at,now() now from sign_in_throttle
        where scope=$1 and subject_hash=$2 for update`,
      [scope, subjectHash],
    );
    const row = current.rows[0]!;
    const next = nextSignInThrottleState(
      row.failure_count
        ? {
            failureCount: row.failure_count,
            lastFailureAt: row.last_failure_at,
          }
        : null,
      row.now,
      policy,
    );
    await client.query(
      `update sign_in_throttle
          set failure_count=$3,last_failure_at=$4,locked_until=$5
        where scope=$1 and subject_hash=$2`,
      [scope, subjectHash, next.failureCount, row.now, next.lockedUntil],
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Forgets the failures of a subject after a successful sign-in. */
export async function clearSignInFailures(
  db: Postgres,
  scope: SignInThrottleScope,
  subjectHash: string,
): Promise<void> {
  await db.pool.query(
    "delete from sign_in_throttle where scope=$1 and subject_hash=$2",
    [scope, subjectHash],
  );
}

export type AuthenticationMethod = "PASSWORD" | "OIDC" | "TOKEN_EXCHANGE";
export type AuthenticationOutcome =
  "SUCCEEDED" | "FAILED" | "THROTTLED" | "REJECTED";

/** Appends one sign-in attempt to the authentication audit trail. */
export async function recordAuthenticationEvent(
  db: Postgres,
  event: {
    method: AuthenticationMethod;
    outcome: AuthenticationOutcome;
    reason?: string | null;
    userId?: string | null;
    accountHash?: string | null;
    webSessionId?: string | null;
    remoteAddress?: string | null;
    userAgent?: string | null;
  },
): Promise<void> {
  await db.pool.query(
    `insert into authentication_events(
       method,outcome,reason,user_id,account_hash,web_session_id,remote_address,user_agent
     ) values($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      event.method,
      event.outcome,
      event.reason ?? null,
      event.userId ?? null,
      event.accountHash ?? null,
      event.webSessionId ?? null,
      event.remoteAddress ?? null,
      event.userAgent?.slice(0, 512) ?? null,
    ],
  );
}

/** Stores an OIDC authorization request until its callback or expiry. */
export async function createOidcSignInRequest(
  db: Postgres,
  input: {
    stateHash: string;
    browserBindingHash: string;
    nonce: string;
    codeVerifier: string;
    ttlSeconds: number;
  },
): Promise<void> {
  await db.pool.query(
    "delete from oidc_sign_in_requests where expires_at < now() - interval '1 day'",
  );
  await db.pool.query(
    `insert into oidc_sign_in_requests(
       state_hash,browser_binding_hash,nonce,code_verifier,expires_at
     ) values($1,$2,$3,$4,now()+make_interval(secs => $5))`,
    [
      input.stateHash,
      input.browserBindingHash,
      input.nonce,
      input.codeVerifier,
      input.ttlSeconds,
    ],
  );
}

/**
 * Consumes an OIDC authorization request exactly once. Returns null when the
 * state is unknown, already used or expired. The verifier and nonce are
 * erased from the row as it is consumed.
 */
export async function consumeOidcSignInRequest(
  db: Postgres,
  stateHash: string,
): Promise<{
  browserBindingHash: string;
  nonce: string;
  codeVerifier: string;
} | null> {
  const result = await db.pool.query<{
    browser_binding_hash: string;
    nonce: string;
    code_verifier: string;
  }>(
    `with consumed as (
       select state_hash,browser_binding_hash,nonce,code_verifier
         from oidc_sign_in_requests
        where state_hash=$1 and consumed_at is null and expires_at > now()
        for update
     )
     update oidc_sign_in_requests r
        set consumed_at=now(),nonce='',code_verifier=''
       from consumed c
      where r.state_hash=c.state_hash
      returning c.browser_binding_hash,c.nonce,c.code_verifier`,
    [stateHash],
  );
  const row = result.rows[0];
  return row
    ? {
        browserBindingHash: row.browser_binding_hash,
        nonce: row.nonce,
        codeVerifier: row.code_verifier,
      }
    : null;
}

/** The user bound to an identity provider subject, if any. */
export async function findUserByIdentity(
  db: Postgres,
  issuer: string,
  subject: string,
): Promise<string | null> {
  const result = await db.pool.query<{ user_id: string }>(
    `update user_identity_links set last_sign_in_at=now()
      where issuer=$1 and subject=$2 returning user_id`,
    [issuer, subject],
  );
  return result.rows[0]?.user_id ?? null;
}

/**
 * Binds an identity provider subject to an existing user. A subject already
 * bound to another user is never moved; the existing binding wins.
 */
export async function linkUserIdentity(
  db: Postgres,
  input: { issuer: string; subject: string; userId: string },
): Promise<{ userId: string; created: boolean }> {
  const inserted = await db.pool.query<{ user_id: string }>(
    `insert into user_identity_links(issuer,subject,user_id,last_sign_in_at)
     values($1,$2,$3,now())
     on conflict(issuer,subject) do nothing
     returning user_id`,
    [input.issuer, input.subject, input.userId],
  );
  if (inserted.rows[0])
    return { userId: inserted.rows[0].user_id, created: true };
  const existing = await db.pool.query<{ user_id: string }>(
    "select user_id from user_identity_links where issuer=$1 and subject=$2",
    [input.issuer, input.subject],
  );
  return { userId: existing.rows[0]!.user_id, created: false };
}

/** The user id for an e-mail address, case-insensitively. */
export async function findUserIdByEmail(
  db: Postgres,
  email: string,
): Promise<string | null> {
  const result = await db.pool.query<{ id: string }>(
    "select id from users where lower(email)=$1 order by created_at limit 1",
    [email.normalize("NFKC").trim().toLowerCase()],
  );
  return result.rows[0]?.id ?? null;
}
