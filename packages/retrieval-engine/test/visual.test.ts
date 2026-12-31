import type { SearchHit } from "@akp/contracts";
import { describe, expect, it } from "vitest";
import type { Postgres } from "@akp/postgres";
import { fuseVisual, visualHits, withoutRepeats } from "../src/visual.js";

const hit = (documentId: string, excerpt: string) =>
  ({ documentId, unitId: `${documentId}:${excerpt}`, excerpt }) as SearchHit;

describe("pictures among passages", () => {
  const passages = Array.from({ length: 5 }, (_, index) =>
    hit(`text-${index}`, `passage ${index}`),
  );

  it("take a place among them, without passing the first", () => {
    const fused = fuseVisual(passages, [hit("a", "page"), hit("b", "page")]);
    expect(fused.map(({ documentId }) => documentId)).toEqual([
      "text-0",
      "a",
      "text-1",
      "b",
      "text-2",
      "text-3",
      "text-4",
    ]);
  });

  it("lead when nothing written matches, and add to what both found", () => {
    const page = hit("a", "page");
    expect(fuseVisual([], [page])).toEqual([{ ...page, score: 1 / 61 }]);
    expect(fuseVisual(passages, [passages[3]!])[0]).toMatchObject(passages[3]!);
  });

  it("count only when they clearly look like the question", async () => {
    const pages = [
      { source_id: "s", page: 4, similarity: 0.19, region: null },
      { source_id: "s2", page: 9, similarity: 0.12, region: null },
    ];
    const units = (sourceId: string) => ({
      unit_id: `u-${sourceId}`,
      document_id: `d-${sourceId}`,
      vault_id: "v",
      body: "Title",
      heading_path: [],
      path: `${sourceId}.md`,
      title: sourceId,
      type: "concept",
      trust_tier: "HUMAN_REVIEWED",
      lifecycle: "ACTIVE",
      refresh_status: "FRESH",
      current_revision: "r",
      external_id: null,
      on_page: false,
    });
    const db = {
      pool: {
        query: async (sql: string, params: unknown[]) => ({
          rows: /visual_page_embeddings/u.test(sql)
            ? pages
            : [units(String(params[2]))],
        }),
      },
    } as unknown as Postgres;
    const hits = await visualHits(db, {
      query: "a toucan",
      spaceId: "space",
      vaultIds: ["v"],
      authorize: () => true,
      limit: 5,
      embed: async () => ({
        vector: [1],
        plainLikeness: 0.06,
        descriptor: { model: "m", modelRevision: "r", dimensions: 1 },
      }),
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      documentId: "d-s",
      sourceLocation: { page: 4 },
    });
    // The page has no words of its own: those of another are not shown as its.
    expect(hits[0]!.excerpt).toContain("Page 4 has nothing written");
  });
});

describe("withoutRepeats", () => {
  it("keeps a repeated passage of a document once, at its best place", () => {
    const first = hit("a", "Quality Attribute  Workshop");
    const again = { ...hit("a", "quality attribute\nworkshop"), unitId: "x" };
    const other = hit("b", "Quality Attribute Workshop");
    expect(withoutRepeats([first, again, other])).toEqual([first, other]);
  });
});
