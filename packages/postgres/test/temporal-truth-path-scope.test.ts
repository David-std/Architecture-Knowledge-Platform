import { describe, expect, it } from "vitest";
import type { Postgres } from "../src/index.js";
import { PostgresTemporalTruthStore } from "../src/temporal-truth.js";

const spaceId = "00000000-0000-4000-8000-000000000001";
const vaultId = "00000000-0000-4000-8000-000000000002";
const documentId = "00000000-0000-4000-8000-000000000003";

function recordingStore(): {
  store: PostgresTemporalTruthStore;
  queries: string[];
} {
  const queries: string[] = [];
  const db = {
    pool: {
      query: async (sql: string) => {
        queries.push(sql);
        return { rows: [], rowCount: 0 };
      },
    },
  } as unknown as Postgres;
  return { store: new PostgresTemporalTruthStore(db), queries };
}

function evidenceFor(
  store: PostgresTemporalTruthStore,
  documentPath: string,
  authorizationPathPrefixes: Array<string | null>,
) {
  return store.governedFactEvidenceForDocument({
    spaceId,
    vaultId,
    documentId,
    documentPath,
    documentRevision: "revision-a",
    authorizationPathPrefixes,
  });
}

describe("temporal truth path scope", () => {
  it("reads a document inside the granted prefix", async () => {
    const { store, queries } = recordingStore();
    await expect(
      evidenceFor(store, "security/policy.md", ["security"]),
    ).resolves.toEqual([]);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatch(/from knowledge_documents/);
  });

  it.each([
    ["a sibling prefix", "security-archive/policy.md"],
    ["a traversal out of the prefix", "security/../finance/plan.md"],
    ["an absolute path", "/security/policy.md"],
    ["a drive path", "C:/security/policy.md"],
  ])("refuses %s before any read", async (_label, documentPath) => {
    const { store, queries } = recordingStore();
    await expect(
      evidenceFor(store, documentPath, ["security"]),
    ).resolves.toEqual([]);
    expect(queries).toHaveLength(0);
  });

  it("keeps an unrestricted grant unrestricted", async () => {
    const { store, queries } = recordingStore();
    await evidenceFor(store, "finance/plan.md", [null]);
    expect(queries).toHaveLength(1);
  });

  it("still requires an explicit authorization scope", async () => {
    const { store, queries } = recordingStore();
    await expect(evidenceFor(store, "security/policy.md", [])).rejects.toThrow(
      "TRUTH_AUTHORIZATION_SCOPE_REQUIRED",
    );
    expect(queries).toHaveLength(0);
  });
});
