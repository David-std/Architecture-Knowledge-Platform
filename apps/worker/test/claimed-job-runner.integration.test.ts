import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  Postgres,
  RepositoryBusyError,
  RepositoryMaintenanceInProgressError,
  claimNextIngestJob,
  retryIngestJob,
  withManagedRepositoryDraftLock,
  withManagedRepositoryMaintenanceLock,
} from "@akp/postgres";
import {
  WorkerHaltError,
  createClaimedJobRunner,
} from "../src/claimed-job-runner.js";

const databaseUrl = process.env.DATABASE_URL;

async function seedIngestJob(
  db: Postgres,
  options: { attempts?: number; maxAttempts?: number } = {},
): Promise<string> {
  const jobId = randomUUID();
  const space = await db.pool.query<{ id: string }>(
    "select id from spaces order by created_at limit 1",
  );
  const spaceId = space.rows[0]?.id;
  if (!spaceId) throw new Error("expected an integration-test space");
  await db.pool.query(
    `
    insert into ingest_jobs(
      id,space_id,source_uri,state,payload,next_attempt_at,attempts,max_attempts
    ) values($1,$2,$3,'PLANNED',$4::jsonb,now(),$5,$6)
    `,
    [
      jobId,
      spaceId,
      `claimed-job-runner://${jobId}`,
      JSON.stringify({ integrationTest: true }),
      options.attempts ?? 0,
      options.maxAttempts ?? 5,
    ],
  );
  return jobId;
}

async function claim(db: Postgres, workerId: string, jobId: string) {
  const job = await claimNextIngestJob(db, workerId, 60);
  expect(job?.id).toBe(jobId);
  return job as Record<string, unknown>;
}

async function jobRow(db: Postgres, jobId: string) {
  const row = await db.pool.query(
    "select state,attempts,lease_owner,lease_expires_at,error,version from ingest_jobs where id=$1",
    [jobId],
  );
  return row.rows[0] as Record<string, unknown>;
}

describe("claimed ingest job liveness", () => {
  it.skipIf(!databaseUrl)(
    "fails a stage that never resolves with STAGE_TIMEOUT and releases its lease",
    async () => {
      const db = new Postgres(databaseUrl!);
      const workerId = `stage-timeout-${randomUUID()}`;
      try {
        const jobId = await seedIngestJob(db);
        const job = await claim(db, workerId, jobId);
        let aborted = false;
        const run = createClaimedJobRunner({
          db,
          workerId,
          leaseSeconds: 60,
          heartbeatIntervalMs: 50,
          stageTimeoutMs: () => 500,
          processJob: (_job, signal) =>
            new Promise<void>(() => {
              signal.addEventListener("abort", () => {
                aborted = true;
              });
            }),
        });

        const started = Date.now();
        await run(job);
        expect(Date.now() - started).toBeLessThan(10_000);
        expect(aborted).toBe(true);

        const row = await jobRow(db, jobId);
        expect(row).toMatchObject({
          state: "PLANNED",
          attempts: 1,
          lease_owner: null,
          lease_expires_at: null,
          error: { code: "STAGE_TIMEOUT" },
        });
        const events = await db.pool.query(
          "select event_type,payload from ingest_job_events where job_id=$1",
          [jobId],
        );
        expect(events.rows).toEqual([
          expect.objectContaining({
            event_type: "FAILURE",
            payload: expect.objectContaining({
              code: "STAGE_TIMEOUT",
              attempts: 1,
            }),
          }),
        ]);
        await db.pool.query("delete from ingest_jobs where id=$1", [jobId]);
      } finally {
        await db.close();
      }
    },
  );

  it.skipIf(!databaseUrl)(
    "fails the job for good when its last attempt times out",
    async () => {
      const db = new Postgres(databaseUrl!);
      const workerId = `stage-timeout-final-${randomUUID()}`;
      try {
        const jobId = await seedIngestJob(db, { attempts: 1, maxAttempts: 2 });
        const job = await claim(db, workerId, jobId);
        const terminal: string[] = [];
        await createClaimedJobRunner({
          db,
          workerId,
          stageTimeoutMs: () => 200,
          processJob: () => new Promise<void>(() => undefined),
          onTerminalFailure: async (failed) => {
            terminal.push(String(failed.id));
          },
        })(job);
        expect(await jobRow(db, jobId)).toMatchObject({
          state: "FAILED",
          attempts: 2,
          lease_owner: null,
          error: { code: "STAGE_TIMEOUT" },
        });
        expect(terminal).toEqual([jobId]);
        await db.pool.query("delete from ingest_jobs where id=$1", [jobId]);
      } finally {
        await db.close();
      }
    },
  );

  it.skipIf(!databaseUrl)(
    "gives up on a job that keeps stopping the worker",
    async () => {
      const db = new Postgres(databaseUrl!);
      const workerId = `stopped-worker-${randomUUID()}`;
      try {
        const jobId = await seedIngestJob(db, { maxAttempts: 2 });
        const terminal: string[] = [];
        let runs = 0;
        const run = createClaimedJobRunner({
          db,
          workerId,
          stageTimeoutMs: () => 5_000,
          processJob: async () => {
            runs += 1;
          },
          onTerminalFailure: async (failed) => {
            terminal.push(String(failed.id));
          },
        });
        // Two workers take it and stop without a word.
        for (const attempts of [0, 1]) {
          const job = await claim(db, `gone-${attempts}`, jobId);
          expect(job.attempts).toBe(attempts);
          await db.pool.query(
            "update ingest_jobs set lease_expires_at=now()-interval '1 second' where id=$1",
            [jobId],
          );
        }
        await run(await claim(db, workerId, jobId));
        expect(runs).toBe(0);
        expect(await jobRow(db, jobId)).toMatchObject({
          state: "FAILED",
          attempts: 2,
          lease_owner: null,
          error: { code: "WORKER_STOPPED" },
        });
        expect(terminal).toEqual([jobId]);
        await db.pool.query("delete from ingest_jobs where id=$1", [jobId]);
      } finally {
        await db.close();
      }
    },
  );

  it.skipIf(!databaseUrl)(
    "defers a draft that meets repository maintenance without spending an attempt",
    async () => {
      const db = new Postgres(databaseUrl!);
      const workerId = `maintenance-defer-${randomUUID()}`;
      const repositoryKey = `liveness-test-${randomUUID()}`;
      try {
        const jobId = await seedIngestJob(db);
        const job = await claim(db, workerId, jobId);
        const run = createClaimedJobRunner({
          db,
          workerId,
          stageTimeoutMs: () => 5_000,
          processJob: () =>
            withManagedRepositoryDraftLock(db, repositoryKey, async () => {
              throw new Error("UNREACHABLE_DURING_MAINTENANCE");
            }),
        });
        await withManagedRepositoryMaintenanceLock(
          db,
          repositoryKey,
          `maintenance:${randomUUID()}`,
          async () => {
            await run(job);
          },
        );
        expect(await jobRow(db, jobId)).toMatchObject({
          state: "PLANNED",
          attempts: 0,
          lease_owner: null,
          error: { code: "REPOSITORY_MAINTENANCE_IN_PROGRESS" },
        });
        await db.pool.query("delete from ingest_jobs where id=$1", [jobId]);
      } finally {
        await db.close();
      }
    },
  );

  it.skipIf(!databaseUrl)(
    "halts the worker on a damaged managed repository and keeps the job's attempts",
    async () => {
      const db = new Postgres(databaseUrl!);
      const workerId = `damaged-repository-${randomUUID()}`;
      try {
        const jobId = await seedIngestJob(db);
        const job = await claim(db, workerId, jobId);
        const damaged = Object.assign(new Error("MANAGED_REPOSITORY_DAMAGED"), {
          code: "MANAGED_REPOSITORY_DAMAGED",
        });
        await expect(
          createClaimedJobRunner({
            db,
            workerId,
            stageTimeoutMs: () => 5_000,
            processJob: async () => {
              throw damaged;
            },
          })(job),
        ).rejects.toBeInstanceOf(WorkerHaltError);
        expect(await jobRow(db, jobId)).toMatchObject({
          state: "PLANNED",
          attempts: 0,
          lease_owner: null,
          error: { code: "MANAGED_REPOSITORY_DAMAGED" },
        });
        await db.pool.query("delete from ingest_jobs where id=$1", [jobId]);
      } finally {
        await db.close();
      }
    },
  );

  it.skipIf(!databaseUrl)(
    "refuses maintenance while a draft operation or a publication holds the repository",
    async () => {
      const db = new Postgres(databaseUrl!);
      const repositoryKey = `liveness-test-${randomUUID()}`;
      const maintain = () =>
        withManagedRepositoryMaintenanceLock(
          db,
          repositoryKey,
          `maintenance:${randomUUID()}`,
          async () => "MAINTAINED",
        );
      try {
        // Draft operations share the lock with each other.
        await withManagedRepositoryDraftLock(db, repositoryKey, async () => {
          await withManagedRepositoryDraftLock(
            db,
            repositoryKey,
            async () => undefined,
          );
          await expect(maintain()).rejects.toMatchObject({
            code: "REPOSITORY_BUSY_DRAFTS",
          });
        });

        await db.pool.query(
          "insert into repository_publication_locks(repository_key,owner,expires_at) values($1,'approve:test',now()+interval '1 minute')",
          [repositoryKey],
        );
        const busy = await maintain().catch((error: unknown) => error);
        expect(busy).toBeInstanceOf(RepositoryBusyError);
        expect((busy as RepositoryBusyError).code).toBe(
          "REPOSITORY_BUSY_PUBLICATION",
        );
        await db.pool.query(
          "delete from repository_publication_locks where repository_key=$1",
          [repositoryKey],
        );

        await expect(maintain()).resolves.toBe("MAINTAINED");
        // Maintenance released both locks.
        const locks = await db.pool.query(
          "select 1 from repository_publication_locks where repository_key=$1",
          [repositoryKey],
        );
        expect(locks.rowCount).toBe(0);
        await expect(
          withManagedRepositoryDraftLock(db, repositoryKey, async () => "ok"),
        ).resolves.toBe("ok");

        // A waiting draft operation gives up when maintenance outlasts it.
        await withManagedRepositoryMaintenanceLock(
          db,
          repositoryKey,
          `maintenance:${randomUUID()}`,
          async () => {
            await expect(
              withManagedRepositoryDraftLock(
                db,
                repositoryKey,
                async () => "ok",
                { waitMs: 200 },
              ),
            ).rejects.toBeInstanceOf(RepositoryMaintenanceInProgressError);
          },
        );
      } finally {
        await db.close();
      }
    },
  );

  it.skipIf(!databaseUrl)(
    "gives a job that is asked for again all its attempts",
    async () => {
      const db = new Postgres(databaseUrl!);
      const vaultId = randomUUID();
      try {
        const jobId = await seedIngestJob(db, { attempts: 5 });
        await db.pool.query(
          `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,vault_key,local_path)
           select $1,space_id,$2,'Retry',true,'rev-1',$2,$2 from ingest_jobs where id=$3`,
          [vaultId, `retry-${vaultId}`, jobId],
        );
        const { rows } = await db.pool.query<{ space_id: string }>(
          "update ingest_jobs set state='FAILED',vault_id=$2 where id=$1 returning space_id",
          [jobId, vaultId],
        );
        expect(
          await retryIngestJob(db, {
            jobId,
            spaceIds: [rows[0]!.space_id],
            vaultIds: [vaultId],
          }),
        ).toMatchObject({ state: "RECEIVED" });
        // One more failure must not end it again.
        expect(await jobRow(db, jobId)).toMatchObject({ attempts: 0 });
      } finally {
        await db.pool.query("delete from ingest_jobs where vault_id=$1", [
          vaultId,
        ]);
        await db.pool.query("delete from vaults where id=$1", [vaultId]);
        await db.pool.end();
      }
    },
  );
});
