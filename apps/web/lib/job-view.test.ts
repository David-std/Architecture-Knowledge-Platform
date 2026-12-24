import { describe, expect, it } from "vitest";
import {
  jobEventLabel,
  jobFailure,
  jobNextStep,
  jobTitle,
  lastSignal,
  mayRetry,
  nextRetry,
} from "./job-view";

const early = "2026-12-22T16:44:26.000Z";
const late = "2026-12-22T16:44:36.000Z";

describe("nextRetry", () => {
  it("does not present a stored time that precedes the last signal", () => {
    expect(
      nextRetry({
        state: "ANALYZING",
        heartbeat_at: late,
        next_attempt_at: early,
      }),
    ).toBeNull();
  });

  it("shows a retry that is really ahead, and none once the job stopped", () => {
    const job = { heartbeat_at: early, next_attempt_at: late };
    expect(nextRetry({ ...job, state: "ANALYZING" })).toBe(late);
    expect(nextRetry({ ...job, state: "FAILED" })).toBeNull();
    expect(nextRetry({ ...job, state: "REVIEW_REQUIRED" })).toBeNull();
    expect(
      nextRetry({ ...job, state: "ANALYZING", cancelled_at: early }),
    ).toBeNull();
  });

  it("takes the later of the two activity times", () => {
    expect(
      lastSignal({ state: "STORED", heartbeat_at: early, updated_at: late }),
    ).toBe(late);
    expect(lastSignal({ state: "STORED", updated_at: {} })).toBeNull();
  });
});

describe("job wording", () => {
  it("says that a job waiting for review is not stuck", () => {
    expect(jobNextStep("REVIEW_REQUIRED")).toContain("No está atascado");
  });

  it("offers to try again only what stopped without finishing", () => {
    expect(jobNextStep("FAILED")).toContain("Reinténtalo");
    expect(jobNextStep("STORED", true)).toContain("Reinténtalo");
    expect(mayRetry("FAILED")).toBe(true);
    expect(mayRetry("STORED", true)).toBe(true);
    expect(mayRetry("COMPLETED")).toBe(false);
    expect(mayRetry("REVIEW_REQUIRED")).toBe(false);
    expect(mayRetry("QUARANTINED")).toBe(false);
  });

  it("puts events in words and keeps an unknown code", () => {
    expect(jobEventLabel("SUBMITTED", "RECEIVED")).toBe(
      "Se recibió el documento",
    );
    expect(jobEventLabel("STATE_TRANSITION", "STORED")).toBe(
      "Se guardó el original",
    );
    expect(jobEventLabel("SOMETHING_NEW", "STORED")).toBe("SOMETHING_NEW");
  });

  it("reads the title only from the event that registered the document", () => {
    expect(
      jobTitle([
        { event_type: "Other", payload: { title: "no" } },
        { event_type: "SourceRegistered", payload: { title: "guia.pdf" } },
      ]),
    ).toBe("guia.pdf");
    expect(jobTitle([])).toBeNull();
  });

  it("reads a failure without inventing what it does not say", () => {
    expect(jobFailure(null)).toBeNull();
    expect(jobFailure({ code: "X", retryable: false })).toEqual({
      message: null,
      code: "X",
      stage: null,
      retryable: "false",
    });
  });
});
