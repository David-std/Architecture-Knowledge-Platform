import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const sha = (x) => createHash("sha256").update(x).digest("hex");
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const work = path.join(
  root,
  "reports/local/s2-g80-pipeline-20261108/G255-isolated/work",
);
const files = {
  previous: path.join(
    work,
    "apps/api/test/s2-g26-source-shadow-esa-wp02d.integration.test.ts",
  ),
  current: path.join(
    work,
    "apps/api/test/s2-g26-source-shadow-esa-wp02f.integration.test.ts",
  ),
  helper: path.join(
    work,
    "apps/api/test/s2-esa-wp02f-synthetic-http-provider.mjs",
  ),
  source: path.join(root, "scripts/s2-esa/wp02f-synthetic-http-provider.mjs"),
  prep: path.join(
    root,
    "reports/local/esa/WP02F-ISOLATED-HTTP-TEST-PREPARATION-20261110.json",
  ),
};
const read = async (key) => readFile(files[key]);

test("WP02F comes from immutable WP02D and is not G267/B/C/D results reuse", async () => {
  const original = await read("previous");
  const current = await read("current");
  const meta = JSON.parse(await read("prep"));
  assert.equal(
    sha(original),
    "17296c65dabbea0a58580cab1b6fed1e77db0b1fe8189f44399d5908a97abcbd",
  );
  assert.equal(meta.sourceWP02DTestSha256, sha(original));
  assert.equal(meta.newWP02FTestSha256, sha(current));
  assert.equal(meta.targetDb, "akp_s2_esa_wp02f_http");
  assert.equal(meta.targetBucket, "s2-esa-wp02f-http-lab");
  assert.equal(meta.expectedCohortSize, 60);
  assert.equal(meta.realModelCalls, 0);
  assert.equal(meta.releaseGateAccepted, false);
});

test("the G249 HTTP branch has no native Ollama provider or live model target", async () => {
  const current = (await read("current")).toString("utf8");
  const first = current.indexOf("      if (g249WriterHttp) {");
  const second = current.indexOf("      app = buildServer({", first);
  assert.ok(first > 0 && second > first);
  const block = current.slice(first, second);
  assert.ok(block.includes("makeSyntheticHttpWriterResponse({"));
  assert.ok(block.includes('model: "wp02f-synthetic-writer"'));
  assert.ok(block.includes('id: "s2:wp02f-synthetic-http-only"'));
  assert.ok(
    block.includes('process.env.AKP_S2_WP02F_SYNTHETIC_PROVIDER !== "1"'),
  );
  assert.ok(
    block.includes("process.env.AKP_S2_G249_PRIVATE_OLLAMA !== undefined"),
  );
  // The frozen private fixture predates the provider rename; reject both names.
  assert.equal(block.includes("new PinnedOllamaAnswerWriter("), false);
  assert.equal(block.includes("new S2PinnedLocalOllamaWriter("), false);
  assert.equal(
    block.includes("native.generate") &&
      block.includes("lastSyntheticFaultKind"),
    true,
  );
});

test("G249 retains real Context/Writer bearer authentication and cross-vault denial", async () => {
  const current = (await read("current")).toString("utf8");
  assert.ok(current.includes('base + "/v1/context"'));
  assert.ok(
    current.includes('base + "/v1/s2/source-discovery/generate-audit"'),
  );
  assert.ok(current.includes('Authorization: "Bearer " + credential'));
  assert.ok(current.includes('Authorization: "Bearer " + borrowed.wrongToken'));
  assert.ok(current.includes("scopeCases).toHaveLength(2)"));
  assert.ok(current.includes("unexpectedModelCalls === 0"));
  assert.ok(current.includes("expectedSourceRecall"));
  assert.ok(current.includes("actorPacketBound"));
  assert.ok(current.includes("limit: 4,"));
  assert.ok(current.includes("G249_FROZEN_CORPUS_NOT_READY"));
  assert.ok(current.includes("G249_UNEXPECTED_CASE_COUNT"));
  assert.ok(current.includes('fileBase + "20261110.ndjson"'));
  assert.ok(current.includes('flag: "wx"'));
});

test("private synthetic provider helper is exactly copied, not modified by the HTTP fixture", async () => {
  const a = await read("helper");
  const b = await read("source");
  assert.equal(sha(a), sha(b));
  assert.equal(a.compare(b), 0);
});

test("G249 HTTP NDJSON preserves each specific error, zero real calls, and non-admission", async () => {
  const current = (await read("current")).toString("utf8");
  assert.ok(current.includes("syntheticScenariosByCall"));
  assert.ok(current.includes("unknownCitationClaims"));
  assert.ok(current.includes("actorAbsentFromClaimClaims"));
  assert.ok(current.includes("malformedClaimCount"));
  assert.ok(current.includes("sourceMisattribution = observations.some("));
  assert.ok(
    current.includes("o.wrongOriginalCitation || o.actorMissingFromClaim > 0"),
  );
  assert.ok(current.includes("realModelCalls: 0"));
  assert.ok(current.includes("syntheticProviderOnly: true"));
  assert.ok(current.includes('model: "wp02f-synthetic-writer"'));
  assert.ok(current.includes("independentSemanticGold: false"));
  assert.ok(current.includes("noProductionAdmission: true"));
  assert.ok(current.includes("rows.every((r) => r.realModelCalls === 0)"));
});
