/**
 * Independent, fail-closed private WP02E NDJSON and receipt verifier.
 * No import of scenario generator: literal matrix prevents self-validation.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fail = (name) => {
  throw Error("WP02E_VERIFY_" + name);
};
const check = (ok, reason) => {
  if (!ok) fail(reason);
};
const expected = [
  [
    "valid-two-claims",
    0,
    0,
    0,
    0,
    "STRUCTURALLY_VALID",
    "STRUCTURALLY_PASS_ONLY",
    1,
  ],
  ["unrecognized-citation", 1, 0, 0, 0, "REJECTED", "REJECTED", 1],
  ["actor-omitted", 0, 0, 1, 0, "STRUCTURALLY_VALID", "REJECTED", 1],
  [
    "missing-actor-in-authority-map",
    0,
    1,
    0,
    0,
    "STRUCTURALLY_VALID",
    "REJECTED",
    1,
  ],
  ["malformed-citation-type", 0, 0, 0, 1, "REJECTED", "REJECTED", 1],
  ["two-distinct-errors", 1, 0, 1, 0, "REJECTED", "REJECTED", 1],
  ["multi-call-aggregation", 0, 0, 1, 0, "STRUCTURALLY_VALID", "REJECTED", 2],
  [
    "clean-abstention",
    0,
    0,
    0,
    0,
    "STRUCTURALLY_VALID",
    "STRUCTURALLY_PASS_ONLY",
    1,
  ],
  ["invalid-ollama-json", 0, 0, 0, 0, "REJECTED", "REJECTED", 1],
  [
    "contradictory-claim-actor-present",
    0,
    0,
    0,
    0,
    "STRUCTURALLY_VALID",
    "STRUCTURALLY_PASS_ONLY",
    1,
  ],
];
const keys = [
  "unknownCitationClaims",
  "missingAuthoritativeActorClaims",
  "actorAbsentFromClaimClaims",
  "malformedClaimCount",
];
const prohibited = [
  "WP02E_PRIVATE_SYNTHETIC_MARKER_NEVER_OUTPUT",
  "Lina",
  "Jules",
  "archived AL-71",
  "signed AL-72",
  '"statements"',
  '"answerText"',
  '"originalText"',
];

export async function verifyOfflineFaultReceipts(ndjson, summary) {
  const bytes = await readFile(ndjson);
  const metaBytes = await readFile(summary);
  const body = bytes.toString("utf8");
  const meta = JSON.parse(metaBytes.toString("utf8"));
  check(body.endsWith("\n") && !body.includes("\r"), "NOT_CANONICAL_NDJSON");
  for (const key of prohibited) check(!body.includes(key), "PRIVATE_TEXT_LEAK");
  const lines = body.trimEnd().split("\n");
  check(lines.length === 10 && meta.caseCount === 10, "INVALID_ROW_COUNT");
  check(
    meta.state === "SYNTHETIC_FAULT_COVERAGE_VERIFIED_NO_HTTP" &&
      meta.realHttpCalls === 0 &&
      meta.realModelCalls === 0 &&
      meta.humanSemanticGold === false &&
      meta.releaseGateAccepted === false,
    "FALSE_PRODUCTION_OR_MODEL_CLAIM",
  );
  check(meta.ndjsonSha256 === sha(bytes), "NDJSON_SHA_MISMATCH");
  const fixtureFile = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "wp02e-provider-fault-probe.mjs",
  );
  check(
    meta.scriptSha256 === sha(await readFile(fixtureFile)),
    "CODE_SHA_MISMATCH",
  );
  const actual = lines.map((s) => JSON.parse(s));
  const totals = Object.fromEntries(keys.map((k) => [k, 0]));
  let rejected = 0,
    nativeRejected = 0;
  for (const [i, row] of actual.entries()) {
    const [
      id,
      unknown,
      missing,
      absent,
      malformed,
      native,
      disposition,
      callsCount,
    ] = expected[i];
    const d = row.privateBindingDiagnosis;
    check(
      row.schema === "akp.s2.esa.wp02e.private-synthetic-row.v1" &&
        row.scenario === id &&
        row.transport === "OFFLINE_MOCK_OLLAMA_ENVELOPE_NO_NETWORK",
      "ROW_IDENTITY_ORDER_CHANGED",
    );
    check(
      row.evaluationDisposition === disposition &&
        row.releaseGateAccepted === false &&
        row.sourceSemanticsVerified === false,
      "ROW_DISPOSITION_CHANGED",
    );
    check(
      d.schema === "akp.s2.esa.wp02e.private-claim-reasons.v1" &&
        d.modelCalls === callsCount &&
        d.calls.length === callsCount &&
        d.componentParityWithOriginal === true &&
        d.productionAdmissionAllowed === false &&
        d.semanticEntailmentVerified === false &&
        d.independentHumanGoldVerified === false,
      "FALSE_GOLD_OR_PARITY",
    );
    check(
      [unknown, missing, absent, malformed].every((v, j) => d[keys[j]] === v),
      "REASON_COUNT_CHANGED",
    );
    check(
      d.calls[d.calls.length - 1].nativeStatus === native,
      "NATIVE_STATUS_CHANGED",
    );
    check(
      d.calls.every(
        (c) =>
          /^[A-Z_]{2,80}$/u.test(c.nativeReason) &&
          /^[a-f0-9]{64}$/u.test(c.responseSha256),
      ),
      "UNTRUSTED_RESPONSE_EXPOSED",
    );
    check(/^[a-f0-9]{64}$/u.test(row.requestSha256), "REQUEST_HASH_BAD");
    for (const key of keys) {
      check(
        d[key] === d.calls.reduce((n, c) => n + c[key], 0),
        "AGGREGATION_BAD",
      );
      totals[key] += d[key];
    }
    rejected += row.evaluationDisposition === "REJECTED";
    nativeRejected += d.calls.some((c) => c.rejectedByNativeParser);
  }
  check(
    rejected === 7 &&
      nativeRejected === 4 &&
      JSON.stringify(totals) === JSON.stringify(meta.privateReasonTotals),
    "AGGREGATE_OR_DENOMINATOR_BAD",
  );
  return Object.freeze({
    status: "WP02E_PRIVATE_RECEIPTS_INDEPENDENTLY_VERIFIED",
    cases: 10,
    rejected,
    nativeRejected,
    reasonTotals: totals,
    ndjsonSha256: sha(bytes),
    receiptSha256: sha(metaBytes),
    realHttpCalls: 0,
    realModelCalls: 0,
    semanticGold: false,
    releaseGateAccepted: false,
  });
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (process.argv.length !== 3 || process.argv[2] !== "--verify-local")
    fail("EXACT_LOCAL_OPT_IN_REQUIRED");
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../..",
  );
  const a = path.join(
    root,
    "reports/local/esa/WP02E-OFFLINE-SYNTHETIC-FAULT-ROWS-20261110.ndjson",
  );
  const b = path.join(
    root,
    "reports/local/esa/WP02E-OFFLINE-SYNTHETIC-FAULT-SUMMARY-20261110.json",
  );
  console.log(JSON.stringify(await verifyOfflineFaultReceipts(a, b)));
}
