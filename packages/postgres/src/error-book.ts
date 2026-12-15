import type { Postgres } from "./index.js";

/**
 * Records an error-book entry in an enabled vault of the space; undefined
 * when no such vault exists.
 */
export async function createErrorBookEntry(
  db: Postgres,
  input: {
    spaceId: string;
    vaultId: string;
    errorType: string;
    rootCause: string | null;
    correction: string | null;
    metadataJson: string;
  },
): Promise<Record<string, unknown> | undefined> {
  const result = await db.pool.query<Record<string, unknown>>(
    `
        insert into error_book(space_id,vault_id,error_type,root_cause,correction,metadata)
        select $1,$2,$3,$4,$5,$6::jsonb
          from vaults where id=$2 and space_id=$1 and enabled=true
        returning *
        `,
    [
      input.spaceId,
      input.vaultId,
      input.errorType,
      input.rootCause,
      input.correction,
      input.metadataJson,
    ],
  );
  return result.rows[0];
}

/** An error-book entry within the given spaces. */
export async function readErrorBookEntry(
  db: Postgres,
  input: { id: string; spaceIds: readonly string[] },
): Promise<Record<string, unknown> | undefined> {
  const result = await db.pool.query<Record<string, unknown>>(
    "select * from error_book where id=$1 and space_id=any($2::uuid[])",
    [input.id, input.spaceIds],
  );
  return result.rows[0];
}

/** Creates or reactivates the evaluation case that guards an error. */
export async function upsertErrorBookRegressionCase(
  db: Postgres,
  input: {
    caseId: string;
    spaceId: unknown;
    vaultId: unknown;
    category: string;
    query: string;
    expectedJson: string;
    critical: boolean;
  },
): Promise<void> {
  await db.pool.query(
    `
        insert into eval_cases(id,space_id,vault_id,category,query,expected,critical,active)
        values($1,$2,$3,$4,$5,$6::jsonb,$7,true)
        on conflict(id) do update set
          category=excluded.category,query=excluded.query,expected=excluded.expected,
          critical=excluded.critical,active=true
        `,
    [
      input.caseId,
      input.spaceId,
      input.vaultId,
      input.category,
      input.query,
      input.expectedJson,
      input.critical,
    ],
  );
}

/** Points an error-book entry at its regression case. */
export async function setErrorBookRegressionReference(
  db: Postgres,
  input: { id: string; caseId: string },
): Promise<void> {
  await db.pool.query(
    "update error_book set regression_reference=$2 where id=$1",
    [input.id, input.caseId],
  );
}

/** Marks an error-book entry resolved; undefined when it is not in scope. */
export async function resolveErrorBookEntry(
  db: Postgres,
  input: {
    id: string;
    spaceId: unknown;
    verificationResult: string;
    vaultId: unknown;
  },
): Promise<Record<string, unknown> | undefined> {
  const result = await db.pool.query<Record<string, unknown>>(
    `
        update error_book set status='RESOLVED',verification_result=$3,resolved_at=now()
         where id=$1 and space_id=$2 and vault_id=$4 returning *
        `,
    [input.id, input.spaceId, input.verificationResult, input.vaultId],
  );
  return result.rows[0];
}
