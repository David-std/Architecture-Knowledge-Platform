import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import {
  SCENARIOS,
  freezeSyntheticCase,
  evaluateFaultScenario,
  buildSyntheticRows,
  verifyNoPrivateText,
  writePrivateReceipts,
} from "./wp02e-provider-fault-probe.mjs";

const sha = (v) => createHash("sha256").update(v).digest("hex");

test("freeze matches the real compiled canonical Writer contract, no live provider", () => {
  const fixture = freezeSyntheticCase();
  assert.equal(fixture.built.freeze.answerContract, "CANONICAL_CLAIMS");
  assert.equal(fixture.built.freeze.schemaFieldOrder, "STATEMENTS_FIRST");
  assert.equal(fixture.built.freeze.contextTokens, 4096);
  assert.equal(fixture.built.freeze.releaseGateAccepted, false);
  assert.equal(fixture.sectionToDocument.size, 2);
});

test("predeclared fault fixtures include successful, unknown, missing, malformed and multi-call", () => {
  assert.equal(SCENARIOS.length, 10);
  const rows = buildSyntheticRows();
  assert.equal(rows.length, 10);
  assert.equal(
    rows.filter((r) => r.evaluationDisposition === "REJECTED").length,
    7,
  );
  assert.equal(
    rows.filter((r) => r.evaluationDisposition === "STRUCTURALLY_PASS_ONLY")
      .length,
    3,
  );
  assert.ok(rows.every((r) => r.releaseGateAccepted === false));
  assert.ok(rows.every((r) => r.sourceSemanticsVerified === false));
});

test("unknown citation is rejected by the real Writer native parser and classified", () => {
  const row = evaluateFaultScenario(SCENARIOS[1]);
  assert.equal(row.evaluationDisposition, "REJECTED");
  const call = row.privateBindingDiagnosis.calls[0];
  assert.equal(call.nativeReason, "CLAIM_CITATION_UNAUTHORIZED");
  assert.equal(call.unknownCitationClaims, 1);
  assert.equal(call.oldWrongOriginalCitation, true);
});

test("actor omission is structurally valid to native parser, but private gate rejects", () => {
  const row = evaluateFaultScenario(SCENARIOS[2]);
  const call = row.privateBindingDiagnosis.calls[0];
  assert.equal(call.nativeStatus, "STRUCTURALLY_VALID");
  assert.equal(call.actorAbsentFromClaimClaims, 1);
  assert.equal(row.evaluationDisposition, "REJECTED");
});

test("missing authoritative actor mapping stays separate from unknown citation", () => {
  const row = evaluateFaultScenario(SCENARIOS[3]);
  const d = row.privateBindingDiagnosis;
  assert.equal(d.missingAuthoritativeActorClaims, 1);
  assert.equal(d.unknownCitationClaims, 0);
  assert.equal(d.legacyCompositeFlag, true);
  assert.equal(row.evaluationDisposition, "REJECTED");
});

test("bad citation type is classified although WP02D original parser skipped malformed claims", () => {
  const row = evaluateFaultScenario(SCENARIOS[4]);
  const d = row.privateBindingDiagnosis;
  assert.equal(d.malformedClaimCount, 1);
  assert.equal(d.calls[0].parsed, false);
  assert.equal(d.calls[0].oldWrongOriginalCitation, false);
  assert.equal(d.legacyCompositeFlag, false);
  assert.equal(d.calls[0].nativeStatus, "REJECTED");
  assert.equal(row.evaluationDisposition, "REJECTED");
});

test("independent reason counts survive mixed errors and two native calls", () => {
  const both = evaluateFaultScenario(SCENARIOS[5]);
  assert.equal(both.privateBindingDiagnosis.unknownCitationClaims, 1);
  assert.equal(both.privateBindingDiagnosis.actorAbsentFromClaimClaims, 1);
  const multi = evaluateFaultScenario(SCENARIOS[6]);
  assert.equal(multi.privateBindingDiagnosis.modelCalls, 2);
  assert.equal(multi.privateBindingDiagnosis.parsedCalls, 2);
  assert.equal(multi.privateBindingDiagnosis.actorAbsentFromClaimClaims, 1);
  assert.equal(multi.privateBindingDiagnosis.componentParityWithOriginal, true);
});

test("exact abstention is not treated as a leaked or accepted answer", () => {
  const row = evaluateFaultScenario(SCENARIOS[7]);
  assert.equal(
    row.privateBindingDiagnosis.calls[0].nativeReason,
    "EXACT_ABSTENTION",
  );
  assert.equal(row.privateBindingDiagnosis.calls[0].claimCount, 0);
  assert.equal(row.evaluationDisposition, "STRUCTURALLY_PASS_ONLY");
  assert.equal(row.releaseGateAccepted, false);
});

test("malformed JSON is rejected but cannot be labeled as missing actor", () => {
  const row = evaluateFaultScenario(SCENARIOS[8]);
  assert.equal(row.privateBindingDiagnosis.parsedCalls, 0);
  assert.equal(row.privateBindingDiagnosis.actorAbsentFromClaimClaims, 0);
  assert.equal(
    row.privateBindingDiagnosis.calls[0].nativeReason,
    "OUTPUT_NOT_JSON",
  );
  assert.equal(row.evaluationDisposition, "REJECTED");
});

test("surface-matched actor is not semantic entailment", () => {
  const row = evaluateFaultScenario(SCENARIOS[9]);
  assert.equal(
    row.privateBindingDiagnosis.calls[0].nativeStatus,
    "STRUCTURALLY_VALID",
  );
  assert.equal(row.privateBindingDiagnosis.actorAbsentFromClaimClaims, 0);
  assert.equal(row.sourceSemanticsVerified, false);
  assert.equal(row.releaseGateAccepted, false);
});

test("NDJSON excludes statement text, synthetic SOURCE and actor names", () => {
  const serialized = buildSyntheticRows()
    .map((r) => JSON.stringify(r))
    .join("\n");
  assert.equal(verifyNoPrivateText(serialized), true);
  assert.throws(
    () => verifyNoPrivateText("Lina archived AL-71."),
    /WP02E_SYNTHETIC_SOURCE_LEAK/,
  );
  assert.throws(
    () => verifyNoPrivateText('{"statements":[]}'),
    /WP02E_PROSE_FIELD_LEAK/,
  );
});

test("receipt writer is exclusive and creates independently verifiable SHA", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "wp02e-exclusive-"));
  try {
    const ndjson = path.join(dir, "cases.ndjson");
    const summary = path.join(dir, "receipt.json");
    const report = await writePrivateReceipts(ndjson, summary);
    const text = await readFile(ndjson, "utf8");
    const summaryText = await readFile(summary, "utf8");
    assert.equal(sha(text), report.ndjsonSha256);
    assert.equal(JSON.parse(summaryText).caseCount, 10);
    assert.equal(text.trim().split("\n").length, 10);
    assert.equal(report.realHttpCalls, 0);
    assert.equal(report.realModelCalls, 0);
    assert.equal(report.releaseGateAccepted, false);
    assert.equal(verifyNoPrivateText(text), true);
    await assert.rejects(writePrivateReceipts(ndjson, summary), {
      code: "EEXIST",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("real WP02D archived code is left unchanged; parity still uses two original predicates", async () => {
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
  );
  const diagnostic = await readFile(
    path.join(
      root,
      "reports/local/s2-g80-pipeline-20261108/G255-isolated/work/apps/api/test/s2-g26-source-shadow-esa-wp02d.integration.test.ts",
    ),
    "utf8",
  );
  assert.ok(
    diagnostic.includes(
      "o.wrongOriginalCitation || o.actorMissingFromClaim > 0",
    ),
  );
  assert.ok(diagnostic.includes("diagnoseClaimBindingSurface({"));
  assert.ok(diagnostic.includes("privateBindingDiagnosis,"));
  const helper = await readFile(
    path.join(root, "scripts/s2-esa/claim-binding-diagnostics.mjs"),
  );
  assert.equal(
    sha(helper),
    "6109585a7109881498df726c80d77fb26bba55fa5dada0a720a496de0bdb06f8",
  );
});
