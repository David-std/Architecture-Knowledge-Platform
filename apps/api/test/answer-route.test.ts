import { describe, expect, it } from "vitest";
import type { SearchHit } from "@akp/contracts";
import {
  AnswerRequest,
  buildAnswerContext,
  leadDocumentContext,
  locatePassage,
  rankAnswerCandidates,
  splitDocumentSections,
  type AnswerContextDocument,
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

  it("keeps a superseded edition at its retrieval rank", () => {
    // Demoting every superseded passage below all current ones kept the
    // earlier edition out of the context even for questions about it; its
    // context label tells the Writer which edition it is.
    const ranked = rankAnswerCandidates(
      [hit("current", 0.4)],
      [{ ...hit("earlier", 0.6), lifecycle: "SUPERSEDED" }, hit("other", 0.5)],
    );
    expect(ranked.map((h) => h.title)).toEqual(["earlier", "other", "current"]);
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

describe("splitDocumentSections", () => {
  const slices = (
    body: string,
    options?: { minChars?: number; maxChars?: number },
  ) =>
    splitDocumentSections(body, options).map((s) =>
      body.slice(s.startUtf16, s.endUtf16),
    );

  it("splits at headings, keeps frontmatter and fenced code intact", () => {
    const body = [
      "---",
      "id: x",
      "# not a heading",
      "---",
      "# Title",
      "Intro.",
      "",
      "```sh",
      "# comment",
      "```",
      "",
      "## Part",
      "Body.",
      "",
    ].join("\n");
    expect(slices(body, { minChars: 1 })).toEqual([
      "---\nid: x\n# not a heading\n---",
      "# Title\nIntro.\n\n```sh\n# comment\n```",
      "## Part\nBody.",
    ]);
  });

  it("merges short sections into one span covering the trimmed text", () => {
    const body = "# A\na\n# B\nb\n# C\n" + "c".repeat(50) + "\n";
    const sections = splitDocumentSections(body, {
      minChars: 20,
      maxChars: 1000,
    });
    expect(sections).toHaveLength(1);
    expect(body.slice(sections[0]!.startUtf16, sections[0]!.endUtf16)).toBe(
      body.trim(),
    );
  });

  it("starts a section on each page of a rendered source and never merges pages", () => {
    const body = [
      "# Returns",
      "## Machine extract",
      "<!-- akp-locator: page=1; line=1 -->",
      "Scope.",
      "<!-- akp-locator: page=2; line=1 -->",
      "Consumers: 30 days.",
      "<!-- akp-locator: page=3; line=1 -->",
      "B2B orders: 14 days.",
    ].join("\n");
    expect(slices(body, { minChars: 400 })).toEqual([
      "# Returns\n## Machine extract\n<!-- akp-locator: page=1; line=1 -->\nScope.",
      "<!-- akp-locator: page=2; line=1 -->\nConsumers: 30 days.",
      "<!-- akp-locator: page=3; line=1 -->\nB2B orders: 14 days.",
    ]);
  });

  it("splits long sections at blank lines and never cuts a surrogate pair", () => {
    const paragraph = "word ".repeat(30).trim();
    const body = `# H\n${paragraph}\n\n${paragraph}\n\n${"\u{1F600}".repeat(80)}`;
    const sections = splitDocumentSections(body, {
      minChars: 10,
      maxChars: 120,
    });
    expect(sections.length).toBeGreaterThan(2);
    for (let i = 1; i < sections.length; i += 1)
      expect(sections[i]!.startUtf16).toBeGreaterThanOrEqual(
        sections[i - 1]!.endUtf16,
      );
    for (const s of sections) {
      const code = body.charCodeAt(s.startUtf16);
      expect(code >= 0xdc00 && code <= 0xdfff).toBe(false);
      expect(s.endUtf16 - s.startUtf16).toBeLessThanOrEqual(120);
    }
  });
});

describe("buildAnswerContext", () => {
  const doc = (id: string, body: string): AnswerContextDocument => ({
    id: hit(id, 0).documentId,
    vaultId: hit(id, 0).vaultId,
    revision: "r1",
    path: `notes/${id}.md`,
    body,
  });
  const ranked = (id: string, excerpt: string, rank: number): SearchHit =>
    ({
      ...hit(id, 1 / rank),
      excerpt,
      rerankTrace: { postRank: rank },
    }) as SearchHit;

  it("supplies the leading document whole, labelled complete, then other documents", () => {
    const lead = doc(
      "1",
      "# One\n" + "alpha ".repeat(80) + "\n\n# Two\n" + "beta ".repeat(90),
    );
    const other = doc("2", "# Other\n" + "gamma ".repeat(10));
    const documents = new Map([lead, other].map((d) => [d.id, d]));
    const context = buildAnswerContext(
      [ranked("1", "beta ".repeat(5), 1), ranked("2", "gamma ".repeat(4), 2)],
      documents,
      { rankedPassages: 4 },
    );
    expect(context.map((p) => p.label)).toEqual([
      "notes/1.md (complete document, section 1 of 2)",
      "notes/1.md (complete document, section 2 of 2)",
      "notes/2.md (excerpt)",
    ]);
    expect(leadDocumentContext(context).map((p) => p.path)).toEqual([
      "notes/1.md",
      "notes/1.md",
    ]);
    for (const p of context)
      expect(
        documents.get(p.documentId)!.body.slice(p.startUtf16, p.endUtf16),
      ).toBe(p.text);
  });

  it("expands a long leading document outwards from its retrieved section within budget", () => {
    const parts = Array.from(
      { length: 8 },
      (_, i) => `# S${i}\n` + `w${i} `.repeat(150),
    );
    const lead = doc("1", parts.join("\n\n"));
    const context = buildAnswerContext(
      [ranked("1", "w5 ".repeat(6), 1)],
      new Map([[lead.id, lead]]),
      { rankedPassages: 4, leadDocumentChars: 1_700 },
    );
    expect(context.map((p) => p.label)).toEqual([
      "notes/1.md (section 5 of 8)",
      "notes/1.md (section 6 of 8)",
      "notes/1.md (section 7 of 8)",
    ]);
  });

  it("joins neighbouring pages of a short document to supply it whole", () => {
    const pages = Array.from(
      { length: 6 },
      (_, i) => `<!-- akp-locator: slide=${i + 1} -->\nSlide ${i + 1} text.`,
    );
    const lead = doc("1", pages.join("\n"));
    const context = buildAnswerContext(
      [ranked("1", "Slide 4 text.", 1)],
      new Map([[lead.id, lead]]),
      { rankedPassages: 3, maxPassages: 3 },
    );
    expect(context.length).toBe(3);
    expect(context.every((p) => p.label.includes("complete document"))).toBe(
      true,
    );
    expect(
      lead.body.slice(context[0]!.startUtf16, context.at(-1)!.endUtf16),
    ).toBe(lead.body);
  });

  it("keeps places for other documents when the leading one has many hits", () => {
    const lead = doc(
      "1",
      [
        "# A",
        "alpha first passage",
        "# B",
        "alpha second passage",
        "# C",
        "alpha third passage",
      ].join("\n\n"),
    );
    const other = doc("2", "# Other\nthe answer is here");
    const context = buildAnswerContext(
      [
        ranked("1", "alpha first passage", 1),
        ranked("1", "alpha second passage", 2),
        ranked("1", "alpha third passage", 3),
        ranked("2", "the answer is here", 4),
      ],
      new Map([lead, other].map((d) => [d.id, d])),
      { rankedPassages: 2 },
    );
    expect(context.at(-1)!.label).toBe("notes/2.md (excerpt)");
    expect(context.at(-1)!.text).toBe("the answer is here");
  });

  it("labels a superseded edition so the Writer can tell it from the current one", () => {
    const current = doc("1", "# Protocol 2025\nThe first dose is at 6 weeks.");
    const earlier = {
      ...doc("2", "# Protocol 2024\nThe first dose is at 8 weeks."),
      superseded: true,
    };
    const context = buildAnswerContext(
      [
        ranked("1", "The first dose is at 6 weeks.", 1),
        ranked("2", "The first dose is at 8 weeks.", 2),
      ],
      new Map([current, earlier].map((d) => [d.id, d])),
      { rankedPassages: 4 },
    );
    expect(context.map((p) => p.label)).toEqual([
      "notes/1.md (complete document, section 1 of 1)",
      "notes/2.md (superseded edition, excerpt)",
    ]);
  });

  it("ignores hits whose revision no longer matches the document", () => {
    const lead = doc("1", "# One\nsome text here");
    const stale = { ...ranked("1", "some text here", 1), revision: "r0" };
    expect(
      buildAnswerContext([stale], new Map([[lead.id, lead]]), {
        rankedPassages: 4,
      }),
    ).toEqual([]);
  });
});
