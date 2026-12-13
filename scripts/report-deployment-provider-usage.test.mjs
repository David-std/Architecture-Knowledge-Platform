import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildReport,
  configuredProviders,
  endpointResidency,
  parseEnvFile,
  renderMarkdown,
} from "./report-deployment-provider-usage.mjs";

const row = (rows, capability, provider) =>
  rows.find(
    (entry) => entry.capability === capability && entry.provider === provider,
  );

test("an empty configuration turns every optional provider off", () => {
  const rows = configuredProviders({}, null);
  for (const entry of rows)
    assert.ok(
      ["NO", "NOT_QUERIED", "DATA_DEPENDENT"].includes(entry.configured),
      `${entry.capability}/${entry.provider} is ${entry.configured}`,
    );
  assert.equal(row(rows, "ocr", "tesseract-ocr").configured, "NOT_QUERIED");
});

test("explicit configuration is reported without its values", async () => {
  const secret = "sk-test-0123456789abcdef";
  const env = {
    AKP_EVIDENCE_VERIFIER_PROVIDER: "cross-encoder-reader",
    AKP_EVIDENCE_READER_BASE_URL: "https://reader.private-host.example/v1",
    AKP_EVIDENCE_READER_API_KEY: secret,
    AKP_QUERY_TRANSFORM_PROVIDER: "openai-compatible-translation",
    AKP_QUERY_TRANSLATION_BASE_URL: "http://127.0.0.1:11434",
    AKP_CODE_GRAPH_ENABLED: "true",
    AKP_GRAPHIFY_EXECUTABLE: "D:\\tools\\someone\\graphify.exe",
    AKP_ANSWER_ENABLED: "true",
    AKP_ANSWER_WRITER_PROVIDER: "anthropic",
  };
  const extractor = {
    adapters: [
      { adapter: "tesseract-ocr", status: "CONFIGURED" },
      { adapter: "docling", status: "CAPABILITY_NOT_CONFIGURED" },
    ],
  };
  const rows = configuredProviders(env, extractor);
  assert.equal(
    row(rows, "reader", "openai-compatible-reader").configured,
    "YES",
  );
  assert.match(
    row(rows, "reader", "openai-compatible-reader").detail,
    /REMOTE/,
  );
  assert.equal(
    row(rows, "translation", "openai-compatible-translation").configured,
    "YES",
  );
  assert.equal(row(rows, "code-graph", "graphify").configured, "YES");
  assert.equal(
    row(rows, "model-route", "anthropic-answer-writer").configured,
    "YES",
  );
  assert.equal(row(rows, "ocr", "tesseract-ocr").configured, "YES");
  assert.equal(row(rows, "extraction", "docling").configured, "NO");

  const markdown = renderMarkdown({
    generatedAt: "2026-01-01T00:00:00.000Z",
    sources: ["test"],
    configured: rows,
    activation: null,
  });
  assert.doesNotMatch(markdown, /sk-test|private-host|someone|127\.0\.0\.1/u);
});

test("process environment is read only for AKP_ keys and only when asked", async () => {
  const report = await buildReport(
    { envFiles: [], processEnv: true, extractorUrl: null, apiUrl: null },
    { AKP_BGE_RERANK_ENABLED: "true", HOME: "/home/someone" },
  );
  assert.equal(
    row(report.configured, "reranker", "local-bge-reranker-v2-m3-relevance")
      .configured,
    "YES",
  );
  assert.doesNotMatch(JSON.stringify(report), /someone/u);
  const isolated = await buildReport(
    { envFiles: [], processEnv: false, extractorUrl: null, apiUrl: null },
    { AKP_BGE_RERANK_ENABLED: "true" },
  );
  assert.equal(
    row(isolated.configured, "reranker", "local-bge-reranker-v2-m3-relevance")
      .configured,
    "NO",
  );
});

test("env files and endpoints are parsed conservatively", () => {
  assert.deepEqual(parseEnvFile("# comment\nAKP_A=1\n# AKP_B=2\nAKP_C='x'\n"), {
    AKP_A: "1",
    AKP_C: "x",
  });
  assert.equal(endpointResidency("http://localhost:8090"), "LOCAL_NETWORK");
  assert.equal(endpointResidency("https://api.example.com"), "REMOTE");
  assert.equal(endpointResidency("not a url"), "INVALID");
  assert.equal(endpointResidency(""), null);
});
