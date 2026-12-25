import { describe, expect, it } from "vitest";
import type { Postgres } from "@akp/postgres";
import {
  asOfPathAuthorizer,
  historicalHits,
  historicalVectorOrder,
  resolveAsOfContext,
} from "../src/as-of.js";

const R = "a".repeat(40);
const HEAD = "b".repeat(40);
const doc = (title: string, body: string) =>
  `---\ntype: rule\nstatus: proposed\n---\n# ${title}\n\n${body}\n`;

function fakeDb(paths: Record<string, string>): Postgres {
  return {
    pool: {
      query: async (sql: string, params: unknown[]) => {
        if (/from vault_index_revisions/u.test(sql))
          return {
            rows: [{ vault_id: "v", lexical_revision: `managed:${HEAD}` }],
          };
        const wanted = params[2] as string[];
        return {
          rows: wanted
            .filter((path) => paths[path])
            .map((path) => ({
              id: paths[path],
              vault_id: "v",
              path,
              external_id: null,
              trust_tier: "HUMAN_REVIEWED",
            })),
        };
      },
    },
  } as unknown as Postgres;
}

function fakeStore(filesAtR: Record<string, string>) {
  return {
    commitAt: async () => ({
      revision: R,
      committedAt: "2026-03-01T00:00:00.000Z",
    }),
    changedPathsBetween: async () => [
      { path: "notes/deleted.md", operation: "DELETE" as const },
      { path: "notes/added.md", operation: "CREATE" as const },
      { path: "notes/old-status.md", operation: "UPDATE" as const },
    ],
    showFile: async (_revision: string, path: string) => {
      const content = filesAtR[path];
      if (content === undefined) {
        const error = new Error("absent");
        error.name = "GitKnowledgeFileNotFoundError";
        throw error;
      }
      return content;
    },
  };
}

describe("as-of context", () => {
  const db = fakeDb({
    "managed/notes/deleted.md": "doc-deleted",
    "managed/notes/added.md": "doc-added",
    "managed/notes/old-status.md": "doc-superseded",
  });
  const store = fakeStore({
    "notes/deleted.md": doc(
      "Legacy gateway",
      "The legacy gateway times out after 45 seconds.",
    ),
    "notes/old-status.md": doc(
      "Old status",
      "Status superseded later.",
    ).replace("status: proposed", "status: superseded"),
  });

  it("brings back a document deleted since R and leaves out one added since", async () => {
    const context = await resolveAsOfContext(db, async () => store, {
      asOf: "2026-03-01",
      spaceId: "s",
      vaultIds: ["v"],
      authorize: () => true,
    });
    expect([...context.replaced].sort()).toEqual([
      "v:managed/notes/added.md",
      "v:managed/notes/deleted.md",
      "v:managed/notes/old-status.md",
    ]);
    expect(new Set(context.units.map((unit) => unit.documentId))).toEqual(
      new Set(["doc-deleted"]),
    );
    const hits = historicalHits(context, "legacy gateway timeout seconds", 5);
    expect(hits[0]).toMatchObject({
      documentId: "doc-deleted",
      revision: R,
      citations: [`managed/notes/deleted.md@${R}`],
      warnings: ["AS_OF_HISTORICAL_TEXT"],
    });
  });

  it("keeps every replaced or unmanaged path out of indexed channels", async () => {
    const context = await resolveAsOfContext(db, async () => store, {
      asOf: "2026-03-01",
      spaceId: "s",
      vaultIds: ["v"],
      authorize: () => true,
    });
    const authorize = asOfPathAuthorizer(context, () => true);
    expect(authorize("managed/notes/unchanged.md")).toBe(true);
    expect(authorize("managed/notes/added.md")).toBe(false);
    expect(authorize("managed/notes/deleted.md")).toBe(false);
    expect(authorize("vault/imported.md")).toBe(false);
    const denied = asOfPathAuthorizer(context, () => false);
    expect(denied("managed/notes/unchanged.md")).toBe(false);
  });

  it("never reads history the caller cannot read now, nor below the trust floor", async () => {
    const restricted = await resolveAsOfContext(db, async () => store, {
      asOf: "2026-03-01",
      spaceId: "s",
      vaultIds: ["v"],
      authorize: (path) => !path.includes("deleted"),
    });
    expect(restricted.units).toHaveLength(0);
    const open = await resolveAsOfContext(db, async () => store, {
      asOf: "2026-03-01",
      spaceId: "s",
      vaultIds: ["v"],
      authorize: () => true,
    });
    expect(historicalHits(open, "legacy gateway", 5, "ATTESTED")).toEqual([]);
    expect(
      historicalHits(open, "legacy gateway", 5, "HUMAN_REVIEWED"),
    ).toHaveLength(1);
  });

  it("finds history by meaning through the vault's active embedding generation", async () => {
    const context = await resolveAsOfContext(db, async () => store, {
      asOf: "2026-03-01",
      spaceId: "s",
      vaultIds: ["v"],
      authorize: () => true,
    });
    const generationDb = {
      pool: {
        query: async () => ({
          rows: [
            {
              id: "g",
              space_id: "s",
              vault_id: "v",
              corpus_revision: "c",
              provider: "test",
              model: "m",
              model_revision: "1",
              dimensions: 2,
              normalization: "none",
              input_strategy: "body-v1",
              configuration_version: "1",
              runtime: "test",
              configuration_hash: "h",
            },
          ],
        }),
      },
    } as unknown as Postgres;
    // The query shares no word with the passage; only the vectors meet.
    const service = {
      embedQuery: async () => [1, 0],
      embedPassages: async (passages: readonly string[]) =>
        passages.map(() => [0.9, 0.1]),
    };
    const order = await historicalVectorOrder(
      generationDb,
      context,
      "upstream wait limit",
      service,
    );
    expect(order?.size).toBe(context.units.length);
    expect(historicalHits(context, "upstream wait limit", 5)).toEqual([]);
    const hits = historicalHits(
      context,
      "upstream wait limit",
      5,
      undefined,
      order,
    );
    expect(hits[0]).toMatchObject({ documentId: "doc-deleted" });
    expect(hits[0]!.fusionContributions?.map((entry) => entry.channel)).toEqual(
      ["as-of-vector"],
    );
  });

  it("states when no generation can embed the history", async () => {
    const context = await resolveAsOfContext(db, async () => store, {
      asOf: "2026-03-01",
      spaceId: "s",
      vaultIds: ["v"],
      authorize: () => true,
    });
    const none = {
      pool: { query: async () => ({ rows: [] }) },
    } as unknown as Postgres;
    expect(await historicalVectorOrder(none, context, "anything")).toBeNull();
    expect(context.warnings).toContain("AS_OF_VECTOR_UNAVAILABLE:v");
  });
});
