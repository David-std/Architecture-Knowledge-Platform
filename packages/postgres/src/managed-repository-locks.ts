import type { Postgres, PostgresPoolClient } from "./index.js";
import {
  acquireRepositoryPublicationLock,
  releaseRepositoryPublicationLock,
  renewRepositoryPublicationLock,
} from "./review-records.js";

/**
 * Draft operations (creating, writing and removing draft branches and their
 * linked worktrees) take a shared session advisory lock on the managed
 * repository; maintenance takes it exclusively. Draft operations therefore
 * run concurrently with each other and never with maintenance. A lock held by
 * a process that dies is released with its database session.
 */
const LOCK_KEY_SQL = "hashtextextended('akp:managed-repository:' || $1, 0)";

/** Thrown when a draft operation meets running repository maintenance. */
export class RepositoryMaintenanceInProgressError extends Error {
  readonly code = "REPOSITORY_MAINTENANCE_IN_PROGRESS";

  constructor() {
    super("REPOSITORY_MAINTENANCE_IN_PROGRESS");
    this.name = "RepositoryMaintenanceInProgressError";
  }
}

/** Thrown when maintenance cannot start because the repository is in use. */
export class RepositoryBusyError extends Error {
  readonly code: "REPOSITORY_BUSY_DRAFTS" | "REPOSITORY_BUSY_PUBLICATION";

  constructor(code: "REPOSITORY_BUSY_DRAFTS" | "REPOSITORY_BUSY_PUBLICATION") {
    super(code);
    this.name = "RepositoryBusyError";
    this.code = code;
  }
}

async function releaseSessionLock(
  client: PostgresPoolClient,
  repositoryKey: string,
  mode: "shared" | "exclusive",
): Promise<void> {
  const unlock =
    mode === "shared" ? "pg_advisory_unlock_shared" : "pg_advisory_unlock";
  try {
    await client.query(`select ${unlock}(${LOCK_KEY_SQL})`, [repositoryKey]);
    client.release();
  } catch (error) {
    // Destroy the session rather than return a connection that may still
    // hold the advisory lock to the pool.
    client.release(error instanceof Error ? error : true);
  }
}

/**
 * Run a draft operation on the managed repository. With `waitMs` 0 the call
 * fails immediately while maintenance runs; otherwise it waits up to `waitMs`.
 */
export async function withManagedRepositoryDraftLock<T>(
  db: Postgres,
  repositoryKey: string,
  operation: () => Promise<T>,
  options: { waitMs?: number } = {},
): Promise<T> {
  const waitMs = Math.max(0, Math.floor(options.waitMs ?? 0));
  const client = await db.pool.connect();
  let acquired = false;
  try {
    if (waitMs === 0) {
      const result = await client.query<{ locked: boolean }>(
        `select pg_try_advisory_lock_shared(${LOCK_KEY_SQL}) locked`,
        [repositoryKey],
      );
      acquired = result.rows[0]?.locked === true;
    } else {
      await client.query("begin");
      try {
        await client.query(`set local lock_timeout = ${waitMs}`);
        await client.query(`select pg_advisory_lock_shared(${LOCK_KEY_SQL})`, [
          repositoryKey,
        ]);
        acquired = true;
        await client.query("commit");
      } catch (error) {
        await client.query("rollback").catch(() => undefined);
        if ((error as { code?: string }).code !== "55P03") throw error;
      }
    }
  } catch (error) {
    client.release(error instanceof Error ? error : true);
    throw error;
  }
  if (!acquired) {
    client.release();
    throw new RepositoryMaintenanceInProgressError();
  }
  try {
    return await operation();
  } finally {
    await releaseSessionLock(client, repositoryKey, "shared");
  }
}

/**
 * Run repository maintenance while no draft operation, publication, rollback
 * or backup uses the managed repository. The publication lock is renewed
 * while maintenance runs; `signal` aborts when it is lost.
 */
export async function withManagedRepositoryMaintenanceLock<T>(
  db: Postgres,
  repositoryKey: string,
  owner: string,
  operation: (signal: AbortSignal) => Promise<T>,
  options: { renewIntervalMs?: number } = {},
): Promise<T> {
  const client = await db.pool.connect();
  let locked = false;
  try {
    const result = await client.query<{ locked: boolean }>(
      `select pg_try_advisory_lock(${LOCK_KEY_SQL}) locked`,
      [repositoryKey],
    );
    locked = result.rows[0]?.locked === true;
  } catch (error) {
    client.release(error instanceof Error ? error : true);
    throw error;
  }
  if (!locked) {
    client.release();
    throw new RepositoryBusyError("REPOSITORY_BUSY_DRAFTS");
  }
  try {
    if (!(await acquireRepositoryPublicationLock(db, repositoryKey, owner))) {
      throw new RepositoryBusyError("REPOSITORY_BUSY_PUBLICATION");
    }
    const controller = new AbortController();
    const renewal = setInterval(() => {
      void renewRepositoryPublicationLock(db, repositoryKey, owner)
        .then((renewed) => {
          if (!renewed) controller.abort(new Error("MAINTENANCE_LOCK_LOST"));
        })
        .catch(() => controller.abort(new Error("MAINTENANCE_LOCK_LOST")));
    }, options.renewIntervalMs ?? 60_000);
    renewal.unref();
    try {
      return await operation(controller.signal);
    } finally {
      clearInterval(renewal);
      await releaseRepositoryPublicationLock(db, repositoryKey, owner);
    }
  } finally {
    await releaseSessionLock(client, repositoryKey, "exclusive");
  }
}

/**
 * Draft branches that must survive maintenance: those of reviews that can
 * still be published or recovered, and those of ingest jobs still drafting,
 * validating or awaiting their review.
 */
export async function listRetainedDraftBranches(
  db: Postgres,
): Promise<Set<string>> {
  const result = await db.pool.query<{ branch_name: string | null }>(
    `
    select branch_name from reviews
     where status in ('PENDING','CHANGES_REQUESTED','PUBLISHING',
                      'PUBLICATION_RECOVERY_REQUIRED')
    union
    select 'draft/' || id::text from ingest_jobs
     where state in ('PLANNED','DRAFTED','VALIDATING','REVIEW_REQUIRED')
       and cancelled_at is null
    union
    select stage_outputs->'draft'->>'branchName' from ingest_jobs
     where state in ('PLANNED','DRAFTED','VALIDATING','REVIEW_REQUIRED')
       and cancelled_at is null
    `,
  );
  return new Set(
    result.rows
      .map((row) => row.branch_name)
      .filter((branch): branch is string => Boolean(branch)),
  );
}
