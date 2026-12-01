import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { SearchHit } from "@akp/contracts";
import type {
  GovernedLayeredPropositionPort,
  GovernedLayeredPropositionProof,
} from "@akp/retrieval";
import { retrievalAnswerabilityCandidateKey } from "@akp/retrieval";
import { observeS2ProjectedQuestionAgainstReviewedSource } from "../src/s2-projected-question-source-shadow.js";

const sha = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");
const anchor = "Who inspected the gauge during the morning shift?";
const question = "Who inspected the same gauge during the morning shift?";
const excerpt = "Nara inspected the gauge during the morning shift.";
const source = "FIELD NOTE\n" + excerpt + "\nEND";
const bytes = Buffer.from(source);
const principalId = "55555555-5555-4555-8555-555555555555";
const spaceId = "66666666-6666-4666-8666-666666666666";
const hit = (): SearchHit => ({
  documentId: "11111111-1111-4111-8111-111111111111",
  vaultId: "22222222-2222-4222-8222-222222222222",
  unitId: "33333333-3333-4333-8333-333333333333",
  unitType: "PARAGRAPH",
  document: {
    externalId: "field",
    path: "docs/field-note.md",
    title: "Field note",
  },
  revision: "rev-1",
  title: "Field note",
  type: "claim",
  trust: "HUMAN_REVIEWED",
  lifecycle: "ACTIVE",
  refreshStatus: "CURRENT",
  score: 1,
  reasons: ["test"],
  excerpt,
  citations: [],
});

const proof = (): GovernedLayeredPropositionProof => ({
  originalQuestion: anchor,
  originalQuestionSha256: sha(anchor),
  candidateKey: retrievalAnswerabilityCandidateKey(hit()),
  documentId: hit().documentId,
  vaultId: hit().vaultId,
  unitId: hit().unitId ?? null,
  revision: hit().revision,
  path: hit().document.path,
  originalSourceBytes: bytes,
  originalSourceText: source,
  originalSourceSha256: sha(bytes),
  excerptStartUtf16: source.indexOf(excerpt),
  excerptEndUtf16: source.indexOf(excerpt) + excerpt.length,
  queryProposition: {
    subject: "",
    predicate: "inspected",
    object: "the gauge",
    requestedAnswerRole: "SUBJECT",
    temporalScope: "during the morning shift",
  },
  candidateProposition: {
    subject: "Nara",
    predicate: "inspected",
    object: "the gauge",
    temporalScope: "during the morning shift",
    quote: { startOffset: 0, endOffset: excerpt.length },
  },
});

const query = () => ({
  subject: "",
  predicate: "inspected",
  object: "the gauge",
  requestedAnswerRole: "SUBJECT",
  temporalScope: "during the morning shift",
});
const proposed = (replacement: unknown = query()) => ({
  questionSha256: sha(question),
  reviewedAnchorQuestionSha256: sha(anchor),
  proposedQueryProposition: replacement,
});
function fixture(
  opts: {
    source?: GovernedLayeredPropositionProof | null;
    throwOnRead?: boolean;
    revoked?: boolean;
  } = {},
) {
  const resolve = vi.fn(
    async (input: {
      originalQuestion: string;
      hit: SearchHit;
      principalId?: string;
      spaceId?: string;
    }) => {
      if (opts.throwOnRead) throw new Error("raw source failure");
      if (opts.revoked) return null;
      if (input.principalId !== principalId || input.spaceId !== spaceId)
        return null;
      if (input.originalQuestion !== anchor) return null;
      return opts.source === undefined ? proof() : opts.source;
    },
  );
  const port: GovernedLayeredPropositionPort = { resolve };
  return {
    resolve,
    port,
    input: (changes: Record<string, unknown> = {}) => ({
      originalQuestion: question,
      approvedAnchorQuestion: anchor,
      projected: proposed(),
      hit: hit(),
      principalId,
      spaceId,
      port,
      ...changes,
    }),
  };
}

describe("G40 original/source-approved proposition shadow for unseen questions", () => {
  it("reuses reviewed source, checks actor and SHA, and never admits an answer", async () => {
    const f = fixture();
    const observed = await observeS2ProjectedQuestionAgainstReviewedSource(
      f.input(),
    );
    expect(observed).toMatchObject({
      status: "QUESTION_PROJECTION_CANDIDATE",
      relation: "ANSWERS",
      actualSourceVerifiedByPort: true,
      originalSourceSha256: sha(bytes),
      citedQuoteSha256: sha(excerpt),
      newQuestionIndependentlyReviewed: false,
      semanticTruthIndependentlyVerified: false,
      productionAdmission: false,
      releaseGateAccepted: false,
    });
    expect(f.resolve).toHaveBeenCalledWith({
      originalQuestion: anchor,
      hit: hit(),
      principalId,
      spaceId,
    });
    expect(JSON.stringify(observed)).not.toContain("Nara");
    expect(JSON.stringify(observed)).not.toContain(excerpt);
  });

  it.each([
    [
      "different relation",
      { ...query(), predicate: "manufactured" },
      "INSUFFICIENT",
    ],
    [
      "different requested object",
      { ...query(), object: "the antenna" },
      "RELATED_NOT_ANSWERING",
    ],
    [
      "different temporal scope",
      { ...query(), temporalScope: "during the evening shift" },
      "RELATED_NOT_ANSWERING",
    ],
    [
      "unspecified precondition cannot broaden the source",
      { ...query(), conditions: ["after approval"] },
      "RELATED_NOT_ANSWERING",
    ],
    [
      "opposite polarity is a contradiction candidate only",
      { ...query(), polarity: "NEGATIVE" },
      "CONTRADICTS",
    ],
  ])(
    "distinguishes %s without a document-specific heuristic",
    async (_title, q, kind) => {
      const f = fixture();
      const observed = await observeS2ProjectedQuestionAgainstReviewedSource(
        f.input({ projected: proposed(q) }),
      );
      expect(observed.relation).toBe(kind);
      expect(observed.productionAdmission).toBe(false);
      expect(observed.semanticTruthIndependentlyVerified).toBe(false);
    },
  );

  it.each([
    ["unknown role", { ...query(), requestedAnswerRole: "BOTH" }],
    [
      "claim with extra model-created authority",
      { ...query(), reviewed: true },
    ],
    ["empty predicate", { ...query(), predicate: " " }],
    ["missing source object for SUBJECT", { ...query(), object: undefined }],
  ])("withholds invalid projection: %s", async (_title, q) => {
    const f = fixture();
    const observed = await observeS2ProjectedQuestionAgainstReviewedSource(
      f.input({ projected: proposed(q) }),
    );
    expect(observed.status).toBe("WITHHELD_INVALID_PROJECTION");
    expect(f.resolve).not.toHaveBeenCalled();
  });

  it.each([
    [
      "fabricated question SHA",
      { ...proposed(), questionSha256: sha("elsewhere") },
    ],
    [
      "fabricated reviewed anchor SHA",
      { ...proposed(), reviewedAnchorQuestionSha256: sha("elsewhere") },
    ],
  ])("never resolves source for %s", async (_title, p) => {
    const f = fixture();
    const observed = await observeS2ProjectedQuestionAgainstReviewedSource(
      f.input({ projected: p }),
    );
    expect(observed.status).toBe("WITHHELD_INVALID_INPUT");
    expect(f.resolve).not.toHaveBeenCalled();
  });

  it.each([
    ["revoked actor/source", { revoked: true }],
    ["unreachable authorized source", { throwOnRead: true }],
    [
      "source tamper",
      {
        source: { ...proof(), originalSourceBytes: Buffer.from(source + "X") },
      },
    ],
    ["wrong revision", { source: { ...proof(), revision: "rev-old" } }],
    ["wrong vault", { source: { ...proof(), vaultId: "foreign" } }],
    [
      "different approved question",
      { source: { ...proof(), originalQuestionSha256: sha("wrong") } },
    ],
  ])("refuses %s", async (_title, options) => {
    const f = fixture(options);
    const observed = await observeS2ProjectedQuestionAgainstReviewedSource(
      f.input(),
    );
    expect(observed.status).toBe("WITHHELD_REVIEWED_SOURCE_UNAVAILABLE");
    expect(observed.actualSourceVerifiedByPort).toBe(false);
    expect(observed.relation).toBeNull();
  });

  it("will not use a grant for a different authenticated principal", async () => {
    const f = fixture();
    const observed = await observeS2ProjectedQuestionAgainstReviewedSource(
      f.input({ principalId: "00000000-0000-4000-8000-000000000000" }),
    );
    expect(observed.status).toBe("WITHHELD_REVIEWED_SOURCE_UNAVAILABLE");
  });

  it("will not treat the approved anchor as an unseen question", async () => {
    const f = fixture();
    const observed = await observeS2ProjectedQuestionAgainstReviewedSource(
      f.input({ originalQuestion: anchor }),
    );
    expect(observed.status).toBe("WITHHELD_INVALID_INPUT");
    expect(f.resolve).not.toHaveBeenCalled();
  });
});
