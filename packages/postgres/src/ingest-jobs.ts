import { randomUUID } from "node:crypto";
import type { Postgres } from "./index.js";
import {
  withPostgresTransaction,
  type PostgresQueryable,
} from "./transactions.js";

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

/**
 * Files whose reading improved in version `before` of the extractor, which
 * reads them again once by itself, and the scans that the earlier reader of
 * images read. A PDF with its text reads as it did.
 */
export const OUTDATED_READINGS = {
  extractors: [
    "deterministic-text",
    "deterministic-html",
    "python-docx",
    "python-pptx",
    "stdlib-xlsx",
  ],
  before: "0.3.3",
  scans: { extractor: "tesseract-ocr", version: "local-cli" },
} as const;

/**
 * Asks for another reading of uploaded files that an earlier version read.
 * Only of those whose approved document still has the text that reading gave:
 * one that somebody edited or removed stays as it is. Each file is asked for
 * once. The new text, when there is one, waits for a review like any other.
 */
export async function requestOutdatedReadings(
  db: Postgres,
  limit: number,
): Promise<number> {
  return withPostgresTransaction(db, async (client) => {
    await client.query(
      "select pg_advisory_xact_lock(hashtext('akp:outdated-readings'))",
    );
    const found = await client.query<{
      space_id: string;
      vault_id: string;
      source_uri: string;
      payload: Record<string, unknown>;
      created_by: string | null;
    }>(
      `with last_reading as materialized (
         select distinct on (a.source_id) a.source_id,a.extractor,
                a.extractor_version
           from source_artifacts a
          where a.kind='document-artifact'
          order by a.source_id,a.created_at desc,a.id desc
       ), outdated as materialized (
         select s.id,s.vault_id,s.sha256
           from last_reading r join sources s on s.id=r.source_id
          where s.status='ACTIVE'
            and (r.extractor=$4 and r.extractor_version=$5
                 or r.extractor=any($1::text[])
                and case when r.extractor_version ~ '^[0-9]+([.][0-9]+)*$'
                         then string_to_array(r.extractor_version,'.')::int[]
                            < string_to_array($2,'.')::int[] end)
       ), jobs as materialized (
         select j.id,j.stage_outputs->>'sourceId' source_id,
                j.stage_outputs->>'reviewId' review_id
           from ingest_jobs j
          where j.vault_id in (select vault_id from outdated)
            and j.stage_outputs ? 'sourceId'
       ), last_job as (
         select distinct on (o.id) o.id outdated_id,o.sha256,j.*,jobs.review_id
           from outdated o
           join jobs on jobs.source_id=o.id::text
           join ingest_jobs j on j.id=jobs.id
          order by o.id,j.created_at desc
       )
       select l.space_id,l.vault_id,l.source_uri,l.payload,l.created_by
         from last_job l
        where l.payload ? 'upload'
          and l.state in ('REVIEW_REQUIRED','COMPLETED','FAILED','CANCELLED',
                          'QUARANTINED','NO_MATERIAL')
          and not exists (
            select 1 from reviews r
             where r.id::text=l.review_id
               and r.status in ('PENDING','PUBLISHING'))
          and not exists (
            select 1 from ingest_jobs again
             where again.vault_id=l.vault_id
               and again.payload->'upload'->>'sha256'
                   =l.payload->'upload'->>'sha256'
               and (again.payload->>'readAgainFor'=$2
                    or again.state in ('RECEIVED','HASHED','STORED')))
          and exists (
            select 1 from knowledge_documents d
              join compilation_plans p on p.source_id=l.outdated_id
              cross join lateral
                jsonb_array_elements(p.plan->'proposedChanges') change
             where d.vault_id=l.vault_id
               and d.frontmatter->>'source_sha256'=l.sha256
               and d.lifecycle in ('ACTIVE','DISPUTED')
               and btrim(d.body_cache,E' \\n')<>''
               and position(btrim(d.body_cache,E' \\n')
                            in change->>'content')>0)
        order by l.created_at,l.id
        limit $3`,
      [
        OUTDATED_READINGS.extractors,
        OUTDATED_READINGS.before,
        limit,
        OUTDATED_READINGS.scans.extractor,
        OUTDATED_READINGS.scans.version,
      ],
    );
    for (const row of found.rows) {
      const id = randomUUID();
      const payloadJson = JSON.stringify({
        ...row.payload,
        readAgain: true,
        readAgainFor: OUTDATED_READINGS.before,
      });
      await insertReceivedIngestJob(client, {
        id,
        spaceId: row.space_id,
        vaultId: row.vault_id,
        sourceUri: row.source_uri,
        payloadJson,
        createdBy: row.created_by,
      });
      await insertIngestJobSubmittedEvent(client, { jobId: id, payloadJson });
    }
    return found.rows.length;
  });
}

/**
 * Whether the reading before this one gave the very same Markdown. With none
 * before, the same version of the extractor read it and took its place.
 */
export async function readTheSameBefore(
  db: Postgres,
  input: { sourceId: string; artifactId: string },
): Promise<boolean> {
  const found = await db.pool.query<{ same: boolean }>(
    `select a.source_markdown_hash=before.source_markdown_hash same
       from source_artifacts a
       cross join lateral (
         select b.source_markdown_hash from source_artifacts b
          where b.source_id=a.source_id and b.kind=a.kind and b.id<>a.id
          order by b.created_at desc,b.id desc limit 1) before
      where a.id=$1 and a.source_id=$2`,
    [input.artifactId, input.sourceId],
  );
  return found.rows[0]?.same ?? true;
}
