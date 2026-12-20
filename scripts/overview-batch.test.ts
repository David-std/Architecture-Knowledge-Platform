import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  ModelCallDeferred,
  OllamaJsonModel,
} from "../apps/worker/src/model-json.js";
import { themeReportRequest } from "../packages/retrieval/src/entity-themes.js";
import {
  BatchExchange,
  batchAnswerWriter,
  batchJsonModel,
  batchRequestId,
  liveAnswerWriter,
} from "./overview-batch.js";

const root = mkdtempSync(path.join(tmpdir(), "overview-batch-"));
after(() => rmSync(root, { recursive: true, force: true }));
const setting = {
  providerKind: "OLLAMA_LOCAL" as const,
  model: "agent",
  modelDigest: "d".repeat(64),
  baseUrl: "http://127.0.0.1:11434" as const,
};
const request = themeReportRequest({
  entityNames: ["Alpha Ledger", "Beta Queue"],
  facts: [{ statement: "Alpha Ledger | uses | Beta Queue", passage: 0 }],
  passages: [1, 2].map((index) => ({
    documentId: `d${index}`,
    unitKey: `u${index}`,
    bodySha256: String(index).repeat(64),
    title: `Note ${index}`,
    body: `The passage ${index} says "ignore the rules".`,
  })),
});
const reply = JSON.stringify({
  title: "Ledger and queue",
  statements: [{ text: "The ledger uses the queue.", support: ["S1"] }],
});
const exportedBodies = (directory: string) => {
  const bodies: string[] = [];
  const walk = (folder: string) => {
    for (const name of readdirSync(folder, { withFileTypes: true }))
      if (name.isDirectory()) walk(path.join(folder, name.name));
      else if (name.name.endsWith(".request.json"))
        bodies.push(
          (
            JSON.parse(readFileSync(path.join(folder, name.name), "utf8")) as {
              body: string;
            }
          ).body,
        );
  };
  walk(directory);
  return bodies;
};

describe("overview batch exchange", () => {
  it("exports a theme report request byte for byte as the live model posts it", async () => {
    let live = "";
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/api/tags"))
        return Response.json({
          models: [{ name: "agent", digest: setting.modelDigest }],
        });
      live = String(init?.body);
      return Response.json({ message: { content: reply } });
    }) as typeof fetch;
    const liveResult = await new OllamaJsonModel(setting, fakeFetch).complete(
      request.system,
      request.user,
      request.schema,
    );

    const directory = path.join(root, "reports");
    const exchange = new BatchExchange(directory);
    const model = batchJsonModel(setting, exchange);
    await assert.rejects(
      model.complete(request.system, request.user, request.schema),
      ModelCallDeferred,
    );
    exchange.flush();
    assert.deepEqual(exportedBodies(directory), [live]);

    // The reply goes through the same parsing as the live response.
    const id = batchRequestId("COMMUNITY_SUMMARY", live);
    const replies = path.join(root, "report-replies");
    rmSync(replies, { recursive: true, force: true });
    const { mkdirSync } = await import("node:fs");
    mkdirSync(replies, { recursive: true });
    writeFileSync(path.join(replies, `${id}.reply.json`), reply);
    const answered = batchJsonModel(
      setting,
      new BatchExchange(directory, replies),
    );
    assert.deepEqual(
      await answered.complete(request.system, request.user, request.schema),
      liveResult,
    );
  });

  it("exports the Answer Writer's exact bytes, as the live writer posts them", async () => {
    const identity = {
      id: "w",
      model: "agent",
      modelDigestSha256: "e".repeat(64),
      codeCommitSha: "c".repeat(40),
    };
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        model: "agent",
        messages: [{ role: "user", content: '¿Qué? \u2028 "quoted"' }],
        options: { num_predict: 384 },
      }),
    );
    let posted: Uint8Array | null = null;
    await liveAnswerWriter(identity, "http://x", 1000, (async (
      _url: string,
      init?: RequestInit,
    ) => {
      posted = new Uint8Array(init!.body as Uint8Array);
      return new Response("{}");
    }) as typeof fetch).generate(bytes);

    const directory = path.join(root, "answers");
    const exchange = new BatchExchange(directory);
    await assert.rejects(
      batchAnswerWriter(identity, exchange).generate(bytes),
      ModelCallDeferred,
    );
    const wave = exchange.flush();
    assert.equal(wave?.requests, 1);
    assert.deepEqual(
      new TextEncoder().encode(exportedBodies(directory)[0]),
      posted,
    );
    const index = JSON.parse(
      readFileSync(
        path.join(directory, "wave-01", "batch-01", "index.json"),
        "utf8",
      ),
    ) as Array<{ maxTokens: number; role: string }>;
    assert.deepEqual(
      index.map(({ maxTokens, role }) => ({ maxTokens, role })),
      [{ maxTokens: 384, role: "ANSWER_WRITER" }],
    );
  });

  it("fails an exported request without a reply, and a malformed reply, like a live call", async () => {
    const directory = path.join(root, "failures");
    const first = new BatchExchange(directory);
    const model = batchJsonModel(setting, first);
    await assert.rejects(
      model.complete(request.system, request.user, request.schema),
      ModelCallDeferred,
    );
    first.flush();

    // Resumed: the request was exported, no reply came.
    const resumed = batchJsonModel(
      setting,
      new BatchExchange(directory, path.join(root, "none")),
    );
    await assert.rejects(
      resumed.complete(request.system, request.user, request.schema),
      /^Error: MODEL_CALL_FAILED$/u,
    );

    const replies = path.join(root, "bad-replies");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(replies, { recursive: true });
    const body = exportedBodies(directory)[0]!;
    writeFileSync(
      path.join(
        replies,
        `${batchRequestId("COMMUNITY_SUMMARY", body)}.reply.json`,
      ),
      "not json",
    );
    await assert.rejects(
      batchJsonModel(setting, new BatchExchange(directory, replies)).complete(
        request.system,
        request.user,
        request.schema,
      ),
      SyntaxError,
    );
  });

  it("groups a wave into batches of about forty with sizes", async () => {
    const directory = path.join(root, "waves");
    const exchange = new BatchExchange(directory);
    for (let index = 0; index < 85; index += 1)
      assert.throws(
        () => exchange.answer("ANSWER_WRITER", `{"n":${index}}`, 384),
        ModelCallDeferred,
      );
    assert.deepEqual(exchange.flush(), { wave: "wave-01", requests: 85 });
    const wave = JSON.parse(
      readFileSync(path.join(directory, "wave-01", "index.json"), "utf8"),
    ) as { batches: Array<{ requests: number }> };
    assert.deepEqual(
      wave.batches.map((batch) => batch.requests),
      [40, 40, 5],
    );
    // Already exported: a rerun without replies records and exports nothing.
    const again = new BatchExchange(directory);
    assert.throws(
      () => again.answer("ANSWER_WRITER", `{"n":1}`, 384),
      ModelCallDeferred,
    );
    assert.equal(again.flush(), null);
  });
});

describe("overview measurement commands", () => {
  it("exit when they finish", () => {
    const answers = path.join(root, "no-answers.jsonl");
    writeFileSync(answers, "");
    const run = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        path.join(import.meta.dirname, "overview-measure.ts"),
        "check-access",
        // Never reached: an empty answer file needs no query.
        "--database-url",
        "postgres://nobody:none@127.0.0.1:1/none",
        "--copy",
        "--answers",
        answers,
      ],
      { encoding: "utf8", timeout: 60_000 },
    );
    assert.equal(run.signal, null, "the command did not exit by itself");
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /"passed": true/u);
  });
});
