import { describe, expect, it } from "vitest";
import {
  answerProblem,
  asOfFromDate,
  asOfLabel,
  changedOptions,
  isFlagged,
  isReviewed,
  numberCitations,
  trustLabel,
  type AnswerCitation,
  type AnswerResult,
} from "./answer";

const citation = (
  documentId: string,
  start: number,
  trust = "HUMAN_REVIEWED",
): AnswerCitation => ({
  passageId: `SECTION-${documentId}-${start}`,
  documentId,
  vaultId: "vault",
  unitId: null,
  path: `notes/${documentId}.md`,
  revision: "r1",
  startUtf16: start,
  endUtf16: start + 10,
  passageSha256: "a".repeat(64),
  trust,
  lifecycle: "ACTIVE",
});

describe("numberCitations", () => {
  it("numbers distinct cited spans in first-citation order and reuses numbers", () => {
    const result: AnswerResult = {
      status: "ANSWERED",
      answer: "A. B. C.",
      claims: [
        { text: "A.", citation: citation("one", 0) },
        { text: "B.", citation: citation("two", 5, "MACHINE_SUPPORTED") },
        { text: "C.", citation: citation("one", 0) },
      ],
      evidence: [citation("one", 0), citation("two", 5), citation("three", 9)],
    };
    const numbered = numberCitations(result);
    expect(numbered.claims.map((claim) => claim.source)).toEqual([1, 2, 1]);
    expect(numbered.sources.map((source) => source.path)).toEqual([
      "notes/one.md",
      "notes/two.md",
    ]);
  });

  it("returns no sources for an abstention", () => {
    expect(
      numberCitations({
        status: "ABSTAINED",
        answer: null,
        claims: [],
        evidence: [citation("one", 0)],
      }).sources,
    ).toEqual([]);
  });
});

describe("trust presentation", () => {
  it("separates reviewed knowledge from unreviewed text in plain language", () => {
    expect(isReviewed("HUMAN_REVIEWED")).toBe(true);
    expect(isReviewed("ATTESTED")).toBe(true);
    expect(isReviewed("MACHINE_SUPPORTED")).toBe(false);
    expect(trustLabel("MACHINE_SUPPORTED")).toBe("Sin revisar");
  });
});

describe("answers without text", () => {
  it("says for every outcome what happened and what to do next", () => {
    expect(answerProblem("NO_CANDIDATES").meaning).toMatch(/No hay fuentes/u);
    for (const status of [
      "ABSTAINED",
      "NO_CANDIDATES",
      "WRITER_REJECTED",
      "WRITER_UNAVAILABLE",
      "OVERVIEW_UNAVAILABLE",
      "ACCESS_DENIED",
      "FAILED",
    ] as const)
      expect(answerProblem(status).action).not.toBe("");
  });
});

describe("changedOptions", () => {
  const usual = {
    mode: "STANDARD",
    language: "es",
    reviewedOnly: true,
    asOfDate: "",
  } as const;
  it("names only the options that differ from the usual ones", () => {
    expect(changedOptions(usual)).toEqual([]);
    expect(
      changedOptions({
        mode: "OVERVIEW",
        language: "en",
        reviewedOnly: false,
        asOfDate: "2026-03-01",
      }),
    ).toEqual([
      "como panorama general (beta)",
      "con la pregunta en inglés",
      "según lo aprobado al 1 de marzo de 2026",
      "incluyendo documentos sin revisar",
    ]);
  });
});

describe("screening presentation", () => {
  it("treats only a FLAGGED screening as flagged", () => {
    expect(isFlagged({ screening: { outcome: "FLAGGED", reason: "x" } })).toBe(
      true,
    );
    expect(isFlagged({ screening: { outcome: "CLEAR" } })).toBe(false);
    expect(isFlagged({ screening: { outcome: "NOT_SCREENED" } })).toBe(false);
    expect(isFlagged({})).toBe(false);
  });
});

describe("asOfFromDate", () => {
  it("reads a picked day as its last instant in UTC", () => {
    expect(asOfFromDate("2026-03-01")).toBe("2026-03-01T23:59:59.999Z");
  });
  it("ignores anything that is not a calendar date", () => {
    expect(asOfFromDate("")).toBeUndefined();
    expect(asOfFromDate("2026-13-40")).toBeUndefined();
    expect(asOfFromDate("yesterday")).toBeUndefined();
    expect(asOfFromDate(undefined)).toBeUndefined();
  });
  it("labels an as-of time as a Spanish date", () => {
    expect(asOfLabel("2026-03-01T23:59:59.999Z")).toBe("1 de marzo de 2026");
  });
});
