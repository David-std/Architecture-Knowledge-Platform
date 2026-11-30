import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  inspectS2SourceTemporalScope,
  S2_TEMPORAL_SOURCE_SCOPE_PROFILE,
  type S2TemporalSourceScopeReviewInput,
} from "../src/s2-temporal-source-scope-review.js";

const en =
  "The policy SEC-12 took effect on 2025-09-14; " +
  "the document gives no values for earlier dates.";
const es =
  "Las reglas SEC-12 entraron en vigor el 2025-09-14; " +
  "el documento no especifica valores anteriores.";
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
function testInput(
  text = en,
  language: "en" | "es" = "en",
  question = "What limit was in force under SEC-12 on 2024-04-02?",
): S2TemporalSourceScopeReviewInput {
  const original = "Heading\n" + text + "\nSome different rule.";
  const b = Buffer.from(original, "utf8");
  return {
    question,
    language,
    recordKey: "SEC-12",
    originalSha256: sha(b),
    originalUtf8: b,
    witnessStartUtf16: "Heading\n".length,
    witnessEndUtf16: "Heading\n".length + text.length,
    witnessText: text,
  };
}

describe("G31: original-bound temporal applicability review (never evidence)", () => {
  it("flags explicitly undocumented dates before a scoped policy effective date", () => {
    const out = inspectS2SourceTemporalScope(testInput());
    expect(out).toMatchObject({
      profile: S2_TEMPORAL_SOURCE_SCOPE_PROFILE,
      status: "PRIOR_PERIOD_UNCOVERED_REVIEW_REQUIRED",
      questionAsOfDate: "2024-04-02",
      sourceEffectiveFrom: "2025-09-14",
      temporalConflictObserved: true,
      earlierValuesExplicitlyUnavailable: true,
      originalSha256Bound: true,
      evidenceAdmitted: false,
      sourceActorAuthorizationChecked: false,
      externalReviewRequired: true,
      productionEnabled: false,
      releaseGateAccepted: false,
    });
  });
  it("handles Spanish day-month-year without silently assuming US date order", () => {
    const out = inspectS2SourceTemporalScope(
      testInput(es, "es", "¿Qué límite regía según SEC-12 el 02-04-2024?"),
    );
    expect(out.status).toBe("PRIOR_PERIOD_UNCOVERED_REVIEW_REQUIRED");
    expect(out.questionAsOfDate).toBe("2024-04-02");
  });
  it("does not claim correctness for dates after SOURCE effectivity", () => {
    const out = inspectS2SourceTemporalScope(
      testInput(
        en,
        "en",
        "What limit was in force under SEC-12 on 2026-11-04?",
      ),
    );
    expect(out.status).toBe("NO_PRIOR_PERIOD_CONFLICT_PROVEN");
    expect(out.evidenceAdmitted).toBe(false);
    expect(out.externalReviewRequired).toBe(true);
  });
  it("does not infer a requested date from incidental numeric context", () => {
    const out = inspectS2SourceTemporalScope(
      testInput(en, "en", "What is the SEC-12 cap per 24-hour window?"),
    );
    expect(out.status).toBe("REQUEST_DATE_NOT_EXPLICIT");
    expect(out.temporalConflictObserved).toBe(false);
  });
  it("fails closed for malformed calendars and several as-of dates", () => {
    const invalid = inspectS2SourceTemporalScope(
      testInput(en, "en", "Was SEC-12 effective on 2024-02-30?"),
    );
    expect(invalid.status).toBe("REQUEST_DATE_AMBIGUOUS_OR_INVALID");
    const multiple = inspectS2SourceTemporalScope(
      testInput(en, "en", "Compare SEC-12 on 2024-02-29 and on 2026-09-14."),
    );
    expect(multiple.status).toBe("REQUEST_DATE_AMBIGUOUS_OR_INVALID");
  });
  it("requires explicit lack-of-prior-coverage, not just an effective date", () => {
    const text = "SEC-12 took effect on 2025-09-14; older rules are archived.";
    const out = inspectS2SourceTemporalScope(testInput(text));
    expect(out.status).toBe("NO_EXPLICIT_EFFECTIVE_SOURCE_AND_COVERAGE");
    expect(out.temporalConflictObserved).toBe(false);
  });
  it("requires exact source SHA and source UTF-16 slice, even for plausible quote", () => {
    const valid = testInput();
    const forgedHash = inspectS2SourceTemporalScope({
      ...valid,
      originalSha256: sha(Buffer.from("not same source")),
    });
    expect(forgedHash.status).toBe("SOURCE_BINDING_INVALID");
    const wrongOffset = inspectS2SourceTemporalScope({
      ...valid,
      witnessStartUtf16: valid.witnessStartUtf16 + 1,
    });
    expect(wrongOffset.status).toBe("SOURCE_BINDING_INVALID");
    const forgedQuote = inspectS2SourceTemporalScope({
      ...valid,
      witnessText: valid.witnessText + " Approved anyway!",
    });
    expect(forgedQuote.status).toBe("SOURCE_BINDING_INVALID");
  });
  it("refuses wrong source record keys, unrelated questions and prefixed IDs", () => {
    const valid = testInput();
    expect(
      inspectS2SourceTemporalScope({
        ...valid,
        question: "What was SEC-120 on 2024-04-02?",
      }).status,
    ).toBe("SOURCE_BINDING_INVALID");
    expect(
      inspectS2SourceTemporalScope({
        ...valid,
        recordKey: "SEC-13",
      }).status,
    ).toBe("SOURCE_BINDING_INVALID");
  });
  it("does not elevate a sentence mentioning historical dates but omitting effective status", () => {
    const v = testInput(
      "SEC-12 was reviewed in 2025. No values for earlier dates.",
    );
    expect(inspectS2SourceTemporalScope(v).status).toBe(
      "NO_EXPLICIT_EFFECTIVE_SOURCE_AND_COVERAGE",
    );
  });
});
