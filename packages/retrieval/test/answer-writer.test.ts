import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  freezeAnswerWriter,
  observeAnswerWriter,
} from "../src/answer-writer.js";
const sha = (s: string | Uint8Array) =>
  createHash("sha256").update(s).digest("hex");
const source =
  "ARCHIVE: Elian Sora approved the fixed order on 2024-05-01.\n" +
  "ARCHIVE: The next order is pending review.\n";
const sample = "Elian Sora approved the fixed order on 2024-05-01.";
const start = source.indexOf(sample);
const key = sha("document-vault-revision");
const question = "Who approved the fixed order?";
const fixture = (
  answerContract?: "CANONICAL_CLAIMS" | "CLAIMS_ONLY",
  promptGuidance?: "SOURCE_ATOMIC_V2",
  schemaFieldOrder?: "STATEMENTS_FIRST",
) =>
  freezeAnswerWriter({
    answerContract,
    promptGuidance,
    schemaFieldOrder,
    case: {
      caseKeySha256: sha("en\0" + question),
      caseManifestSha256: sha("manifest"),
      sourceManifestSha256: sha("sources"),
      executedCommitSha: "a".repeat(40),
      sourceFamilySha256: sha("publisher"),
      language: "en",
      question,
      model: "qwen2.5:7b-instruct",
      modelDigestSha256: sha("model"),
      systemPrompt: "Only report verified source claims.",
      temperature: 0,
      seed: 27,
      maxTokens: 256,
      passages: [
        {
          id: "SECTION1",
          text: sample,
          original: {
            documentKeySha256: key,
            fileSha256: sha(source),
            startUtf16: start,
            endUtf16: start + sample.length,
          },
        },
      ],
    },
    originals: [
      {
        documentKeySha256: key,
        fileSha256: sha(source),
        fileBytes: Buffer.from(source),
        bodyStartUtf16: 0,
        bodyEndUtf16: source.length,
      },
    ],
    contextTokens: 8192,
    maxOutputTokens: 384,
    disableThinking: true,
  });
const response = (
  payload: unknown,
  opts: {
    done?: boolean;
    reason?: string;
    prompt?: number;
    outerContent?: string;
  } = {},
) =>
  Buffer.from(
    JSON.stringify({
      model: "qwen2.5:7b-instruct",
      done: opts.done ?? true,
      done_reason: opts.reason ?? "stop",
      prompt_eval_count: opts.prompt ?? 220,
      eval_count: 42,
      message: {
        role: "assistant",
        content: opts.outerContent ?? JSON.stringify(payload),
      },
    }),
  );
const run = (payload: unknown, opts: Parameters<typeof response>[1] = {}) => {
  const frozen = fixture();
  return observeAnswerWriter(
    frozen.freeze,
    frozen.requestBytes,
    response(payload, opts),
  );
};
describe("S2 provider-generated atomic Writer strict original-SOURCE custody", () => {
  it("keeps the baseline Writer prompt and original SOURCE frozen without the V2 opt-in", () => {
    const before = fixture("CANONICAL_CLAIMS");
    const after = fixture("CANONICAL_CLAIMS");
    const b = JSON.parse(Buffer.from(before.requestBytes).toString("utf8")) as {
      messages: Array<{ content: string }>;
      format: { required: string[]; properties: Record<string, unknown> };
    };
    expect(before.freeze.promptGuidance).toBe("BASELINE");
    expect(before.freeze.exactRequestSha256).toBe(
      after.freeze.exactRequestSha256,
    );
    expect(before.freeze.releaseGateAccepted).toBe(false);
    expect(b.format.required).toEqual(["statements", "abstained"]);
    expect(b.messages[1]?.content).not.toContain(
      "Source-faithful answerability check",
    );
  });
  it("enables domain-neutral atomic guidance only by explicit opt-in without changing sources, authority or JSON schema", () => {
    const baseline = fixture("CANONICAL_CLAIMS");
    const guided = fixture("CANONICAL_CLAIMS", "SOURCE_ATOMIC_V2");
    const b = JSON.parse(
      Buffer.from(baseline.requestBytes).toString("utf8"),
    ) as {
      messages: Array<{ content: string }>;
      format: unknown;
    };
    const g = JSON.parse(Buffer.from(guided.requestBytes).toString("utf8")) as {
      messages: Array<{ content: string }>;
      format: unknown;
    };
    expect(guided.freeze.promptGuidance).toBe("SOURCE_ATOMIC_V2");
    expect(guided.freeze.answerContract).toBe("CANONICAL_CLAIMS");
    expect(guided.freeze.exactSourcePassages).toEqual(
      baseline.freeze.exactSourcePassages,
    );
    expect(g.format).toEqual(b.format);
    expect(g.messages[1]?.content).toContain(
      "Source-faithful answerability check",
    );
    expect(g.messages[1]?.content).toContain("If a requested actor, date");
    expect(guided.freeze.exactRequestSha256).not.toBe(
      baseline.freeze.exactRequestSha256,
    );
    expect(guided.freeze.releaseGateAccepted).toBe(false);
    const abstention = {
      statements: [],
      abstained: true,
    };
    expect(
      observeAnswerWriter(
        guided.freeze,
        guided.requestBytes,
        response(abstention),
      ),
    ).toMatchObject({
      status: "STRUCTURALLY_VALID",
      abstained: true,
      allClaimsSemanticallyVerified: false,
      releaseGateAccepted: false,
    });
  });
  it("keeps canonical field order stable by default, but offers explicit statements-first constrained decoding", () => {
    const baseline = fixture("CANONICAL_CLAIMS");
    const ordered = fixture("CANONICAL_CLAIMS", undefined, "STATEMENTS_FIRST");
    const b = JSON.parse(
      Buffer.from(baseline.requestBytes).toString("utf8"),
    ) as {
      format: { required: string[]; properties: Record<string, unknown> };
      messages: unknown[];
    };
    const g = JSON.parse(
      Buffer.from(ordered.requestBytes).toString("utf8"),
    ) as {
      format: { required: string[]; properties: Record<string, unknown> };
      messages: unknown[];
    };
    expect(baseline.freeze.schemaFieldOrder).toBe("BASELINE");
    expect(ordered.freeze.schemaFieldOrder).toBe("STATEMENTS_FIRST");
    expect(Object.keys(b.format.properties)).toEqual([
      "abstained",
      "statements",
    ]);
    expect(Object.keys(g.format.properties)).toEqual([
      "statements",
      "abstained",
    ]);
    expect(g.format.required).toEqual(b.format.required);
    expect(g.messages).toEqual(b.messages);
    expect(ordered.freeze.exactSourcePassages).toEqual(
      baseline.freeze.exactSourcePassages,
    );
    expect(ordered.freeze.exactRequestSha256).not.toBe(
      baseline.freeze.exactRequestSha256,
    );
    expect(ordered.freeze.releaseGateAccepted).toBe(false);
    expect(
      observeAnswerWriter(
        ordered.freeze,
        ordered.requestBytes,
        response({
          statements: [{ text: sample, citationId: "SECTION1" }],
          abstained: false,
        }),
      ),
    ).toMatchObject({
      status: "STRUCTURALLY_VALID",
      allClaimsSemanticallyVerified: false,
      releaseGateAccepted: false,
    });
  });
  it("takes out the label of a passage that a model wrote in its text", () => {
    const f = fixture("CLAIMS_ONLY");
    const observed = observeAnswerWriter(
      f.freeze,
      f.requestBytes,
      response({
        statements: [
          { text: `${sample} (SECTION1)`, citationId: "SECTION1" },
          { text: "It was fixed. SECTION1 1", citationId: "SECTION1" },
          { text: "SECTION12 is another word.", citationId: "SECTION1" },
        ],
      }),
    );
    expect(observed.statements.map(({ text }) => text)).toEqual([
      sample,
      "It was fixed.",
      "SECTION12 is another word.",
    ]);
  });
  it("refuses statements-first on the duplicated-answer contract", () => {
    expect(() => fixture(undefined, undefined, "STATEMENTS_FIRST")).toThrow(
      "ANSWER_WRITER_CLAIMS_FIRST_REQUIRES_CANONICAL_CONTRACT",
    );
  });
  it("accepts claims-only source-bound citations and derives abstention without a model bool", () => {
    const f = fixture("CLAIMS_ONLY");
    const request = JSON.parse(Buffer.from(f.requestBytes).toString("utf8"));
    expect(f.freeze.answerContract).toBe("CLAIMS_ONLY");
    expect(request.format.required).toEqual(["statements"]);
    expect(Object.keys(request.format.properties)).toEqual(["statements"]);
    const positive = observeAnswerWriter(
      f.freeze,
      f.requestBytes,
      response({ statements: [{ text: sample, citationId: "SECTION1" }] }),
    );
    expect(positive).toMatchObject({
      status: "STRUCTURALLY_VALID",
      abstained: false,
      answerText: sample,
      statements: [
        {
          text: sample,
          citationId: "SECTION1",
          startUtf16: 0,
          endUtf16: sample.length,
        },
      ],
      allClaimsSemanticallyVerified: false,
      releaseGateAccepted: false,
    });
    const negative = observeAnswerWriter(
      f.freeze,
      f.requestBytes,
      response({ statements: [] }),
    );
    expect(negative).toMatchObject({
      status: "STRUCTURALLY_VALID",
      abstained: true,
      answerText: "",
      statements: [],
      releaseGateAccepted: false,
    });
  });
  it("rejects hidden content, forbidden bool and unauthorized citations on claims-only protocol", () => {
    const f = fixture("CLAIMS_ONLY");
    for (const payload of [
      { statements: [], abstained: true },
      { statements: [], answerText: "leak" },
      { statements: [{ text: sample, citationId: "SECTION2" }] },
      { statements: [{ text: "", citationId: "SECTION1" }] },
    ]) {
      const observed = observeAnswerWriter(
        f.freeze,
        f.requestBytes,
        response(payload),
      );
      expect(observed.status).toBe("REJECTED");
      expect(observed.releaseGateAccepted).toBe(false);
    }
    expect(() => fixture("CLAIMS_ONLY", "SOURCE_ATOMIC_V2")).toThrow(
      "ANSWER_WRITER_CLAIMS_ONLY_REQUIRES_BASELINE_GUIDANCE",
    );
    expect(() => fixture("CLAIMS_ONLY", undefined, "STATEMENTS_FIRST")).toThrow(
      "ANSWER_WRITER_CLAIMS_FIRST_REQUIRES_CANONICAL_CONTRACT",
    );
  });
  it("freezes exact source spans and SECTION citations without implicit admission", () => {
    const f = fixture();
    const request = JSON.parse(Buffer.from(f.requestBytes).toString("utf8"));
    expect(request.format.required).toEqual([
      "answerText",
      "statements",
      "abstained",
    ]);
    expect(
      request.format.properties.statements.items.properties.citationId.enum,
    ).toEqual(["SECTION1"]);
    expect(request.think).toBe(false);
    expect(f.freeze.exactSourcePassages).toMatchObject([
      {
        sourceOriginalBound: true,
        originalSourceSha256: sha(source),
      },
    ]);
    expect(f.freeze.releaseGateAccepted).toBe(false);
  });
  it("covers one exact statement and retains offsets", () => {
    expect(
      run({
        answerText: sample,
        statements: [{ text: sample, citationId: "SECTION1" }],
        abstained: false,
      }),
    ).toMatchObject({
      status: "STRUCTURALLY_VALID",
      reason: "EXACT_CLAIM_COVERAGE_AND_IDS",
      statements: [
        {
          text: sample,
          startUtf16: 0,
          endUtf16: sample.length,
          citationId: "SECTION1",
        },
      ],
      allClaimsSemanticallyVerified: false,
    });
  });
  it("covers multiple statements with exact UTF-16 offsets, retaining citation identity", () => {
    const a = "Elian Sora approved the fixed order. ";
    const b = "The next order is pending review.";
    expect(
      run({
        answerText: a + b,
        statements: [
          { text: a, citationId: "SECTION1" },
          { text: b, citationId: "SECTION1" },
        ],
        abstained: false,
      }),
    ).toMatchObject({
      status: "STRUCTURALLY_VALID",
      statements: [
        { startUtf16: 0, endUtf16: a.length },
        { startUtf16: a.length, endUtf16: a.length + b.length },
      ],
    });
  });
  it("retains exact UTF-16 offsets for harmless whitespace between complete cited claims", () => {
    const a = "Elian Sora approved the fixed order.";
    const b = "The next order is pending review.";
    const answerText = a + "  \n  " + b;
    const observed = run({
      answerText,
      statements: [
        { text: a, citationId: "SECTION1" },
        { text: b, citationId: "SECTION1" },
      ],
      abstained: false,
    });
    expect(observed).toMatchObject({
      status: "STRUCTURALLY_VALID",
      statements: [
        { text: a, startUtf16: 0, endUtf16: a.length },
        {
          text: b,
          startUtf16: answerText.indexOf(b),
          endUtf16: answerText.length,
        },
      ],
      allClaimsSemanticallyVerified: false,
      releaseGateAccepted: false,
    });
    expect(observed.answerText).toBe(answerText);
  });

  it("preserves cited leading whitespace after an uncited whitespace delimiter", () => {
    const a = "Elian Sora approved the fixed order.";
    const b = "  The next order is pending review.";
    const answerText = a + "\n" + b;
    const observed = run({
      answerText,
      statements: [
        { text: a, citationId: "SECTION1" },
        { text: b, citationId: "SECTION1" },
      ],
      abstained: false,
    });
    expect(observed).toMatchObject({
      status: "STRUCTURALLY_VALID",
      statements: [
        { text: a, startUtf16: 0, endUtf16: a.length },
        {
          text: b,
          startUtf16: a.length + 1,
          endUtf16: answerText.length,
          citationId: "SECTION1",
        },
      ],
      allClaimsSemanticallyVerified: false,
      releaseGateAccepted: false,
    });
    expect(observed.answerText).toBe(answerText);
  });

  it("rejects substantive uncited text between and after claims", () => {
    const a = "Elian Sora approved the fixed order.";
    const b = "The next order is pending review.";
    for (const answerText of [
      a + " UNSOURCED " + b,
      a + " " + b + " additional fact",
      "unattributed " + a + b,
      "  " + a + b,
    ]) {
      expect(
        run({
          answerText,
          statements: [
            { text: a, citationId: "SECTION1" },
            { text: b, citationId: "SECTION1" },
          ],
          abstained: false,
        }),
      ).toMatchObject({
        status: "REJECTED",
        releaseGateAccepted: false,
      });
    }
  });

  it("accepts an exact empty abstention", () => {
    expect(
      run({ answerText: "", statements: [], abstained: true }),
    ).toMatchObject({
      status: "STRUCTURALLY_VALID",
      reason: "EXACT_ABSTENTION",
      abstained: true,
    });
  });
  it.each([
    [
      {
        answerText: sample,
        statements: [{ text: sample, citationId: "SECTION9" }],
        abstained: false,
      },
      "CLAIM_CITATION_UNAUTHORIZED",
    ],
    [
      {
        answerText: sample,
        statements: [{ text: sample.slice(0, -1), citationId: "SECTION1" }],
        abstained: false,
      },
      "INCOMPLETE_ANSWER_COVERAGE",
    ],
    [
      {
        answerText: sample,
        statements: [{ text: sample + " BAD", citationId: "SECTION1" }],
        abstained: false,
      },
      "CLAIM_TEXT_GAP_OR_MISMATCH",
    ],
    [
      { answerText: sample, statements: [], abstained: false },
      "EMPTY_AFFIRMATIVE_ANSWER",
    ],
    [
      {
        answerText: "",
        statements: [{ text: "hidden", citationId: "SECTION1" }],
        abstained: true,
      },
      "ABSTENTION_WITH_HIDDEN_CLAIMS",
    ],
    [
      {
        answerText: sample,
        statements: [{ text: sample, citationId: "SECTION1" }],
        abstained: false,
        extra: "unsafe",
      },
      "MODEL_SCHEMA_INVALID",
    ],
    [
      {
        answerText: sample,
        statements: [{ text: sample, citationId: "SECTION1", extra: true }],
        abstained: false,
      },
      "CLAIM_SHAPE_INVALID",
    ],
    [
      { answerText: "", statements: [], abstained: false },
      "EMPTY_AFFIRMATIVE_ANSWER",
    ],
  ] as const)(
    "withholds invalid or unaccounted answer (%s)",
    (payload, reason) => {
      expect(run(payload)).toMatchObject({ status: "REJECTED", reason });
    },
  );
  it("rejects truncated generation, even when body contains valid JSON", () => {
    expect(
      run(
        { answerText: "", statements: [], abstained: true },
        { reason: "length" },
      ),
    ).toMatchObject({
      status: "REJECTED",
      reason: "PROVIDER_NOT_FULLY_COMPLETED",
    });
  });
  it("rejects context capacity risk independently of JSON syntax", () => {
    expect(
      run(
        { answerText: "", statements: [], abstained: true },
        { prompt: 8000 },
      ),
    ).toMatchObject({ status: "REJECTED", reason: "CONTEXT_TRUNCATION_RISK" });
  });
  it("rejects incomplete JSON provider content", () => {
    expect(run(null, { outerContent: '{"answerText":' })).toMatchObject({
      status: "REJECTED",
      reason: "OUTPUT_NOT_JSON",
    });
  });
  it("rejects tampered exact provider request bytes", () => {
    const f = fixture();
    expect(() =>
      observeAnswerWriter(
        f.freeze,
        Buffer.from(f.requestBytes).subarray(1),
        response({ answerText: "", statements: [], abstained: true }),
      ),
    ).toThrow("ANSWER_WRITER_REQUEST_CHANGED_AFTER_FREEZE");
  });
  it("refuses unbound passage rather than papering over missing original bytes", () => {
    expect(() =>
      freezeAnswerWriter({
        case: {
          caseKeySha256: sha("en\0" + question),
          caseManifestSha256: sha("manifest"),
          sourceManifestSha256: sha("sources"),
          executedCommitSha: "a".repeat(40),
          sourceFamilySha256: sha("publisher"),
          language: "en",
          question,
          model: "qwen2.5:7b-instruct",
          modelDigestSha256: sha("model"),
          systemPrompt: "Only source",
          temperature: 0,
          seed: 27,
          maxTokens: 256,
          passages: [{ id: "SECTION1", text: sample, original: null }],
        },
        originals: [],
        contextTokens: 8192,
        maxOutputTokens: 384,
      }),
    ).toThrow("ANSWER_WRITER_NO_EXACT_ORIGINAL_PASSAGES");
  });
});

describe("safe no-text Writer rejection diagnostics", () => {
  it("distinguishes uncited text before an otherwise present claim", () => {
    const result = run({
      answerText: "Uncited introduction. " + sample,
      statements: [{ text: sample, citationId: "SECTION1" }],
      abstained: false,
    });
    expect(result).toMatchObject({
      status: "REJECTED",
      reason: "CLAIM_TEXT_GAP_OR_MISMATCH",
      rejectionDetail: "CLAIM_FOUND_LATER_AFTER_UNCITED_TEXT",
      answerText: null,
      statements: [],
      releaseGateAccepted: false,
    });
    expect(JSON.stringify(result)).not.toContain("Uncited introduction");
    expect(JSON.stringify(result)).not.toContain(sample);
  });

  it("distinguishes absent verbatim claim from uncited gaps", () => {
    expect(
      run({
        answerText: "Someone approved a fixed order.",
        statements: [{ text: sample, citationId: "SECTION1" }],
        abstained: false,
      }),
    ).toMatchObject({
      status: "REJECTED",
      reason: "CLAIM_TEXT_GAP_OR_MISMATCH",
      rejectionDetail: "CLAIM_NOT_VERBATIM_IN_ANSWER",
    });
  });

  it("diagnoses non-whitespace suffix without accepting it", () => {
    expect(
      run({
        answerText: sample + " And an unrelated claim.",
        statements: [{ text: sample, citationId: "SECTION1" }],
        abstained: false,
      }),
    ).toMatchObject({
      status: "REJECTED",
      reason: "INCOMPLETE_ANSWER_COVERAGE",
      rejectionDetail: "UNCITED_NON_WHITESPACE_ANSWER_SUFFIX",
    });
  });

  it("distinguishes hidden abstention answer from hidden statements", () => {
    expect(
      run({ answerText: "hidden", statements: [], abstained: true }),
    ).toMatchObject({
      status: "REJECTED",
      reason: "ABSTENTION_WITH_HIDDEN_CLAIMS",
      rejectionDetail: "ABSTENTION_WITH_TEXT",
    });
    expect(
      run({
        answerText: "",
        statements: [{ text: "hidden", citationId: "SECTION1" }],
        abstained: true,
      }),
    ).toMatchObject({
      status: "REJECTED",
      reason: "ABSTENTION_WITH_HIDDEN_CLAIMS",
      rejectionDetail: "ABSTENTION_WITH_STATEMENTS",
    });
  });

  it("never adds rejection information to a valid sourced response", () => {
    expect(
      run({
        answerText: sample,
        statements: [{ text: sample, citationId: "SECTION1" }],
        abstained: false,
      }),
    ).toMatchObject({
      status: "STRUCTURALLY_VALID",
      rejectionDetail: null,
      releaseGateAccepted: false,
    });
  });
});

describe("documented canonical claim-only contract (evaluation opt-in)", () => {
  const canonical = () => fixture("CANONICAL_CLAIMS");
  it("requests the Ollama JSON schema without redundant answerText", () => {
    const frozen = canonical();
    const request = JSON.parse(
      Buffer.from(frozen.requestBytes).toString("utf8"),
    );
    expect(request.format.required).toEqual(["statements", "abstained"]);
    expect(Object.keys(request.format.properties).sort()).toEqual([
      "abstained",
      "statements",
    ]);
    expect(
      request.format.properties.statements.items.properties.citationId.enum,
    ).toEqual(["SECTION1"]);
    expect(frozen.freeze.answerContract).toBe("CANONICAL_CLAIMS");
    expect(fixture().freeze.answerContract).toBe("DUPLICATED_ANSWER");
  });

  it("derives the exact complete answer from one set of cited statements and maintains offsets", () => {
    const frozen = canonical();
    const a = "Elian Sora approved the order.";
    const b = "It was fixed on 2024-05-01.";
    const result = observeAnswerWriter(
      frozen.freeze,
      frozen.requestBytes,
      response({
        abstained: false,
        statements: [
          { text: a, citationId: "SECTION1" },
          { text: b, citationId: "SECTION1" },
        ],
      }),
    );
    expect(result).toMatchObject({
      status: "STRUCTURALLY_VALID",
      answerText: a + " " + b,
      releaseGateAccepted: false,
      allClaimsSemanticallyVerified: false,
    });
    expect(
      result.statements.map((s) =>
        result.answerText!.slice(s.startUtf16, s.endUtf16),
      ),
    ).toEqual([a, b]);
  });

  it("rejects an extra generated answer or unrelated hidden fields rather than silently stripping them", () => {
    const frozen = canonical();
    for (const wrong of [
      {
        abstained: false,
        answerText: "uncited",
        statements: [{ text: sample, citationId: "SECTION1" }],
      },
      {
        abstained: false,
        rationale: "private",
        statements: [{ text: sample, citationId: "SECTION1" }],
      },
    ]) {
      expect(
        observeAnswerWriter(
          frozen.freeze,
          frozen.requestBytes,
          response(wrong),
        ),
      ).toMatchObject({
        status: "REJECTED",
        reason: "MODEL_SCHEMA_INVALID",
        answerText: null,
        releaseGateAccepted: false,
      });
    }
  });

  it("keeps unauthorized citations and invalid abstentions fail-closed", () => {
    const frozen = canonical();
    for (const [payload, reason] of [
      [
        {
          abstained: false,
          statements: [{ text: sample, citationId: "SECTION2" }],
        },
        "CLAIM_CITATION_UNAUTHORIZED",
      ],
      [
        {
          abstained: true,
          statements: [{ text: sample, citationId: "SECTION1" }],
        },
        "ABSTENTION_WITH_HIDDEN_CLAIMS",
      ],
      [{ abstained: false, statements: [] }, "EMPTY_AFFIRMATIVE_ANSWER"],
    ] as const) {
      expect(
        observeAnswerWriter(
          frozen.freeze,
          frozen.requestBytes,
          response(payload),
        ),
      ).toMatchObject({
        status: "REJECTED",
        reason,
        releaseGateAccepted: false,
      });
    }
  });

  it("permits exact empty abstentions but never admits them as source truth", () => {
    const frozen = canonical();
    expect(
      observeAnswerWriter(
        frozen.freeze,
        frozen.requestBytes,
        response({ abstained: true, statements: [] }),
      ),
    ).toMatchObject({
      status: "STRUCTURALLY_VALID",
      reason: "EXACT_ABSTENTION",
      answerText: "",
      statements: [],
      sourceAuthorityVerifiedByModel: false,
      releaseGateAccepted: false,
    });
  });
});
