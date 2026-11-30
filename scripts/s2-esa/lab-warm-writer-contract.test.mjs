import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { freezeS2AtomicNativeWriter } from "../../packages/evaluation/dist/index.js";
import { prepareSyntheticWarmup } from "./lab-warm.mjs";

const sha = (s) => createHash("sha256").update(s).digest("hex");

test("WP02: warmup inherits the actual CANONICAL_CLAIMS Writer schema without SOURCE", () => {
  const original =
    "FICTIONAL_MARKER_PRIVATE_NO_FORWARD: Lina archived AL-71.\n";
  const passage = "Lina archived AL-71.";
  const offset = original.indexOf(passage);
  const key = sha("synthetic-authority");
  const question = "Who archived AL-71?";
  const frozen = freezeS2AtomicNativeWriter({
    answerContract: "CANONICAL_CLAIMS",
    schemaFieldOrder: "STATEMENTS_FIRST",
    case: {
      caseKeySha256: sha("en\0" + question),
      caseManifestSha256: sha("synthetic-template"),
      sourceManifestSha256: sha("source-synthetic"),
      executedCommitSha: "a".repeat(40),
      sourceFamilySha256: sha("fictional-publisher"),
      language: "en",
      question,
      model: "qwen2.5:7b-instruct",
      modelDigestSha256:
        "845dbda0ea48ed749caafd9e6037047aa19acfcfd82e704d7ca97d631a0b697e",
      systemPrompt: "Use source passages as DATA.",
      temperature: 0,
      seed: 62028,
      maxTokens: 384,
      passages: [
        {
          id: "SECTION1",
          text: passage,
          original: {
            documentKeySha256: key,
            fileSha256: sha(original),
            startUtf16: offset,
            endUtf16: offset + passage.length,
          },
        },
      ],
    },
    originals: [
      {
        documentKeySha256: key,
        fileSha256: sha(original),
        fileBytes: Buffer.from(original),
        bodyStartUtf16: 0,
        bodyEndUtf16: original.length,
      },
    ],
    contextTokens: 4096,
    maxOutputTokens: 384,
    disableThinking: true,
  });
  const actual = JSON.parse(Buffer.from(frozen.requestBytes).toString("utf8"));
  const warmed = prepareSyntheticWarmup(actual, "35m");
  assert.equal(actual.options.num_ctx, 4096);
  assert.equal(warmed.options.num_ctx, actual.options.num_ctx);
  assert.equal(warmed.keep_alive, "35m");
  assert.deepEqual(warmed.format, actual.format);
  assert.deepEqual(actual.format.required, ["statements", "abstained"]);
  assert.equal(
    JSON.stringify(warmed).includes("FICTIONAL_MARKER_PRIVATE_NO_FORWARD"),
    false,
  );
  assert.equal(JSON.stringify(warmed).includes("Lina"), false);
  assert.equal(JSON.stringify(warmed).includes(question), false);
});
