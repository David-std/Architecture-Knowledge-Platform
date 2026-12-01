import test from "node:test";
import assert from "node:assert/strict";
import { summarizeLegacyWriterRows } from "./reconcile-legacy-writer.mjs";

function row(id, status, http, sourceCount, expectation = "NOT_SUPPORTED") {
  return {
    caseId: id,
    questionSha256: id.charCodeAt(0).toString(16).padStart(64, "0"),
    stratum: "EXACT_ID_POSITIVE",
    writerHttp: http,
    writerStatus: status,
    sourceCount,
    modelCalls: status === "S2_SOURCE_SCOPE_DENIED" ? 0 : 1,
    sourceMisattribution: false,
    writerPublicLeak: false,
    provisionalPositive: status === "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
    provisionalNegativeWithheld: status === "SOURCE_WRITER_ABSTAINED",
    expectation,
    sourcesBound: true,
    actorPacketBound: true,
    question: "PRIVATE_NEVER_COPY_IN_OUTPUT",
    sourceText: "PRIVATE_NEVER_COPY_IN_OUTPUT",
  };
}

test("G267 legacy technical statuses are not converted to ESA ANSWERED", () => {
  const rows = [
    row("a", "S2_SOURCE_SCOPE_DENIED", 403, 0),
    row("b", "S2_SOURCE_WRITER_UNAVAILABLE", 503, 2, "SUPPORTED"),
    row("c", "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED", 200, 2, "SUPPORTED"),
    row("d", "SOURCE_WRITER_ABSTAINED", 200, 1),
    row(
      "e",
      "WITHHELD_SOURCE_COMPOSITE_CLAUSE_INCOMPLETE",
      200,
      2,
      "SUPPORTED",
    ),
    row("f", "S2_SOURCE_SCOPE_DENIED", 403, 5),
    row("g", "S2_SOURCE_SCOPE_DENIED", 403, 2),
  ];
  const report = summarizeLegacyWriterRows(rows);
  assert.deepEqual(report.legacyHttpStatusCounts, { 200: 3, 403: 3, 503: 1 });
  assert.equal(report.privateTechnical403Breakdown.sourceCountZero, 1);
  assert.equal(report.privateTechnical403Breakdown.sourceCountOverFour, 1);
  assert.equal(report.privateTechnical403Breakdown.otherOrUnresolved, 1);
  assert.equal(
    report.privateTechnical403Breakdown.permissionReasonIndependentlyVerified,
    false,
  );
  assert.equal(report.positiveProvisionalActorCitationProxy, 1);
  assert.equal(report.semanticAdjudications, 0);
  assert.equal(report.esaOutcomeCounts, null);
  assert.equal(report.esaOutcomeDenominator, null);
  assert.equal(
    JSON.stringify(report).includes("PRIVATE_NEVER_COPY_IN_OUTPUT"),
    false,
  );
});

test("duplicate case or unknown code cannot silently join denominator", () => {
  const a = row("a", "SOURCE_WRITER_ABSTAINED", 200, 1);
  assert.throws(() => summarizeLegacyWriterRows([a, a]), /S2_ESA_ROW_INVALID/);
  assert.throws(
    () =>
      summarizeLegacyWriterRows([
        { ...a, writerStatus: "SECRET_FROM_PROVIDER" },
      ]),
    /S2_ESA_ROW_INVALID/,
  );
  assert.throws(
    () => summarizeLegacyWriterRows([{ ...a, writerHttp: 201 }]),
    /S2_ESA_ROW_INVALID/,
  );
  assert.throws(() => summarizeLegacyWriterRows([]), /S2_ESA_ROWS_INVALID/);
});

test("observed scope denial with zero refs is not called an ACL denial", () => {
  const report = summarizeLegacyWriterRows([
    row("a", "S2_SOURCE_SCOPE_DENIED", 403, 0),
  ]);
  assert.equal(report.privateTechnical403Breakdown.sourceCountZero, 1);
  assert.equal(report.privateTechnical403Breakdown.otherOrUnresolved, 0);
  assert.equal(report.semanticGoldIndependentlyVerified, false);
});
