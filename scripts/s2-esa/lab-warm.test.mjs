import test from "node:test";
import assert from "node:assert/strict";
import {
  prepareSyntheticWarmup,
  assertPinnedTags,
  assertPrivateModelResident,
} from "./lab-warm.mjs";

const sha = "845dbda0ea48ed749caafd9e6037047aa19acfcfd82e704d7ca97d631a0b697e";
const writer = () => ({
  model: "qwen2.5:7b-instruct",
  stream: false,
  think: false,
  format: {
    type: "object",
    additionalProperties: false,
    properties: {
      statements: {
        type: "array",
        items: { type: "string", enum: ["SECTION1"] },
      },
    },
  },
  options: { temperature: 0, seed: 62028, num_ctx: 4096, num_predict: 384 },
  messages: [{ role: "user", content: "PRIVATE_SOURCE_DO_NOT_FORWARD" }],
});

test("warmup keeps model, context, format, keep_alive but never sends SOURCE", () => {
  const w = writer();
  const p = prepareSyntheticWarmup(w, "35m");
  assert.equal(p.model, w.model);
  assert.equal(p.options.num_ctx, 4096);
  assert.deepEqual(p.format, w.format);
  assert.equal(p.keep_alive, "35m");
  assert.equal(p.options.num_predict, 1);
  assert.equal(p.think, false);
  assert.equal(p.stream, false);
  assert.equal(
    JSON.stringify(p).includes("PRIVATE_SOURCE_DO_NOT_FORWARD"),
    false,
  );
  assert.equal(w.messages[0].content, "PRIVATE_SOURCE_DO_NOT_FORWARD");
});

test("rejects incompatible keep alive and non-deterministic Writer options", () => {
  assert.throws(
    () => prepareSyntheticWarmup({ ...writer(), keep_alive: "2m" }, "35m"),
    /KEEP_ALIVE_MISMATCH/,
  );
  assert.throws(
    () =>
      prepareSyntheticWarmup(
        {
          ...writer(),
          options: {
            ...writer().options,
            temperature: 0.5,
          },
        },
        "35m",
      ),
    /UNPINNED_WRITER_PARAMETERS/,
  );
  assert.throws(
    () => prepareSyntheticWarmup({ ...writer(), think: true }, "35m"),
    /UNSUPPORTED_WRITER_TRANSPORT/,
  );
});

test("untrusted source data cannot hide in the warmup JSON schema", () => {
  assert.throws(
    () =>
      prepareSyntheticWarmup(
        {
          ...writer(),
          format: {
            type: "object",
            description: "PRIVATE_SOURCE_DO_NOT_FORWARD",
          },
        },
        "35m",
      ),
    /INVALID_WRITER_FORMAT/,
  );
  assert.throws(
    () =>
      prepareSyntheticWarmup(
        {
          ...writer(),
          format: {
            type: "object",
            properties: {
              text: { type: "string", enum: ["PRIVATE_SOURCE_DO_NOT_FORWARD"] },
            },
          },
        },
        "35m",
      ),
    /INVALID_WRITER_FORMAT/,
  );
});

test("pin must match immutable model digest", () => {
  const tags = { models: [{ name: "qwen2.5:7b-instruct", digest: sha }] };
  assert.equal(assertPinnedTags(tags, "qwen2.5:7b-instruct", sha), true);
  assert.throws(
    () => assertPinnedTags(tags, "qwen2.5:7b-instruct", "0".repeat(64)),
    /MODEL_DIGEST_NOT_PINNED/,
  );
});

test("must observe resident model at exact writer context", () => {
  const ps = {
    models: [
      { name: "qwen2.5:7b-instruct", digest: sha, context_length: 4096 },
    ],
  };
  assert.deepEqual(
    assertPrivateModelResident(ps, "qwen2.5:7b-instruct", sha, 4096),
    {
      contextLength: 4096,
      loadedModelDigest: sha,
    },
  );
  assert.throws(
    () => assertPrivateModelResident(ps, "qwen2.5:7b-instruct", sha, 8192),
    /CONTEXT_NOT_RESIDENT_AT_WRITER_SIZE/,
  );
  assert.throws(
    () =>
      assertPrivateModelResident(
        { models: [] },
        "qwen2.5:7b-instruct",
        sha,
        4096,
      ),
    /MODEL_NOT_RESIDENT_AFTER_WARMUP/,
  );
  assert.throws(
    () =>
      assertPrivateModelResident(
        {
          models: [
            {
              name: "qwen2.5:7b-instruct",
              digest: sha,
            },
          ],
        },
        "qwen2.5:7b-instruct",
        sha,
        4096,
      ),
    /CONTEXT_NOT_RESIDENT_AT_WRITER_SIZE/,
  );
});
