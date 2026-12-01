// ESA WP-03: reconcile earlier Writer HTTP receipts WITHOUT assigning ESA outcomes.
// Reads an existing private NDJSON in reports/local. Only coarse counts leave the file.
import { createHash } from "node:crypto";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const LEGACY_STATUSES = Object.freeze([
  "S2_SOURCE_SCOPE_DENIED",
  "S2_SOURCE_WRITER_UNAVAILABLE",
  "SOURCE_WRITER_ABSTAINED",
  "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
  "WITHHELD_SOURCE_COMPOSITE_CLAUSE_INCOMPLETE",
]);
const LEGACY_HTTP = Object.freeze(["200", "403", "503"]);
const STATUS_HTTP = Object.freeze({
  S2_SOURCE_SCOPE_DENIED: 403,
  S2_SOURCE_WRITER_UNAVAILABLE: 503,
  SOURCE_WRITER_ABSTAINED: 200,
  SOURCE_WRITER_CLAIM_REVIEW_REQUIRED: 200,
  WITHHELD_SOURCE_COMPOSITE_CLAUSE_INCOMPLETE: 200,
});
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fail = (code) => {
  throw Error("S2_ESA_" + code);
};
const isSafeInt = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 5000;

export function summarizeLegacyWriterRows(rows) {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 5000)
    fail("ROWS_INVALID");
  const statuses = Object.fromEntries(LEGACY_STATUSES.map((s) => [s, 0]));
  const httpCodes = Object.fromEntries(LEGACY_HTTP.map((s) => [s, 0]));
  const seen = new Set();
  let modelCalls = 0;
  let unauthorized403 = 0;
  let zeroRefs403 = 0;
  let overCapacity403 = 0;
  let positiveProxy = 0;
  let negativeWithheld = 0;
  let sourceAndActorBound = 0;
  let publicLeakRows = 0;
  let misattributionRows = 0;
  let positiveExpected = 0;
  let negativeExpected = 0;
  const strata = new Map();

  for (const row of rows) {
    if (
      !row ||
      typeof row !== "object" ||
      Array.isArray(row) ||
      typeof row.caseId !== "string" ||
      row.caseId.length < 1 ||
      row.caseId.length > 160 ||
      seen.has(row.caseId) ||
      typeof row.questionSha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(row.questionSha256) ||
      typeof row.stratum !== "string" ||
      !/^[A-Z_]{2,50}$/u.test(row.stratum) ||
      typeof row.writerStatus !== "string" ||
      !Object.hasOwn(STATUS_HTTP, row.writerStatus) ||
      !isSafeInt(row.modelCalls) ||
      !isSafeInt(row.sourceCount) ||
      !Number.isSafeInteger(row.writerHttp) ||
      STATUS_HTTP[row.writerStatus] !== row.writerHttp ||
      typeof row.sourceMisattribution !== "boolean" ||
      typeof row.writerPublicLeak !== "boolean" ||
      typeof row.provisionalPositive !== "boolean" ||
      typeof row.provisionalNegativeWithheld !== "boolean" ||
      !["SUPPORTED", "NOT_SUPPORTED"].includes(row.expectation)
    )
      fail("ROW_INVALID");
    seen.add(row.caseId);
    statuses[row.writerStatus] += 1;
    httpCodes[String(row.writerHttp)] += 1;
    modelCalls += row.modelCalls;
    const bucket = strata.get(row.stratum) ?? {
      rows: 0,
      http200: 0,
      http403: 0,
      http503: 0,
      positiveProxy: 0,
    };
    bucket.rows += 1;
    bucket["http" + String(row.writerHttp)] += 1;
    if (row.provisionalPositive) bucket.positiveProxy += 1;
    strata.set(row.stratum, bucket);
    if (row.writerPublicLeak) publicLeakRows += 1;
    if (row.sourceMisattribution) misattributionRows += 1;
    if (row.sourcesBound === true && row.actorPacketBound === true)
      sourceAndActorBound += 1;
    if (row.expectation === "SUPPORTED") positiveExpected += 1;
    else negativeExpected += 1;
    if (row.provisionalPositive) positiveProxy += 1;
    if (row.provisionalNegativeWithheld) negativeWithheld += 1;
    if (row.writerHttp === 403) {
      if (row.sourceCount === 0) zeroRefs403 += 1;
      else if (row.sourceCount > 4) overCapacity403 += 1;
      else unauthorized403 += 1; // Not proof of unauthorized access; unresolved bucket.
    }
  }
  const httpTotal = LEGACY_HTTP.reduce((n, s) => n + httpCodes[s], 0);
  const statusTotal = LEGACY_STATUSES.reduce((n, s) => n + statuses[s], 0);
  if (
    httpTotal !== rows.length ||
    statusTotal !== rows.length ||
    positiveExpected + negativeExpected !== rows.length
  )
    fail("DENOMINATOR_MISMATCH");
  return {
    schema: "akp.s2.esa.legacy-writer-reconciliation.v1",
    state: "TECHNICAL_ONLY_NOT_ESA_SEMANTIC_OUTCOMES",
    cases: rows.length,
    legacyHttpStatusCounts: httpCodes,
    legacyWriterStatusCounts: statuses,
    modelCalls,
    originalAndActorBindingCount: sourceAndActorBound,
    positiveExpectedAuthorGold: positiveExpected,
    negativeExpectedAuthorGold: negativeExpected,
    positiveProvisionalActorCitationProxy: positiveProxy,
    negativeNoClaimProxy: negativeWithheld,
    privateTechnical403Breakdown: {
      sourceCountZero: zeroRefs403,
      sourceCountOverFour: overCapacity403,
      otherOrUnresolved: unauthorized403,
      // Zero reference count alone does NOT prove that a user is authorized.
      permissionReasonIndependentlyVerified: false,
    },
    publicLeakRows,
    wrongSourceOrActorRows: misattributionRows,
    byStratum: Object.fromEntries(
      [...strata.entries()].sort(([a], [b]) => a.localeCompare(b)),
    ),
    semanticAdjudications: 0,
    esaOutcomeCounts: null, // This is not an ESA run: no invented ANSWERED cases.
    esaOutcomeDenominator: null,
    semanticGoldIndependentlyVerified: false,
    releaseGateAccepted: false,
  };
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.length !== 4 || argv[0] !== "--input" || argv[2] !== "--output")
    fail("USAGE_INPUT_OUTPUT_REQUIRED");
  const localRoot = resolve("reports", "local") + sep;
  const input = resolve(argv[1]);
  const output = resolve(argv[3]);
  if (!input.startsWith(localRoot) || !output.startsWith(localRoot))
    fail("PRIVATE_REPORTS_LOCAL_REQUIRED");
  if (existsSync(output)) fail("OUTPUT_ALREADY_EXISTS");
  const bytes = readFileSync(input);
  if (bytes.length > 15_000_000) fail("INPUT_TOO_LARGE");
  const lines = bytes.toString("utf8").split(/\r?\n/u).filter(Boolean);
  const report = {
    ...summarizeLegacyWriterRows(lines.map((line) => JSON.parse(line))),
    inputNdjsonSha256: hash(bytes),
  };
  writeFileSync(output, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  process.stdout.write(
    JSON.stringify({
      state: report.state,
      cases: report.cases,
      modelCalls: report.modelCalls,
      legacyHttpStatusCounts: report.legacyHttpStatusCounts,
      withheldForHumanReview:
        report.legacyWriterStatusCounts.SOURCE_WRITER_CLAIM_REVIEW_REQUIRED,
      outputSha256: hash(readFileSync(output)),
    }) + "\n",
  );
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  try {
    main();
  } catch (error) {
    // Do not disclose questions or local content in parse errors.
    process.stderr.write(
      error instanceof SyntaxError
        ? "S2_ESA_INVALID_NDJSON\n"
        : (error instanceof Error
            ? error.message.split("\n")[0]
            : "S2_ESA_UNKNOWN") + "\n",
    );
    process.exitCode = 1;
  }
