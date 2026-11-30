import { describe, expect, it } from "vitest";
import type { SearchHit } from "@akp/contracts";
import {
  AnswerRequest,
  locatePassage,
  rankAnswerCandidates,
} from "../src/routes/answer.js";

const hit = (id: string, score: number, unit = id): SearchHit => ({
  documentId: `00000000-0000-4000-8000-${id.padStart(12, "0")}`,
  vaultId: "00000000-0000-4000-8000-000000000099",
  unitId: `00000000-0000-4000-8000-${unit.padStart(12, "1")}`,
  document: { externalId: null, path: `notes/${id}.md`, title: id },
  revision: "r1",
  title: id,
  type: "concept",
  trust: "HUMAN_REVIEWED",
  lifecycle: "ACTIVE",
  refreshStatus: "CURRENT",
  score,
  reasons: ["vector"],
  excerpt: `excerpt ${id}`,
  citations: [],
});

describe("rankAnswerCandidates", () => {
  it("merges admitted and exploratory hits by fused score", () => {
    const ranked = rankAnswerCandidates(
      [hit("2", 0.5)],
      [hit("1", 0.9), hit("3", 0.1)],
    );
    expect(ranked.map((h) => h.title)).toEqual(["1", "2", "3"]);
  });

  it("does not drop the admitted hit when it is the best candidate", () => {
    // G36 lost 33 answerable questions by building context from exploratory
    // hits only; the admitted top passage must stay first.
    const ranked = rankAnswerCandidates(
      [hit("best", 0.016)],
      [hit("x", 0.015)],
    );
    expect(ranked[0]?.title).toBe("best");
  });

  it("deduplicates the same unit and revision", () => {
    const ranked = rankAnswerCandidates([hit("1", 0.5)], [hit("1", 0.5)]);
    expect(ranked).toHaveLength(1);
  });

  it("keeps the cross-encoder order instead of re-sorting by fused score", () => {
    const rr = (id: string, score: number, postRank: number): SearchHit => ({
      ...hit(id, score),
      rerankTrace: { reranker: "bge", preRank: 1, postRank },
    });
    const ranked = rankAnswerCandidates(
      [rr("a", 0.9, 2)],
      [rr("b", 0.1, 1), hit("c", 0.95)],
    );
    expect(ranked.map((h) => h.title)).toEqual(["b", "a", "c"]);
  });
});

describe("locatePassage", () => {
  const doc = "# Title\n\nLayered keeps   simple\nCRUD   areas stable.\n";
  it("binds an exact passage to UTF-16 offsets", () => {
    const span = locatePassage(doc, "Layered keeps   simple");
    expect(span).toEqual({
      startUtf16: 9,
      endUtf16: 31,
      text: "Layered keeps   simple",
    });
  });
  it("accepts whitespace-equivalent excerpts and returns original text", () => {
    const span = locatePassage(doc, "Layered keeps simple CRUD areas stable.");
    expect(span?.text).toBe("Layered keeps   simple\nCRUD   areas stable.");
    expect(doc.slice(span!.startUtf16, span!.endUtf16)).toBe(span!.text);
  });
  it("rejects passages that are not in the document or too short", () => {
    expect(locatePassage(doc, "Hexagonal ports everywhere")).toBeNull();
    expect(locatePassage(doc, "Title")).toBeNull();
  });
  it("treats regex metacharacters literally", () => {
    const text = "Use `find` and (save) [x].* here";
    expect(locatePassage(text, "`find` and (save) [x].*")?.startUtf16).toBe(4);
  });
});

describe("AnswerRequest", () => {
  it("requires a supported language and rejects unknown fields", () => {
    const base = {
      spaceId: "00000000-0000-4000-8000-000000000001",
      query: "When should Clean be applied?",
    };
    expect(AnswerRequest.safeParse({ ...base, language: "en" }).success).toBe(
      true,
    );
    expect(AnswerRequest.safeParse({ ...base, language: "fr" }).success).toBe(
      false,
    );
    expect(
      AnswerRequest.safeParse({ ...base, language: "en", model: "x" }).success,
    ).toBe(false);
  });
});
