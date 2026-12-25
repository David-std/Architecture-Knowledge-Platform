export interface WorkerRuntimeConfig {
  eventMaxAttempts: number;
  eventLeaseSeconds: number;
  lintIntervalMs: number;
  providerSyncIntervalMs: number;
  sourceAnalysisIntervalMs: number;
  ticketWriteBackIntervalMs: number;
  drainDeadlineMs: number;
  /** Kills a Git child process that runs longer than this. */
  gitCommandTimeoutMs: number;
  /** Overrides every per-stage ingest timeout when set. */
  ingestStageTimeoutMs: number | undefined;
}

function positiveIntegerSetting(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
): number {
  const raw = env[name];
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (raw.trim() === "" || !Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(
      `${name} must be a positive safe integer; received ${JSON.stringify(raw)}.`,
    );
  }
  return parsed;
}

export function loadWorkerRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
  defaultDrainDeadlineMs = 60_000,
): WorkerRuntimeConfig {
  return {
    eventMaxAttempts: positiveIntegerSetting(env, "AKP_EVENT_MAX_ATTEMPTS", 8),
    eventLeaseSeconds: positiveIntegerSetting(
      env,
      "AKP_EVENT_LEASE_SECONDS",
      60,
    ),
    lintIntervalMs: Math.max(
      60_000,
      positiveIntegerSetting(env, "AKP_LINT_INTERVAL_MS", 24 * 60 * 60 * 1000),
    ),
    providerSyncIntervalMs: Math.max(
      10_000,
      positiveIntegerSetting(env, "AKP_PROVIDER_SYNC_INTERVAL_MS", 60_000),
    ),
    sourceAnalysisIntervalMs: Math.max(
      5_000,
      positiveIntegerSetting(env, "AKP_SOURCE_ANALYSIS_INTERVAL_MS", 30_000),
    ),
    ticketWriteBackIntervalMs: Math.max(
      1_000,
      positiveIntegerSetting(env, "AKP_TICKET_WRITE_BACK_INTERVAL_MS", 15_000),
    ),
    drainDeadlineMs: positiveIntegerSetting(
      env,
      "AKP_WORKER_DRAIN_DEADLINE_MS",
      defaultDrainDeadlineMs,
    ),
    gitCommandTimeoutMs: positiveIntegerSetting(
      env,
      "AKP_GIT_COMMAND_TIMEOUT_MS",
      120_000,
    ),
    ingestStageTimeoutMs:
      env.AKP_INGEST_STAGE_TIMEOUT_MS === undefined
        ? undefined
        : positiveIntegerSetting(env, "AKP_INGEST_STAGE_TIMEOUT_MS", 1),
  };
}
