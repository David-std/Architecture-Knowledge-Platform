import { describe, expect, it } from "vitest";
import type { SearchHit } from "@akp/contracts";
import {
  AnswerRequest,
  buildAnswerContext,
  fitWriterContext,
  fittedAnswerContext,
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
      { rankedPassages: 4, contextChars: 1_700 },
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
    // With what goes around it in its document.
    expect(context.at(-1)!.text).toBe("# Other\nthe answer is here");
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

  describe("expanding several documents", () => {
    // Leading-document-only builder as it was before expandedDocuments, kept
    // as the oracle for the default behaviour.
    const legacyJoin = (
      sections: readonly { startUtf16: number; endUtf16: number }[],
      count: number,
    ) => {
      const joined = sections.map((section) => ({ ...section }));
      while (joined.length > Math.max(1, count)) {
        let best = 0;
        for (let i = 1; i + 1 < joined.length; i += 1)
          if (
            joined[i + 1]!.endUtf16 - joined[i]!.startUtf16 <
            joined[best + 1]!.endUtf16 - joined[best]!.startUtf16
          )
            best = i;
        joined.splice(best, 2, {
          startUtf16: joined[best]!.startUtf16,
          endUtf16: joined[best + 1]!.endUtf16,
        });
      }
      return joined;
    };
    const legacyBuild = (
      hits: readonly SearchHit[],
      documents: ReadonlyMap<string, AnswerContextDocument>,
      options: {
        rankedPassages: number;
        maxPassages?: number;
        leadDocumentChars?: number;
      },
    ) => {
      const edition = (d: AnswerContextDocument) =>
        d.superseded ? "superseded edition, " : "";
      const maxPassages = Math.min(options.maxPassages ?? 16, 16);
      const leadBudget = options.leadDocumentChars ?? 16_000;
      const top: ReturnType<typeof buildAnswerContext> = [];
      const spanKeys = new Set<string>();
      const otherSlots = Math.min(options.rankedPassages, maxPassages) - 1;
      let otherCount = 0;
      for (const h of hits) {
        const leadId = top[0]?.documentId;
        if (
          leadId !== undefined &&
          otherCount >= otherSlots &&
          h.documentId !== leadId
        )
          continue;
        const document = documents.get(h.documentId);
        if (
          !document ||
          document.vaultId !== h.vaultId ||
          document.revision !== h.revision
        )
          continue;
        const span = locatePassage(document.body, h.excerpt);
        if (!span) continue;
        const spanKey = `${document.id}:${span.startUtf16}:${span.endUtf16}`;
        if (spanKeys.has(spanKey)) continue;
        spanKeys.add(spanKey);
        if (top.length > 0 && document.id !== top[0]!.documentId)
          otherCount += 1;
        top.push({
          documentId: document.id,
          vaultId: document.vaultId,
          revision: document.revision,
          path: document.path,
          unitId: h.unitId ?? null,
          startUtf16: span.startUtf16,
          endUtf16: span.endUtf16,
          text: span.text,
          label: `${document.path} (${edition(document)}excerpt)`,
        });
      }
      if (!top.length) return [];
      const lead = documents.get(top[0]!.documentId)!;
      const others = top.filter((p) => p.documentId !== lead.id);
      const leadSlots = Math.max(1, maxPassages - others.length);
      let sections = splitDocumentSections(lead.body);
      const length = (x: { startUtf16: number; endUtf16: number }) =>
        x.endUtf16 - x.startUtf16;
      const total = sections.reduce((sum, x) => sum + length(x), 0);
      if (total <= leadBudget && sections.length > leadSlots)
        sections = legacyJoin(sections, leadSlots);
      let chosen: number[];
      const complete = total <= leadBudget && sections.length <= leadSlots;
      if (complete) chosen = sections.map((_, index) => index);
      else {
        const leadHits = top.filter((p) => p.documentId === lead.id);
        const seeds = sections
          .map((section, index) => ({ section, index }))
          .filter(({ section }) =>
            leadHits.some(
              (x) =>
                x.startUtf16 < section.endUtf16 &&
                x.endUtf16 > section.startUtf16,
            ),
          )
          .map(({ index }) => index);
        const distance = (index: number) =>
          Math.min(...seeds.map((seed) => Math.abs(seed - index)));
        const order = sections
          .map((_, index) => index)
          .sort((a, b) => distance(a) - distance(b) || a - b);
        chosen = [];
        let used = 0;
        for (const index of order) {
          if (chosen.length >= leadSlots) break;
          const size = length(sections[index]!);
          if (chosen.length > 0 && used + size > leadBudget) continue;
          chosen.push(index);
          used += size;
        }
        chosen.sort((a, b) => a - b);
      }
      const leadPassages = chosen.map((index) => {
        const section = sections[index]!;
        return {
          documentId: lead.id,
          vaultId: lead.vaultId,
          revision: lead.revision,
          path: lead.path,
          unitId: null,
          startUtf16: section.startUtf16,
          endUtf16: section.endUtf16,
          text: lead.body.slice(section.startUtf16, section.endUtf16),
          label: `${lead.path} (${edition(lead)}${complete ? "complete document, " : ""}section ${index + 1} of ${sections.length})`,
        };
      });
      return [...leadPassages, ...others].slice(0, maxPassages);
    };

    /** Document `id` with `count` headed sections of `size` words each. */
    const sectioned = (id: string, count: number, size: number) =>
      doc(
        id,
        Array.from(
          { length: count },
          (_, i) => `# ${id} part ${i}\n` + `d${id}s${i} `.repeat(size),
        ).join("\n\n"),
      );
    const words = (id: string, section: number) =>
      `d${id}s${section} `.repeat(4);
    const exact = (
      context: ReturnType<typeof buildAnswerContext>,
      documents: ReadonlyMap<string, AnswerContextDocument>,
    ) => {
      for (const p of context)
        expect(
          documents.get(p.documentId)!.body.slice(p.startUtf16, p.endUtf16),
        ).toBe(p.text);
    };

    it("expands only the leading document by default", () => {
      let seed = 7;
      const random = () => {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        return seed / 2_147_483_648;
      };
      for (let trial = 0; trial < 300; trial += 1) {
        const docs = Array.from({ length: 5 }, (_, d) => {
          const page = trial % 3 === 0;
          const parts = Array.from(
            { length: 1 + Math.floor(random() * 12) },
            (_, i) =>
              (page ? `<!-- akp-locator: page=${i + 1} -->\n` : `# H${i}\n`) +
              `d${d + 1}s${i} `.repeat(5 + Math.floor(random() * 400)),
          );
          return {
            ...doc(String(d + 1), parts.join("\n\n")),
            superseded: random() < 0.2,
            count: parts.length,
          };
        });
        const documents = new Map(docs.map((d) => [d.id, d]));
        const hits = Array.from(
          { length: 1 + Math.floor(random() * 12) },
          (_, rank) => {
            const d = docs[Math.floor(random() * docs.length)]!;
            const id = String(docs.indexOf(d) + 1);
            return ranked(
              id,
              words(id, Math.floor(random() * d.count)),
              rank + 1,
            );
          },
        );
        const options = {
          rankedPassages: 1 + Math.floor(random() * 8),
          ...(random() < 0.3
            ? { maxPassages: 2 + Math.floor(random() * 14) }
            : {}),
        };
        const budget =
          random() < 0.5 ? 1_000 + Math.floor(random() * 20_000) : undefined;
        const expected = legacyBuild(hits, documents, {
          ...options,
          ...(budget ? { leadDocumentChars: budget } : {}),
        });
        const withBudget = budget ? { contextChars: budget } : {};
        const context = buildAnswerContext(hits, documents, {
          ...options,
          ...withBudget,
        });
        expect(
          buildAnswerContext(hits, documents, {
            ...options,
            ...withBudget,
            expandedDocuments: 1,
          }),
        ).toEqual(context);
        // Nothing of what was supplied before is missing: each passage now
        // comes with what goes around it, and says once what two said.
        // A document may be cut in other places: each word has to be in one.
        const supplied = (documentId: string, at: number) =>
          context.some(
            (one) =>
              one.documentId === documentId &&
              one.startUtf16 <= at &&
              at < one.endUtf16,
          );
        const missing = expected.filter(({ documentId, startUtf16, text }) =>
          [...text.matchAll(/\S+/gu)].some(
            (word) => !supplied(documentId, startUtf16 + word.index),
          ),
        );
        expect(missing).toEqual([]);
        expect(context[0]!.documentId).toBe(expected[0]!.documentId);
        for (const { documentId, startUtf16, endUtf16, text } of context)
          expect(
            documents.get(documentId)!.body.slice(startUtf16, endUtf16),
          ).toBe(text);
      }
    });

    it("supplies the second and third documents whole when they fit", () => {
      const docs = ["1", "2", "3", "4"].map((id) => sectioned(id, 2, 80));
      const documents = new Map(docs.map((d) => [d.id, d]));
      const hits = [
        ranked("1", words("1", 1), 1),
        ranked("2", words("2", 0), 2),
        ranked("1", words("1", 0), 3),
        ranked("3", words("3", 1), 4),
        ranked("4", words("4", 0), 5),
      ];
      const context = buildAnswerContext(hits, documents, {
        rankedPassages: 4,
        expandedDocuments: 3,
      });
      expect(context.map((p) => p.label)).toEqual([
        "notes/1.md (complete document, section 1 of 2)",
        "notes/1.md (complete document, section 2 of 2)",
        "notes/2.md (complete document, section 1 of 2)",
        "notes/2.md (complete document, section 2 of 2)",
        "notes/3.md (complete document, section 1 of 2)",
        "notes/3.md (complete document, section 2 of 2)",
        "notes/4.md (excerpt)",
      ]);
      exact(context, documents);
      expect(leadDocumentContext(context)).toHaveLength(2);
    });

    it("falls back to sections and then to excerpts as the budget runs out", () => {
      // Each section is about 480 characters.
      const docs = [
        sectioned("1", 2, 80),
        sectioned("2", 6, 80),
        sectioned("3", 3, 80),
      ];
      const documents = new Map(docs.map((d) => [d.id, d]));
      const hits = [
        ranked("1", words("1", 0), 1),
        ranked("2", words("2", 3), 2),
        ranked("3", words("3", 2), 3),
      ];
      const context = buildAnswerContext(hits, documents, {
        rankedPassages: 4,
        expandedDocuments: 3,
        contextChars: 2_300,
      });
      expect(context.map((p) => p.label)).toEqual([
        "notes/1.md (complete document, section 1 of 2)",
        "notes/1.md (complete document, section 2 of 2)",
        "notes/2.md (section 3 of 6)",
        "notes/2.md (section 4 of 6)",
        "notes/2.md (section 5 of 6)",
        "notes/3.md (excerpt)",
      ]);
      exact(context, documents);
      const expandedChars = context
        .filter((p) => !p.label.endsWith("(excerpt)"))
        .reduce((sum, p) => sum + p.endUtf16 - p.startUtf16, 0);
      expect(expandedChars).toBeLessThanOrEqual(2_300);
    });

    it("joins sections of an expanded document to stay within the passage cap", () => {
      const docs = [sectioned("1", 12, 80), sectioned("2", 12, 80)];
      const documents = new Map(docs.map((d) => [d.id, d]));
      const context = buildAnswerContext(
        [ranked("1", words("1", 3), 1), ranked("2", words("2", 7), 2)],
        documents,
        { rankedPassages: 4, expandedDocuments: 2 },
      );
      expect(context).toHaveLength(16);
      expect(context.map((p) => p.label).slice(11)).toEqual([
        "notes/1.md (complete document, section 12 of 12)",
        "notes/2.md (complete document, section 1 of 4)",
        "notes/2.md (complete document, section 2 of 4)",
        "notes/2.md (complete document, section 3 of 4)",
        "notes/2.md (complete document, section 4 of 4)",
      ]);
      for (const d of docs) {
        const own = context.filter((p) => p.documentId === d.id);
        expect(d.body.slice(own[0]!.startUtf16, own.at(-1)!.endUtf16)).toBe(
          d.body.trimEnd(),
        );
      }
      exact(context, documents);
    });

    it("keeps the superseded-edition label on an expanded document", () => {
      const current = doc(
        "1",
        "# Protocol 2025\nThe first dose is at 6 weeks.",
      );
      const earlier = {
        ...doc("2", "# Protocol 2024\nThe first dose is at 8 weeks."),
        superseded: true,
      };
      const documents = new Map([current, earlier].map((d) => [d.id, d]));
      const context = buildAnswerContext(
        [
          ranked("1", "The first dose is at 6 weeks.", 1),
          ranked("2", "The first dose is at 8 weeks.", 2),
        ],
        documents,
        { rankedPassages: 4, expandedDocuments: 2 },
      );
      expect(context.map((p) => p.label)).toEqual([
        "notes/1.md (complete document, section 1 of 1)",
        "notes/2.md (superseded edition, complete document, section 1 of 1)",
      ]);
      exact(context, documents);
    });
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

describe("expanded documents and the Writer passage limit", () => {
  it("never supplies a passage longer than one Writer passage", () => {
    // Two long documents of many sections: supplying either whole within the
    // remaining slots would need passages over 20,000 characters.
    const body = (word: string) =>
      Array.from(
        { length: 20 },
        (_, index) => `# Part ${index}\n` + `${word} `.repeat(400),
      ).join("\n\n");
    const make = (id: string, text: string): AnswerContextDocument => ({
      id: hit(id, 0).documentId,
      vaultId: hit(id, 0).vaultId,
      revision: "r1",
      path: `notes/${id}.md`,
      body: text,
    });
    const first = make("1", body("alpha"));
    const second = make("2", body("beta"));
    const documents = new Map([first, second].map((d) => [d.id, d]));
    const context = buildAnswerContext(
      [
        { ...hit("1", 1), excerpt: "alpha ".repeat(5) } as SearchHit,
        { ...hit("2", 0.5), excerpt: "beta ".repeat(5) } as SearchHit,
      ],
      documents,
      { rankedPassages: 4, expandedDocuments: 2, contextChars: 48_000 },
    );
    expect(context.length).toBeGreaterThan(0);
    expect(context.length).toBeLessThanOrEqual(16);
    for (const passage of context) {
      expect(passage.text.length).toBeLessThanOrEqual(20_000);
      const source = documents.get(passage.documentId)!.body;
      expect(source.slice(passage.startUtf16, passage.endUtf16)).toBe(
        passage.text,
      );
    }
  });
});

describe("fitWriterContext", () => {
  const budget = (limit: number) => async (selected: readonly number[]) => {
    if (selected.reduce((sum, n) => sum + n, 0) > limit)
      throw new Error("ANSWER_WRITER_PROMPT_BUDGET_EXCEEDED_HEURISTIC");
    return selected;
  };
  it("drops the lowest-ranked passages until the prompt fits", async () => {
    await expect(fitWriterContext([5, 4, 3, 2], budget(10))).resolves.toEqual([
      5, 4,
    ]);
    await expect(fitWriterContext([5, 4], budget(100))).resolves.toEqual([
      5, 4,
    ]);
  });
  it("never drops the leading passage and rethrows other failures", async () => {
    await expect(fitWriterContext([50, 1], budget(10))).rejects.toThrow(
      "PROMPT_BUDGET_EXCEEDED",
    );
    await expect(
      fitWriterContext([1, 2], async () => {
        throw new Error("ANSWER_WRITER_TIMEOUT");
      }),
    ).rejects.toThrow("ANSWER_WRITER_TIMEOUT");
  });
});

describe("fittedAnswerContext", () => {
  const passage = (document: string, label: string) => ({
    documentId: document,
    vaultId: "v",
    revision: "r1",
    path: `notes/${document}.md`,
    unitId: null,
    startUtf16: 0,
    endUtf16: 1,
    text: "x",
    label: `notes/${document}.md (${label})`,
  });
  const context = [
    passage("1", "complete document, section 1 of 1"),
    passage("2", "superseded edition, complete document, section 1 of 2"),
    passage("2", "superseded edition, complete document, section 2 of 2"),
    passage("3", "excerpt"),
  ];
  const labels = (kept: number) =>
    fittedAnswerContext(context.slice(0, kept), context).map(
      ({ label }) => label,
    );

  it("does not call complete a document that lost a section", () => {
    expect(labels(2)).toEqual([
      "notes/1.md (complete document, section 1 of 1)",
      "notes/2.md (superseded edition, section 1 of 2)",
    ]);
  });
  it("changes nothing while the documents are whole", () => {
    expect(labels(3)).toEqual(context.slice(0, 3).map(({ label }) => label));
  });
});

describe("buildAnswerContext with a single ranked passage", () => {
  it("still supplies the leading document", () => {
    const lead: AnswerContextDocument = {
      id: hit("1", 0).documentId,
      vaultId: hit("1", 0).vaultId,
      revision: "r1",
      path: "notes/1.md",
      body: "# One\n" + "alpha ".repeat(40),
    };
    const other: AnswerContextDocument = {
      id: hit("2", 0).documentId,
      vaultId: hit("2", 0).vaultId,
      revision: "r1",
      path: "notes/2.md",
      body: "# Two\n" + "beta ".repeat(40),
    };
    const documents = new Map([lead, other].map((d) => [d.id, d]));
    const context = buildAnswerContext(
      [
        { ...hit("1", 1), excerpt: "alpha ".repeat(5) } as SearchHit,
        { ...hit("2", 0.5), excerpt: "beta ".repeat(5) } as SearchHit,
      ],
      documents,
      { rankedPassages: 1 },
    );
    expect(context.length).toBeGreaterThan(0);
    expect(new Set(context.map((p) => p.documentId))).toEqual(
      new Set([lead.id]),
    );
  });
});

describe("locatePassage with Search excerpt windows", () => {
  const body =
    "# Title\n\nThe first paragraph is long enough to be windowed by Search.\n\n" +
    "| Setting | Default |\n| --- | --- |\n| retry budget | three attempts |\n";
  it("ignores the leading and trailing ellipsis of a window", () => {
    const span = locatePassage(
      body,
      "…paragraph is long enough to be windowed by…",
    );
    expect(span?.text).toBe("paragraph is long enough to be windowed by");
    expect(body.slice(span!.startUtf16, span!.endUtf16)).toBe(span!.text);
    expect(
      locatePassage(body, "…| retry budget | three attempts |\n   ")?.text,
    ).toBe("| retry budget | three attempts |");
  });
  it("still rejects a window whose text is not in the document", () => {
    expect(
      locatePassage(body, "…a sentence that is nowhere at all…"),
    ).toBeNull();
  });
});
