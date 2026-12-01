import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { writePrivateReceipts } from "./wp02e-provider-fault-probe.mjs";
import { verifyOfflineFaultReceipts } from "./verify-wp02e-private.mjs";

const isolated = async (fn) => {
  const dir = await mkdtemp(path.join(tmpdir(), "wp02e-verify-"));
  const ndjson = path.join(dir, "rows.ndjson");
  const summary = path.join(dir, "summary.json");
  try {
    await writePrivateReceipts(ndjson, summary);
    await fn(ndjson, summary);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test("independent audit of the real offline receipt passes every guard", async () => {
  await isolated(async (rows, summary) => {
    const a = await verifyOfflineFaultReceipts(rows, summary);
    assert.equal(a.cases, 10);
    assert.equal(a.rejected, 7);
    assert.equal(a.nativeRejected, 4);
    assert.equal(a.reasonTotals.actorAbsentFromClaimClaims, 3);
    assert.equal(a.releaseGateAccepted, false);
  });
});

test("a tampered reason count is rejected even with a valid JSON document", async () => {
  await isolated(async (rows, summary) => {
    const list = (await readFile(rows, "utf8")).trimEnd().split("\n");
    const row = JSON.parse(list[1]);
    row.privateBindingDiagnosis.unknownCitationClaims = 0;
    list[1] = JSON.stringify(row);
    await writeFile(rows, list.join("\n") + "\n");
    await assert.rejects(
      () => verifyOfflineFaultReceipts(rows, summary),
      /WP02E_VERIFY_NDJSON_SHA_MISMATCH/,
    );
  });
});

test("fake semantic admission is rejected even when no rows change", async () => {
  await isolated(async (rows, summary) => {
    const report = JSON.parse(await readFile(summary, "utf8"));
    report.releaseGateAccepted = true;
    await writeFile(summary, JSON.stringify(report) + "\n");
    await assert.rejects(
      () => verifyOfflineFaultReceipts(rows, summary),
      /WP02E_VERIFY_FALSE_PRODUCTION_OR_MODEL_CLAIM/,
    );
  });
});

test("source-text disclosure in the private NDJSON is rejected", async () => {
  await isolated(async (rows, summary) => {
    await writeFile(
      rows,
      (await readFile(rows, "utf8")) + "Lina signed AL-72.\n",
    );
    await assert.rejects(
      () => verifyOfflineFaultReceipts(rows, summary),
      /WP02E_VERIFY_PRIVATE_TEXT_LEAK/,
    );
  });
});
