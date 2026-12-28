import type { Postgres } from "./index.js";
import type { PostgresQueryable } from "./transactions.js";

/** Records a received ingest job. */
export async function insertReceivedIngestJob(
  client: PostgresQueryable,
  input: {
    id: string;
    spaceId: string;
    vaultId: string;
    sourceUri: string;
    payloadJson: string;
    createdBy: string | null;
  },
): Promise<void> {
  await client.query(
    `
      insert into ingest_jobs(id, space_id, vault_id, source_uri, state, payload, created_by)
      values ($1, $2, $3, $4, 'RECEIVED', $5::jsonb, $6)
      `,
    [
      input.id,
      input.spaceId,
      input.vaultId,
      input.sourceUri,
      input.payloadJson,
      input.createdBy,
    ],
  );
}

/**
 * The latest job of a base for this very source that has not ended badly, so
 * the same file is not read and proposed again.
 */
export async function findStandingIngestJob(
  db: PostgresQueryable,
  input: { vaultId: string; sourceUri: string },
): Promise<{ id: string; state: string } | null> {
  const found = await db.query(
    `
      select id, state from ingest_jobs
       where vault_id = $1 and source_uri = $2
         and state not in ('FAILED', 'CANCELLED', 'QUARANTINED')
       order by created_at desc
       limit 1
      `,
    [input.vaultId, input.sourceUri],
  );
  const row = found.rows[0] as { id: string; state: string } | undefined;
  return row ? { id: String(row.id), state: String(row.state) } : null;
}

/** The job that last read a source, with what stands in the way of another. */
export async function readLastIngestJobOfSource(
  db: Postgres,
  input: {
    sourceId: string;
    spaceIds: readonly string[];
    vaultIds: readonly string[];
  },
): Promise<{
  space_id: string;
  vault_id: string;
  source_uri: string;
  payload: Record<string, unknown>;
  /** Its text is being read, or waits for someone's decision. */
  standing: "READING" | "PROPOSED" | null;
} | null> {
  const found = await db.pool.query(
    `select j.space_id,j.vault_id,j.source_uri,j.payload,
            case
              when j.state not in ('REVIEW_REQUIRED','COMPLETED','FAILED',
                                   'CANCELLED','QUARANTINED','NO_MATERIAL') then 'READING'
              when j.state='REVIEW_REQUIRED' and exists (
                select 1 from reviews r
                 where r.id::text=j.stage_outputs->>'reviewId'
                   and r.status in ('PENDING','PUBLISHING')) then 'PROPOSED'
            end standing
       from sources s
       join ingest_jobs j
         on j.vault_id=s.vault_id
        and (j.stage_outputs->>'sourceId'=s.id::text
             or j.payload->>'expectedSha256'=s.sha256)
      where s.id=$1 and s.space_id=any($2::uuid[]) and s.vault_id=any($3::uuid[])
        and s.status='ACTIVE'
      order by j.created_at desc
      limit 1`,
    [input.sourceId, input.spaceIds, input.vaultIds],
  );
  return found.rows[0] ?? null;
}

/** Records the submission event of a received ingest job. */
export async function insertIngestJobSubmittedEvent(
  client: PostgresQueryable,
  input: { jobId: string; payloadJson: string },
): Promise<void> {
  await client.query(
    "insert into ingest_job_events(job_id,state,event_type,payload) values ($1,'RECEIVED','SUBMITTED',$2::jsonb)",
    [input.jobId, input.payloadJson],
  );
}

/** One ingest job within the given spaces and vaults. */
export async function readIngestJob(
  db: Postgres,
  input: {
    jobId: string;
    spaceIds: readonly string[];
    vaultIds: readonly string[];
  },
): Promise<Record<string, unknown> | undefined> {
  const result = await db.pool.query<Record<string, unknown>>(
    `
      select id, space_id, state, result, error, attempts, max_attempts, stage_outputs,
             lease_owner, lease_expires_at, heartbeat_at, cancelled_at, created_at, updated_at
        from ingest_jobs
       where id = $1 and space_id=any($2::uuid[]) and vault_id=any($3::uuid[])
      `,
    [input.jobId, input.spaceIds, input.vaultIds],
  );
  return result.rows[0];
}

/** The events of an ingest job, oldest first. */
export async function listIngestJobEvents(
  db: Postgres,
  jobId: string,
): Promise<Record<string, unknown>[]> {
  const events = await db.pool.query<Record<string, unknown>>(
    "select state,event_type,payload,created_at from ingest_job_events where job_id=$1 order by id",
    [jobId],
  );
  return events.rows;
}

/** The latest ingest jobs of the given spaces and vaults. */
export async function listIngestJobs(
  db: Postgres,
  input: { spaceIds: readonly string[]; vaultIds: readonly string[] },
): Promise<Record<string, unknown>[]> {
  const result = await db.pool.query<Record<string, unknown>>(
    `
        select id, state, attempts, max_attempts, created_at, updated_at
          from ingest_jobs
         where space_id=any($1::uuid[]) and vault_id=any($2::uuid[])
         order by created_at desc limit 5000
        `,
    [input.spaceIds, input.vaultIds],
  );
  return result.rows;
}

/** The state and scope of an ingest job after a cancel or retry. */
export interface IngestJobTransitionRow {
  id: string;
  state: string;
  space_id: string;
  vault_id: string;
}

/** Cancels an unfinished ingest job; undefined when it cannot be cancelled. */
export async function cancelIngestJob(
  db: Postgres,
  input: {
    jobId: string;
    spaceIds: readonly string[];
    vaultIds: readonly string[];
  },
): Promise<IngestJobTransitionRow | undefined> {
  const result = await db.pool.query<IngestJobTransitionRow>(
    `
        update ingest_jobs set state='CANCELLED', cancelled_at=now(), lease_owner=null,
               lease_expires_at=null, updated_at=now()
         where id=$1 and space_id=any($2::uuid[])
           and vault_id=any($3::uuid[])
           and state not in ('COMPLETED','CANCELLED','MERGED')
         returning id,state,space_id,vault_id
        `,
    [input.jobId, input.spaceIds, input.vaultIds],
  );
  return result.rows[0];
}

/** Requeues a failed, quarantined or cancelled ingest job. */
export async function retryIngestJob(
  db: Postgres,
  input: {
    jobId: string;
    spaceIds: readonly string[];
    vaultIds: readonly string[];
  },
): Promise<IngestJobTransitionRow | undefined> {
  const result = await db.pool.query<IngestJobTransitionRow>(
    `
        update ingest_jobs set state='RECEIVED', error=null, attempts=0, next_attempt_at=now(),
               cancelled_at=null, lease_owner=null, lease_expires_at=null, updated_at=now()
         where id=$1 and space_id=any($2::uuid[])
           and vault_id=any($3::uuid[])
           and state in ('FAILED','QUARANTINED','CANCELLED')
         returning id,state,space_id,vault_id
        `,
    [input.jobId, input.spaceIds, input.vaultIds],
  );
  return result.rows[0];
}
