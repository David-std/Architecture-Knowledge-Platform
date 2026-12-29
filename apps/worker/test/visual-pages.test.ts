import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Postgres } from "@akp/postgres";
import {
  embedVisualPages,
  pagesToSee,
  visualEmbeddingEnabled,
} from "../src/visual-pages.js";

const jpeg = Buffer.from("fake-jpeg");
const sha = createHash("sha256").update(jpeg).digest("hex");

describe("visual page embeddings", () => {
  it("is off unless enabled", () => {
    expect(visualEmbeddingEnabled({})).toBe(false);
    expect(visualEmbeddingEnabled({ AKP_VISUAL_ENABLED: "true" })).toBe(true);
  });

  it("stores each page image and its vector with the source's scope", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db = {
      pool: {
        query: async (sql: string, params: unknown[]) => {
          queries.push({ sql, params });
          return /from sources/u.test(sql)
            ? { rows: [{ space_id: "space", vault_id: "vault" }] }
            : { rows: [] };
        },
      },
    } as unknown as Postgres;
    const stored: string[] = [];
    const objects = {
      putImmutable: async (input: { expectedSha256?: string }) => {
        stored.push(input.expectedSha256 ?? "");
        return {
          bucket: "b",
          key: `img/${input.expectedSha256}`,
          sha256: sha,
          bytes: 9,
        };
      },
    };
    const asked: unknown[] = [];
    const fetchImpl = (async (_url: string, init: { body: FormData }) => {
      const form = init.body;
      asked.push([form.get("first_page"), form.get("asked_pages")]);
      return new Response(
        JSON.stringify({
          descriptor: {
            provider: "siglip",
            model: "m",
            modelRevision: "r",
            dimensions: 2,
          },
          pageCount: 150,
          pages: [
            {
              page: form.get("first_page") === "1" ? 1 : 101,
              regionIndex: 1,
              region: [0.1, 0.2, 0.3, 0.4],
              width: 10,
              height: 20,
              imageSha256: sha,
              imageJpegBase64: jpeg.toString("base64"),
              vector: [0.6, 0.8],
            },
          ],
        }),
      );
    }) as unknown as typeof fetch;
    const result = await embedVisualPages(db, objects, {
      extractorUrl: "http://extractor",
      extractorToken: "t",
      sourceId: "source",
      sourceSha256: "s".repeat(64),
      mediaType: "application/pdf",
      file: new Blob(["%PDF"]),
      fileName: "a.pdf",
      askedPages: [7, 120],
      fetchImpl,
    });
    expect(result).toEqual({ pages: 2 });
    expect(asked).toEqual([
      ["1", "7"],
      ["101", "120"],
    ]);
    expect(stored).toEqual([sha, sha]);
    const insert = queries.find((entry) =>
      /insert into visual_page_embeddings/u.test(entry.sql),
    )!;
    expect(insert.params.slice(0, 5)).toEqual([
      "space",
      "vault",
      "source",
      "s".repeat(64),
      1,
    ]);
    expect(insert.params.slice(-3)).toEqual([
      1,
      "[0.1,0.2,0.3,0.4]",
      "[0.6,0.8]",
    ]);
  });

  it("asks for the pages whose words are missing or doubtful", () => {
    const page = (number: number, status?: string) => ({
      page: number,
      metadata: status ? { status } : {},
    });
    expect(
      pagesToSee({
        pages: [
          page(1),
          page(2, "READ"),
          page(3, "DOUBTFUL"),
          page(4, "UNREADABLE"),
          page(5, "BLANK"),
          page(6, "PICTURE"),
          page(7, "PARTIAL"),
        ],
      }),
    ).toEqual([3, 4, 6, 7]);
  });

  it("skips media without pages", async () => {
    const db = {
      pool: { query: async () => ({ rows: [] }) },
    } as unknown as Postgres;
    expect(
      await embedVisualPages(
        db,
        {
          putImmutable: async () => {
            throw new Error("unused");
          },
        },
        {
          extractorUrl: "x",
          extractorToken: "t",
          sourceId: "s",
          sourceSha256: "a",
          mediaType: "text/markdown",
          file: new Blob([""]),
          fileName: "a.md",
        },
      ),
    ).toEqual({ pages: 0 });
  });
});
