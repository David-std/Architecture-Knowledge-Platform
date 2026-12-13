import type { Postgres, PostgresPoolClient } from "./index.js";

/** A connection or transaction client that repository functions query. */
export type PostgresQueryable = Pick<PostgresPoolClient, "query">;

export interface PostgresTransactionOptions {
  /**
   * Swallow a failed rollback so the operation's own error surfaces. By
   * default a failed rollback replaces it.
   */
  ignoreRollbackFailure?: boolean;
}

/**
 * Runs `operation` in one transaction on a dedicated pool client: commits
 * when it resolves, rolls back and rethrows when it throws, and always
 * releases the client.
 */
export async function withPostgresTransaction<T>(
  db: Postgres,
  operation: (client: PostgresPoolClient) => Promise<T>,
  options: PostgresTransactionOptions = {},
): Promise<T> {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const value = await operation(client);
    await client.query("commit");
    return value;
  } catch (error) {
    if (options.ignoreRollbackFailure) {
      await client.query("rollback").catch(() => undefined);
    } else {
      await client.query("rollback");
    }
    throw error;
  } finally {
    client.release();
  }
}
