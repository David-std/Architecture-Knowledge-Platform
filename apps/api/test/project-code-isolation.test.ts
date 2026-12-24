import { describe, expect, it, vi } from "vitest";
import type { Postgres } from "@akp/postgres";
import { CodeMapIndex, type CodeMap } from "@akp/code-map/server";
import { projectCodeGraphIdentity, type SearchInput } from "@akp/contracts";
import {
  ProjectCodeRetrievalError,
  resolveProjectCodeRetrieval,
} from "../src/project-code-retrieval.js";
import {
  planAuthorizedKnowledgeQuery,
  readCodeChannelRows,
} from "@akp/retrieval-engine";

const vaultId = "0b3f2c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";
const projectId = "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d";
const commit = "a".repeat(40);
const identity = projectCodeGraphIdentity(vaultId, "billing");

const capabilities = {
  vectorAvailable: true,
  graphConsistent: true,
  rawAllowed: true,
  codeAdapterAvailable: true,
  contextPackAvailable: true,
};

const map: CodeMap = {
  version: 1,
  repository: "billing",
  commit,
  dirty: false,
  languages: [],
  technologies: [],
  modules: [],
  files: [
    {
      path: "src/totals.ts",
      module: ".",
      language: "TypeScript",
      lines: 9,
      test: false,
      hash: "a",
      libraries: [],
      rank: 1,
    },
  ],
  symbols: [
    {
      id: "src/totals.ts#computeTotals",
      file: "src/totals.ts",
      name: "computeTotals",
      kind: "function",
      line: 3,
      end: 9,
      exported: true,
      hash: "a",
      rank: 1,
    },
  ],
  edges: [],
  gaps: [],
};
const naming = {
  title: "Totals",
  type: "rule",
  trust_tier: "HUMAN_REVIEWED",
  current_revision: "revision-1",
  body_cache: "`computeTotals` rounds once.",
};

function fakeProjectDatabase(mapped = true) {
  const query = vi.fn(async (sql: string) => ({
    rows: sql.includes("from projects")
      ? [
          {
            id: projectId,
            slug: "billing",
            space_id: "space-1",
            vault_id: vaultId,
            map_id: mapped ? "map-1" : null,
            commit_sha: commit,
          },
        ]
      : [
          { ...naming, id: "rule-open", path: "rules/totals.md" },
          { ...naming, id: "rule-closed", path: "private/totals.md" },
        ],
  }));
  return { query, db: { pool: { query } } as unknown as Postgres };
}

async function resolveFor(
  query: string,
  options: { mapped?: boolean; pathPrefix?: string | null } = {},
) {
  const { db, query: read } = fakeProjectDatabase(options.mapped);
  const indexOf = vi.fn(async () => new CodeMapIndex(map));
  const resolved = await resolveProjectCodeRetrieval(
    db,
    {
      spaceId: "space-1",
      vaultIds: [vaultId],
      projectId,
      query,
      graphScopes: [{ vaultId, pathPrefix: options.pathPrefix ?? null }],
      pathAuthorizer: (path) => !path.startsWith("private/"),
    },
    indexOf,
  );
  return { indexOf, read, resolved: resolved! };
}

function plannedChannels(
  query: string,
  intent?: SearchInput["intent"],
): Set<string> {
  const input = {
    spaceId: "space-1",
    vaultId,
    projectId,
    query,
    limit: 10,
    ...(intent ? { intent } : {}),
  } as SearchInput;
  return new Set(planAuthorizedKnowledgeQuery(input, capabilities, 1).channels);
}

// Ordinary document questions over a project-scoped request, in both corpus
// languages. None names a symbol, file, path or code construct.
const documentQuestions = [
  "What is the retention period for audit records?",
  "Explain the approval policy for production releases",
  "¿Cuál es el plazo de revisión de las solicitudes de acceso?",
  "Summarize the incident response responsibilities of the on-call team",
];

describe("Code isolation from document questions", () => {
  it("knows which map is in use without opening it", async () => {
    const { indexOf, resolved } = await resolveFor(
      "Explain the approval policy for production releases",
    );
    expect(resolved).toMatchObject({
      available: true,
      revision: "map-1",
      sourceRevision: commit,
      warnings: [],
    });
    expect(indexOf).not.toHaveBeenCalled();
  });

  it("says when a project has no map yet", async () => {
    const { resolved } = await resolveFor("computeTotals", { mapped: false });
    expect(resolved).toMatchObject({
      available: false,
      warnings: ["CODE_MAP_MISSING"],
    });
    await expect(resolved.loadCandidates()).resolves.toEqual([]);
  });

  it("does not tell a project outside the reader's scope from none", async () => {
    await expect(
      resolveFor("computeTotals", { pathPrefix: "projects/other" }),
    ).rejects.toThrow("PROJECT_CODE_NOT_FOUND_OR_UNAUTHORIZED");
  });

  it.each(documentQuestions)(
    "never plans the code channel nor opens the map for %j",
    async (question) => {
      const channels = plannedChannels(question);
      expect(channels.has("code")).toBe(false);
      const { indexOf, resolved } = await resolveFor(question);
      const documentSearch = vi.fn(async () => []);
      await expect(
        readCodeChannelRows(channels, resolved.loadCandidates, documentSearch),
      ).resolves.toEqual([]);
      expect(indexOf).not.toHaveBeenCalled();
      expect(documentSearch).not.toHaveBeenCalled();
    },
  );

  it("opens the map once and gives only documents the reader may see", async () => {
    const question = "Which function computeTotals calls in src/totals.ts?";
    const channels = plannedChannels(question, "PROJECT_CODE");
    expect(channels.has("code")).toBe(true);
    const { indexOf, resolved } = await resolveFor(question);
    const rows = await readCodeChannelRows(
      channels,
      resolved.loadCandidates,
      async () => [],
    );
    await resolved.loadCandidates();
    expect(indexOf).toHaveBeenCalledTimes(1);
    expect(rows).toEqual([
      expect.objectContaining({
        id: "rule-open",
        document_revision: "revision-1",
        code_citations: expect.arrayContaining([
          `code:${identity.repository}@${commit}:src/totals.ts:3#computeTotals`,
        ]),
      }),
    ]);
  });

  it("asks for no document when the question names no code", async () => {
    const { read, resolved } = await resolveFor("What about invoices?");
    await expect(resolved.loadCandidates()).resolves.toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("answers 404 when the deferred lookup fails, without its detail", async () => {
    const { indexOf, resolved } = await resolveFor("computeTotals");
    indexOf.mockRejectedValueOnce(new Error("CODE_MAP_UNREADABLE"));
    const failure = await resolved.loadCandidates().catch((error) => error);
    expect(failure).toBeInstanceOf(ProjectCodeRetrievalError);
    expect(failure).toMatchObject({
      statusCode: 404,
      code: "CODE_MAP_UNREADABLE",
    });
    const unsafe = await resolveFor("computeTotals");
    unsafe.indexOf.mockRejectedValueOnce(
      new Error("connection to 10.0.0.5 refused"),
    );
    await expect(unsafe.resolved.loadCandidates()).rejects.toMatchObject({
      statusCode: 404,
      code: "PROJECT_CODE_NOT_FOUND_OR_UNAUTHORIZED",
    });
  });
});
