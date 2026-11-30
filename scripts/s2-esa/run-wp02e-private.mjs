/**
 * Run offline only; private evaluation receipts are never published.
 * No user-provided file destinations, SOURCE imports, model or network calls.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writePrivateReceipts } from "./wp02e-provider-fault-probe.mjs";

if (process.argv.length !== 3 || process.argv[2] !== "--execute-offline") {
  throw Error("WP02E_REFUSE_EXECUTION_REQUIRES_EXACT_OFFLINE_OPT_IN");
}
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const receiptDir = path.join(root, "reports/local/esa");
const cases = path.join(
  receiptDir,
  "WP02E-OFFLINE-SYNTHETIC-FAULT-ROWS-20261110.ndjson",
);
const summary = path.join(
  receiptDir,
  "WP02E-OFFLINE-SYNTHETIC-FAULT-SUMMARY-20261110.json",
);
const report = await writePrivateReceipts(cases, summary);
console.log(
  JSON.stringify({
    status: report.state,
    cases: report.caseCount,
    reasonTotals: report.privateReasonTotals,
    nativeRejectScenarios: report.testedNativeRejected,
    ndjsonSha256: report.ndjsonSha256,
    realHttpCalls: report.realHttpCalls,
    realModelCalls: report.realModelCalls,
    releaseGateAccepted: false,
  }),
);
