import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  freezeS2AtomicNativeWriter,
  observeS2AtomicNativeWriter,
} from "@akp/evaluation";
import { AnthropicAnswerWriter } from "../src/answer-writer-anthropic.js";

const sha = (v: string | Uint8Array) =>
  createHash("sha256").update(v).digest("hex");
const COMMIT = "a".repeat(40);
const MODEL = "hosted-model-a";
const doc =
  "# Note\n\nClean applies when a high-value policy must survive framework changes.\n";
const passage =
  "Clean applies when a high-value policy must survive framework changes.";

function frozen(writer: AnthropicAnswerWriter) {
  const bytes = new TextEncoder().encode(doc);
  const fileSha256 = sha(bytes);
  const start = doc.indexOf(passage);
  const question = "When does Clean apply?";
  return freezeS2AtomicNativeWriter({
    case: {
      caseKeySha256: sha("en\0" + question),
      caseManifestSha256: sha("test"),
      sourceManifestSha256: sha(fileSha256),
      executedCommitSha: COMMIT,
      sourceFamilySha256: sha(fileSha256),
      language: "en",
      question,
      model: writer.model,
      modelDigestSha256: writer.modelDigestSha256,
      systemPrompt: "Answer only from the sections.",
      temperature: 0,
      seed: 1,
      maxTokens: 384,
      passages: [
        {
          id: "SECTION1",
          text: passage,
          original: {
            documentKeySha256: fileSha256,
            fileSha256,
            startUtf16: start,
            endUtf16: start + passage.length,
          },
        },
      ],
    },
    originals: [
      {
        documentKeySha256: fileSha256,
        fileSha256,
        fileBytes: bytes,
        bodyStartUtf16: 0,
        bodyEndUtf16: doc.length,
      },
    ],
    contextTokens: 16384,
    maxOutputTokens: 384,
    disableThinking: true,
    answerContract: "CANONICAL_CLAIMS",
    schemaFieldOrder: "STATEMENTS_FIRST",
  });
}

function fakeClient(reply: Record<string, unknown>, seen: unknown[] = []) {
  return {
    beta: {
      messages: {
        create: async (params: unknown) => {
          seen.push(params);
          return reply;
        },
      },
    },
  } as never;
}

const okReply = (text: string, stop = "end_turn") => ({
  stop_reason: stop,
  content: [{ type: "text", text }],
  usage: { input_tokens: 900, output_tokens: 40 },
});

describe("AnthropicAnswerWriter", () => {
  it("translates the frozen request and passes the unchanged observer", async () => {
    const seen: any[] = [];
    const answer = JSON.stringify({
      statements: [{ text: passage, citationId: "SECTION1" }],
      abstained: false,
    });
    const writer = new AnthropicAnswerWriter({
      model: MODEL,
      codeCommitSha: COMMIT,
      client: fakeClient(okReply(answer), seen),
    });
    const f = frozen(writer);
    const response = await writer.generate(f.requestBytes);
    const obs = observeS2AtomicNativeWriter(f.freeze, f.requestBytes, response);
    expect(obs.status).toBe("STRUCTURALLY_VALID");
    expect(obs.statements.map((s) => s.citationId)).toEqual(["SECTION1"]);
    const params = seen[0];
    expect(params.model).toBe(MODEL);
    expect(params.system).toContain("Answer only from the sections.");
    expect(params.messages).toHaveLength(1);
    expect(params.messages[0].content).toContain(passage);
    expect(params.output_config.format.type).toBe("json_schema");
    expect(params.output_config.format.schema.required).toContain("statements");
    expect(params.fallbacks).toBe("default");
  });

  it("an invented citation is still rejected by the observer", async () => {
    const writer = new AnthropicAnswerWriter({
      model: MODEL,
      codeCommitSha: COMMIT,
      client: fakeClient(
        okReply(
          JSON.stringify({
            statements: [{ text: "x", citationId: "SECTION9" }],
            abstained: false,
          }),
        ),
      ),
    });
    const f = frozen(writer);
    const obs = observeS2AtomicNativeWriter(
      f.freeze,
      f.requestBytes,
      await writer.generate(f.requestBytes),
    );
    expect(obs.status).toBe("REJECTED");
  });

  it("throws on refusal or truncation so the route answers 503", async () => {
    for (const stop of ["refusal", "max_tokens"]) {
      const writer = new AnthropicAnswerWriter({
        model: MODEL,
        codeCommitSha: COMMIT,
        client: fakeClient(okReply("{}", stop)),
      });
      await expect(
        writer.generate(frozen(writer).requestBytes),
      ).rejects.toThrow("NOT_COMPLETED");
    }
  });

  it("refuses a frozen request for another model and unsafe configuration", async () => {
    const a = new AnthropicAnswerWriter({
      model: MODEL,
      codeCommitSha: COMMIT,
      client: fakeClient(okReply("{}")),
    });
    const b = new AnthropicAnswerWriter({
      model: "hosted-model-b",
      codeCommitSha: COMMIT,
      client: fakeClient(okReply("{}")),
    });
    await expect(a.generate(frozen(b).requestBytes)).rejects.toThrow(
      "MODEL_MISMATCH",
    );
    expect(
      () =>
        new AnthropicAnswerWriter({
          model: "Bad Model!",
          codeCommitSha: COMMIT,
        }),
    ).toThrow("UNSAFE_MODEL_NAME");
    expect(
      () => new AnthropicAnswerWriter({ model: MODEL, codeCommitSha: "abc" }),
    ).toThrow("COMMIT_REQUIRED");
  });
});
