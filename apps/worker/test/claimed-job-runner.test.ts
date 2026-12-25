import { describe, expect, it } from "vitest";
import {
  DEFAULT_INGEST_STAGE_TIMEOUTS_MS,
  StageTimeoutError,
  ingestStageTimeoutMs,
  leaseRenewalSeconds,
  runStageWithDeadline,
} from "../src/claimed-job-runner.js";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("stage timeouts", () => {
  it("bounds every claimable ingest stage", () => {
    for (const state of [
      "RECEIVED",
      "HASHED",
      "STORED",
      "NORMALIZING",
      "ANALYZING",
      "PLANNED",
      "DRAFTED",
      "VALIDATING",
    ]) {
      expect(DEFAULT_INGEST_STAGE_TIMEOUTS_MS[state]).toBeGreaterThan(0);
      expect(ingestStageTimeoutMs(state)).toBe(
        DEFAULT_INGEST_STAGE_TIMEOUTS_MS[state],
      );
    }
    expect(ingestStageTimeoutMs("UNKNOWN_STATE")).toBeGreaterThan(0);
    expect(ingestStageTimeoutMs("NORMALIZING", 1_000)).toBe(1_000);
  });
});

describe("lease renewal rule", () => {
  const base = { startedAtMs: 0, timeoutMs: 600_000, leaseSeconds: 60 };

  it("renews the full lease while the stage is well within its timeout", () => {
    expect(leaseRenewalSeconds({ ...base, nowMs: 1_000 })).toBe(60);
  });

  it("never extends the lease beyond the stage deadline plus grace", () => {
    expect(leaseRenewalSeconds({ ...base, nowMs: 590_000 })).toBe(40);
    expect(
      leaseRenewalSeconds({ ...base, nowMs: 599_500, graceSeconds: 0 }),
    ).toBe(1);
  });

  it("stops renewing once the stage has exceeded its timeout", () => {
    expect(leaseRenewalSeconds({ ...base, nowMs: 600_000 })).toBeNull();
    expect(leaseRenewalSeconds({ ...base, nowMs: 7_200_000 })).toBeNull();
  });
});

describe("runStageWithDeadline", () => {
  it("fails a stage that never resolves with STAGE_TIMEOUT and aborts it", async () => {
    const renewals: number[] = [];
    let stageSignal: AbortSignal | undefined;
    const started = Date.now();
    const error = await runStageWithDeadline({
      state: "PLANNED",
      timeoutMs: 300,
      leaseSeconds: 60,
      heartbeatIntervalMs: 20,
      renewLease: async (seconds) => {
        renewals.push(seconds);
      },
      run: (signal) => {
        stageSignal = signal;
        return new Promise<void>(() => undefined);
      },
    }).then(
      () => null,
      (failure: unknown) => failure,
    );

    expect(error).toBeInstanceOf(StageTimeoutError);
    expect((error as StageTimeoutError).code).toBe("STAGE_TIMEOUT");
    expect((error as StageTimeoutError).state).toBe("PLANNED");
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(stageSignal?.aborted).toBe(true);
    expect(stageSignal?.reason).toBe(error);
    // The heartbeat renewed while the stage was within its timeout, and
    // stops with the stage.
    expect(renewals.length).toBeGreaterThan(0);
    const renewedBeforeTimeout = renewals.length;
    await wait(100);
    expect(renewals.length).toBe(renewedBeforeTimeout);
  });

  it("does not renew a lease for a stage that is past its timeout", async () => {
    const renewals: number[] = [];
    let clock = 0;
    const stage = runStageWithDeadline({
      state: "NORMALIZING",
      timeoutMs: 400,
      leaseSeconds: 60,
      heartbeatIntervalMs: 10,
      // The logical clock jumps past the deadline: the event loop may run
      // the heartbeat before the deadline timer.
      now: () => clock,
      renewLease: async (seconds) => {
        renewals.push(seconds);
      },
      run: () => new Promise<void>(() => undefined),
    }).catch((failure: unknown) => failure);
    await wait(60);
    const withinTimeout = renewals.length;
    expect(withinTimeout).toBeGreaterThan(0);
    clock = 10_000;
    await wait(60);
    expect(renewals.length).toBe(withinTimeout);
    expect(await stage).toBeInstanceOf(StageTimeoutError);
  });

  it("returns the stage result and stops the heartbeat", async () => {
    let renewals = 0;
    await expect(
      runStageWithDeadline({
        state: "STORED",
        timeoutMs: 5_000,
        leaseSeconds: 60,
        heartbeatIntervalMs: 10,
        renewLease: async () => {
          renewals += 1;
        },
        run: async () => {
          await wait(50);
          return "done";
        },
      }),
    ).resolves.toBe("done");
    const afterCompletion = renewals;
    await wait(50);
    expect(renewals).toBe(afterCompletion);
  });

  it("passes a stage failure through unchanged", async () => {
    await expect(
      runStageWithDeadline({
        state: "HASHED",
        timeoutMs: 5_000,
        leaseSeconds: 60,
        renewLease: async () => undefined,
        run: async () => {
          throw new Error("IMMUTABLE_OBJECT_HASH_MISMATCH");
        },
      }),
    ).rejects.toThrow("IMMUTABLE_OBJECT_HASH_MISMATCH");
  });
});
