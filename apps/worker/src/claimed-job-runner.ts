import type { Postgres } from "@akp/postgres";
import { failureTrace, operationalErrorRecord } from "./operational-error.js";

/**
 * Upper bound for one execution of each ingest stage. Extraction and
 * compilation can legitimately take minutes on a large document, and a scanned
 * book of a thousand pages more than an hour; Git, hash
 * and state-only stages take seconds. A stage that exceeds its bound has
 * stopped making progress (for example a child process waiting on a lock)
 * and fails its attempt with STAGE_TIMEOUT.
 */
export const DEFAULT_INGEST_STAGE_TIMEOUTS_MS: Readonly<
  Record<string, number>
> = {
  RECEIVED: 15 * 60_000,
  HASHED: 5 * 60_000,
  STORED: 60_000,
  NORMALIZING: 3 * 60 * 60_000,
  ANALYZING: 30 * 60_000,
  PLANNED: 10 * 60_000,
  DRAFTED: 10 * 60_000,
  VALIDATING: 5 * 60_000,
};
const FALLBACK_STAGE_TIMEOUT_MS = 5 * 60_000;

/** The bound for a stage; `override` (AKP_INGEST_STAGE_TIMEOUT_MS) wins. */
export function ingestStageTimeoutMs(state: string, override?: number): number {
  return (
    override ??
    DEFAULT_INGEST_STAGE_TIMEOUTS_MS[state] ??
    FALLBACK_STAGE_TIMEOUT_MS
  );
}

export class StageTimeoutError extends Error {
  readonly code = "STAGE_TIMEOUT";

  constructor(
    readonly state: string,
    readonly timeoutMs: number,
  ) {
    super("STAGE_TIMEOUT");
    this.name = "StageTimeoutError";
  }
}

export class WorkerStoppedError extends Error {
  readonly code = "WORKER_STOPPED";

  constructor() {
    super("WORKER_STOPPED");
    this.name = "WorkerStoppedError";
  }
}

/**
 * The lease length a heartbeat may set, or null when it must not renew.
 * A lease is renewed only while the stage is within its timeout, and never
 * beyond the stage deadline plus a short grace: a worker whose stage hangs
 * past its bound stops holding the job even if its timer never fires.
 */
export function leaseRenewalSeconds(input: {
  nowMs: number;
  startedAtMs: number;
  timeoutMs: number;
  leaseSeconds: number;
  graceSeconds?: number;
}): number | null {
  const remainingMs = input.startedAtMs + input.timeoutMs - input.nowMs;
  if (remainingMs <= 0) return null;
  const grace = input.graceSeconds ?? 30;
  return Math.max(
    1,
    Math.min(input.leaseSeconds, Math.ceil(remainingMs / 1000) + grace),
  );
}

/**
 * Run one stage under a deadline. The heartbeat renews the lease only while
 * the stage is within its timeout. On expiry the signal aborts (killing Git
 * children and cancelling extractor requests that observe it) and the call
 * rejects with StageTimeoutError without waiting for the stage.
 */
export async function runStageWithDeadline<T>(input: {
  state: string;
  timeoutMs: number;
  leaseSeconds: number;
  heartbeatIntervalMs?: number;
  renewLease: (seconds: number) => Promise<void>;
  run: (signal: AbortSignal) => Promise<T>;
  now?: () => number;
}): Promise<T> {
  const now = input.now ?? Date.now;
  const startedAtMs = now();
  const controller = new AbortController();
  let renewalInFlight = false;
  const heartbeat = setInterval(
    () => {
      if (renewalInFlight) return;
      const seconds = leaseRenewalSeconds({
        nowMs: now(),
        startedAtMs,
        timeoutMs: input.timeoutMs,
        leaseSeconds: input.leaseSeconds,
      });
      if (seconds === null) return;
      renewalInFlight = true;
      void input
        .renewLease(seconds)
        .catch(() => undefined)
        .finally(() => {
          renewalInFlight = false;
        });
    },
    input.heartbeatIntervalMs ??
      Math.max(5_000, Math.floor((input.leaseSeconds * 1000) / 3)),
  );
  heartbeat.unref();
  let deadline: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => {
    deadline = setTimeout(() => {
      const error = new StageTimeoutError(input.state, input.timeoutMs);
      controller.abort(error);
      reject(error);
    }, input.timeoutMs);
  });
  const stage = input.run(controller.signal);
  // An abandoned stage may still settle later; its result is fenced out by
  // the job version and must not surface as an unhandled rejection.
  stage.catch(() => undefined);
  try {
    return await Promise.race([stage, expired]);
  } finally {
    clearTimeout(deadline);
    clearInterval(heartbeat);
  }
}

/**
 * Failures that say nothing about the job itself: the managed repository is
 * in maintenance, busy with a gc, or damaged. The job is released for a later
 * attempt without spending one of its max_attempts.
 */
const DEFERRED_FAILURE_CODES = new Set([
  "REPOSITORY_MAINTENANCE_IN_PROGRESS",
  "MANAGED_REPOSITORY_BUSY",
  "MANAGED_REPOSITORY_DAMAGED",
]);
/** Failures after which this worker must stop instead of claiming more jobs. */
const FATAL_FAILURE_CODES = new Set(["MANAGED_REPOSITORY_DAMAGED"]);
const DEFERRAL_SECONDS = 30;

export class WorkerHaltError extends Error {
  readonly code: string;

  constructor(code: string, cause: unknown) {
    super(code, { cause });
    this.name = "WorkerHaltError";
    this.code = code;
  }
}

export interface ClaimedJobRunnerOptions {
  db: Postgres;
  workerId: string;
  leaseSeconds?: number;
  heartbeatIntervalMs?: number;
  stageTimeoutMs: (state: string) => number;
  processJob: (
    job: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<void>;
  /** Runs after a terminal failure has been recorded (for draft cleanup). */
  onTerminalFailure?: (job: Record<string, unknown>) => Promise<void>;
}

export async function recordIngestFailure(
  db: Postgres,
  workerId: string,
  job: Record<string, unknown>,
  error: unknown,
): Promise<{ recorded: boolean; terminal: boolean; deferred: boolean }> {
  const safeError = operationalErrorRecord(error);
  console.error(
    JSON.stringify({
      level: "warn",
      event: "INGEST_JOB_FAILED",
      jobId: job.id,
      state: job.state,
      ...failureTrace(error),
    }),
  );
  const deferred = DEFERRED_FAILURE_CODES.has(safeError.code);
  const previousAttempts = Number(job.attempts ?? 0);
  const attempts = deferred ? previousAttempts : previousAttempts + 1;
  const maxAttempts = Number(job.max_attempts ?? 5);
  const terminal = !deferred && attempts >= maxAttempts;
  const delaySeconds = deferred
    ? DEFERRAL_SECONDS
    : Math.min(300, 2 ** attempts);
  const version = Number(job.version);
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const updated = await client.query(
      `
    update ingest_jobs
       set state = case when $2 then 'FAILED' else state end,
           attempts = $3,
           error = $4::jsonb,
           next_attempt_at = now() + make_interval(secs => $5),
           lease_owner = null,
           lease_expires_at = null,
           updated_at = now()
     where id = $1 and lease_owner = $6 and version = $7
       and cancelled_at is null
     returning id
    `,
      [
        job.id,
        terminal,
        attempts,
        JSON.stringify(safeError),
        delaySeconds,
        workerId,
        version,
      ],
    );
    if (!updated.rowCount) {
      await client.query("rollback");
      return { recorded: false, terminal: false, deferred };
    }
    await client.query(
      "insert into ingest_job_events(job_id,state,event_type,payload) values($1,$2,$3,$4::jsonb)",
      [
        job.id,
        terminal ? "FAILED" : String(job.state),
        deferred ? "DEFERRED" : "FAILURE",
        JSON.stringify({
          attempts,
          maxAttempts,
          delaySeconds,
          ...safeError,
        }),
      ],
    );
    await client.query("commit");
    return { recorded: true, terminal, deferred };
  } catch (failure) {
    await client.query("rollback");
    throw failure;
  } finally {
    client.release();
  }
}

/**
 * Run claimed ingest jobs one stage at a time under the stage deadline and
 * the progress-bound heartbeat, recording failures against the job version
 * the claim fenced.
 */
export function createClaimedJobRunner(
  options: ClaimedJobRunnerOptions,
): (job: Record<string, unknown>) => Promise<void> {
  const leaseSeconds = options.leaseSeconds ?? 60;
  return async (job) => {
    const jobId = String(job.id);
    const version = Number(job.version);
    const state = String(job.state);
    // Its attempts ran out by stopping workers, so it is not run once more.
    const spent = Number(job.attempts ?? 0) >= Number(job.max_attempts ?? 5);
    try {
      if (spent) throw new WorkerStoppedError();
      await runStageWithDeadline({
        state,
        timeoutMs: options.stageTimeoutMs(state),
        leaseSeconds,
        ...(options.heartbeatIntervalMs === undefined
          ? {}
          : { heartbeatIntervalMs: options.heartbeatIntervalMs }),
        renewLease: async (seconds) => {
          await options.db.pool.query(
            `
            update ingest_jobs
               set lease_expires_at=now()+make_interval(secs => $3),
                   heartbeat_at=now(),updated_at=now()
             where id=$1 and lease_owner=$2 and version=$4 and cancelled_at is null
            `,
            [jobId, options.workerId, seconds, version],
          );
        },
        run: (signal) => options.processJob(job, signal),
      });
    } catch (error) {
      const outcome = await recordIngestFailure(
        options.db,
        options.workerId,
        // The claim already counted that attempt.
        spent ? { ...job, attempts: Number(job.attempts) - 1 } : job,
        error,
      );
      if (outcome.terminal && options.onTerminalFailure) {
        await options.onTerminalFailure(job).catch(() => undefined);
      }
      const code = operationalErrorRecord(error).code;
      if (FATAL_FAILURE_CODES.has(code)) throw new WorkerHaltError(code, error);
    }
  };
}
