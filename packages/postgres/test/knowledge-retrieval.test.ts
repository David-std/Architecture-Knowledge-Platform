import { describe, expect, it } from "vitest";
import type { Postgres } from "../src/index.js";
import { searchExactKnowledgeDocuments } from "../src/knowledge-retrieval-lexical.js";
import {
  knowledgeRetrievalScopeSql,
  type KnowledgeRetrievalScope,
} from "../src/knowledge-retrieval-scope.js";
import { searchVectorKnowledgeUnits } from "../src/knowledge-retrieval-vector.js";
import {
  readVisualPageUnits,
  searchVisualPages,
} from "../src/knowledge-retrieval-visual.js";
import {
  readActiveCommunityGraphRevisions,
  readCurrentActiveEmbeddingGenerations,
  readDistinctActiveEmbeddingConfigurations,
} from "../src/knowledge-retrieval-readiness.js";
import { readActiveEmbeddingGenerationsByActivation } from "../src/knowledge-retrieval-as-of.js";
import { readCurrentContextDocuments } from "../src/context-packets.js";

const vaultId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const scope: KnowledgeRetrievalScope = {
  spaceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  vaultIds: [vaultId],
  mode: "SOURCE_BACKED",
  minimumTrustRank: 1,
  documentScopeJson: '[{"vault_id":"v","path_prefix":null}]',
  rawAuthorizationJson: null,
};

function recordingDb() {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const db = {
    pool: {
      query: async (sql: string, values: unknown[]) => {
        calls.push({ sql, values });
        return { rows: [] };
      },
    },
  } as unknown as Postgres;
  return { db, calls };
}

describe("knowledge retrieval scope SQL", () => {
  it("inlines only UUID vault ids", () => {
    expect(knowledgeRetrievalScopeSql(scope).vaultFilter("d.")).toBe(
      `and d.vault_id=any(array['${vaultId}'::uuid])`,
    );
    expect(() =>
      knowledgeRetrievalScopeSql({
        ...scope,
        vaultIds: ["x'::uuid]) or true --"],
      }),
    ).toThrow("INVALID_VAULT_ID");
    expect(() =>
      knowledgeRetrievalScopeSql({ ...scope, minimumTrustRank: 0.5 }),
    ).toThrow("INVALID_MINIMUM_TRUST_RANK");
  });

  it("derives the lifecycle, layer and trust predicates from the scope", () => {
    const sourceBacked = knowledgeRetrievalScopeSql(scope);
    expect(sourceBacked.lifecycleClause).toBe(
      "in ('ACTIVE','DISPUTED','SUPERSEDED')",
    );
    expect(sourceBacked.modeClause("d.")).toBe(
      "and not (d.layer='resource' or d.type='raw-resource')",
    );
    expect(sourceBacked.trustClause("u.")).toMatch(
      /^\(case u\.trust_tier .*>= 1$/u,
    );

    const drafts = knowledgeRetrievalScopeSql({
      ...scope,
      mode: "DRAFT_INCLUDED",
      minimumTrustRank: 2,
    });
    expect(drafts.lifecycleClause).toBe(
      "in ('ACTIVE','DISPUTED','SUPERSEDED','DRAFT')",
    );
    expect(drafts.modeClause("d.")).toBe("");
    expect(drafts.trustClause()).toMatch(/>= 2$/u);
  });
});

describe("knowledge retrieval channel queries", () => {
  it("binds the exact lookup to the scope's space, paths and raw grants", async () => {
    const { db, calls } = recordingDb();
    await searchExactKnowledgeDocuments(db, scope, {
      query: "DOC-001",
      acronyms: ["SRP"],
      limit: 64,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.values).toEqual([
      scope.spaceId,
      "DOC-001",
      64,
      null,
      ["SRP"],
      scope.documentScopeJson,
    ]);
    expect(calls[0]?.sql).toContain("jsonb_to_recordset($6::jsonb)");
    expect(calls[0]?.sql).toContain(`'${vaultId}'::uuid`);
  });

  it("inlines only a whole positive vector dimension", async () => {
    const { db } = recordingDb();
    await expect(
      searchVectorKnowledgeUnits(db, scope, {
        generationId: "g",
        vaultId,
        dimensions: 1.5,
        queryVector: "[1]",
        limit: 4,
      }),
    ).rejects.toThrow("EMBEDDING_GENERATION_DIMENSIONS_INVALID");
  });
});

describe("knowledge retrieval readiness, packet and visual queries", () => {
  it("binds readiness reads to the space and vaults", async () => {
    const { db, calls } = recordingDb();
    await readActiveCommunityGraphRevisions(db, {
      spaceId: scope.spaceId,
      vaultIds: [vaultId],
    });
    expect(calls[0]?.values).toEqual([scope.spaceId, [vaultId]]);
    expect(calls[0]?.sql).toContain("status='ACTIVE' and stale=false");
  });

  it("reads only active embedding generations", async () => {
    const { db, calls } = recordingDb();
    await readDistinctActiveEmbeddingConfigurations(db);
    await readCurrentActiveEmbeddingGenerations(db, {
      spaceId: scope.spaceId,
      vaultIds: [vaultId],
    });
    await readActiveEmbeddingGenerationsByActivation(db, [vaultId]);
    expect(calls.map((call) => call.values)).toEqual([
      undefined,
      [scope.spaceId, [vaultId]],
      [[vaultId]],
    ]);
    for (const call of calls) expect(call.sql).toContain("status='ACTIVE'");
    expect(calls[1]?.sql).toContain("i.vector_revision=g.corpus_revision");
  });

  it("reads no documents for a packet without sections", async () => {
    const { db, calls } = recordingDb();
    await expect(
      readCurrentContextDocuments(db, {
        spaceId: scope.spaceId,
        documentIds: [],
      }),
    ).resolves.toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("inlines only a whole positive visual dimension and page limit", async () => {
    const { db, calls } = recordingDb();
    const input = {
      spaceId: scope.spaceId,
      vaultIds: [vaultId],
      model: "m",
      modelRevision: "r",
      dimensions: 3,
      queryVector: "[1,0,0]",
      limit: 20,
    };
    await searchVisualPages(db, input);
    expect(calls[0]?.values).toEqual([
      scope.spaceId,
      [vaultId],
      "m",
      "r",
      "[1,0,0]",
    ]);
    expect(calls[0]?.sql).toContain("dimensions=3");
    expect(calls[0]?.sql).toContain("limit 20");
    await expect(
      searchVisualPages(db, { ...input, dimensions: 2.5 }),
    ).rejects.toThrow("VISUAL_EMBEDDING_DIMENSIONS_INVALID");
    await expect(searchVisualPages(db, { ...input, limit: 0 })).rejects.toThrow(
      "VISUAL_PAGE_LIMIT_INVALID",
    );
  });

  it("matches a page's units by the page number as text", async () => {
    const { db, calls } = recordingDb();
    await readVisualPageUnits(db, {
      spaceId: scope.spaceId,
      vaultIds: [vaultId],
      sourceId: "s",
      page: 4,
    });
    expect(calls[0]?.values).toEqual([scope.spaceId, [vaultId], "s", "4"]);
  });
});
