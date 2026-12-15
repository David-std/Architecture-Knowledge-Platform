import { describe, expect, it, vi } from "vitest";
import type { Postgres } from "@akp/postgres";
import { projectCodeGraphIdentity } from "@akp/project-adapter";
import type { SearchInput } from "@akp/contracts";
import {
  ProjectCodeRetrievalError,
  resolveProjectCodeRetrieval,
} from "../src/project-code-retrieval.js";
import { planAuthorizedKnowledgeQuery } from "../src/retrieval/index-readiness.js";
import { readCodeChannelRows } from "../src/retrieval/query-knowledge.js";

const vaultId = "0b3f2c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";
const projectId = "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d";
const commit = "a".repeat(40);
const identity = projectCodeGraphIdentity(vaultId, "billing");

const capabilities = {
  vectorAvailable: true,
  graphConsistent: true,
  communityAvailable: true,
  rawAllowed: true,
  codeAdapterAvailable: true,
  contextPackAvailable: true,
};

function fakeProjectDatabase(): Postgres {
  return {
    pool: {
      query: vi.fn(async () => ({
        rows: [
          {
            id: projectId,
            vault_id: vaultId,
            slug: "billing",
            metadata: {
              commit,
              snapshot: {
                symbols: [
                  { name: "computeTotals", locator: { path: "src/totals.ts" } },
                ],
                files: [{ path: "src/totals.ts" }],
              },
            },
            document_id: "project-snapshot-document",
            document_revision: "revision-1",
            document_path: "projects/billing/snapshot.md",
          },
        ],
      })),
    },
  } as unknown as Postgres;
}

function fakeCodeGraph() {
  return {
    catalog: vi.fn(async () => [
      {
        domain: "CODE",
        scopeId: identity.scopeId,
        vaultId,
        activeRevision: "code-graph-revision-1",
        status: "READY",
        sourceRevision: commit,
      },
    ]),
    findNodes: vi.fn(async () => [
      {
        id: "node-1",
        payload: {
          name: "computeTotals",
          path: "src/totals.ts",
          lineStart: 3,
        },
      },
    ]),
    neighbors: vi.fn(async () => []),
  };
}

async function resolveFor(query: string) {
  const graph = fakeCodeGraph();
  const resolved = await resolveProjectCodeRetrieval(
    fakeProjectDatabase(),
    {
      spaceId: "space-1",
      vaultIds: [vaultId],
      projectId,
      query,
      graphScopes: [{ vaultId, pathPrefix: null }],
      pathAuthorizer: () => true,
    },
    graph as never,
  );
  return { graph, resolved: resolved! };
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

describe("Code Graph isolation from document questions", () => {
  it("resolves readiness from the graph catalog without reading code nodes", async () => {
    const { graph, resolved } = await resolveFor(
      "Explain the approval policy for production releases",
    );
    expect(resolved.available).toBe(true);
    expect(graph.catalog).toHaveBeenCalledTimes(1);
    expect(graph.findNodes).not.toHaveBeenCalled();
    expect(graph.neighbors).not.toHaveBeenCalled();
  });

  it.each(documentQuestions)(
    "never plans the code channel nor reads the code graph for %j",
    async (question) => {
      const channels = plannedChannels(question);
      expect(channels.has("code")).toBe(false);
      const { graph, resolved } = await resolveFor(question);
      const snapshotSearch = vi.fn(async () => []);
      await expect(
        readCodeChannelRows(channels, resolved.loadCandidates, snapshotSearch),
      ).resolves.toEqual([]);
      expect(graph.findNodes).not.toHaveBeenCalled();
      expect(graph.neighbors).not.toHaveBeenCalled();
      expect(snapshotSearch).not.toHaveBeenCalled();
    },
  );

  it("reads the code graph once when the plan selects the code channel", async () => {
    const question = "Which function computeTotals calls in src/totals.ts?";
    const channels = plannedChannels(question, "PROJECT_CODE");
    expect(channels.has("code")).toBe(true);
    const { graph, resolved } = await resolveFor(question);
    const rows = await readCodeChannelRows(
      channels,
      resolved.loadCandidates,
      async () => [],
    );
    await resolved.loadCandidates();
    expect(graph.findNodes).toHaveBeenCalled();
    const findCalls = graph.findNodes.mock.calls.length;
    await resolved.loadCandidates();
    expect(graph.findNodes.mock.calls.length).toBe(findCalls);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.code_citations).toEqual([
      `code:${identity.repository}@${commit}:src/totals.ts:3#computeTotals`,
    ]);
  });

  it("keeps the 404 response when the deferred code graph lookup fails", async () => {
    const { graph, resolved } = await resolveFor(
      "Which function computeTotals calls in src/totals.ts?",
    );
    graph.findNodes.mockRejectedValueOnce(
      new Error("CODE_GRAPH_STORE_UNAVAILABLE"),
    );
    const failure = await resolved.loadCandidates().catch((error) => error);
    expect(failure).toBeInstanceOf(ProjectCodeRetrievalError);
    expect(failure).toMatchObject({
      statusCode: 404,
      code: "CODE_GRAPH_STORE_UNAVAILABLE",
    });
    const unsafe = await resolveFor("computeTotals");
    unsafe.graph.findNodes.mockRejectedValueOnce(
      new Error("connection to 10.0.0.5 refused"),
    );
    await expect(unsafe.resolved.loadCandidates()).rejects.toMatchObject({
      statusCode: 404,
      code: "PROJECT_CODE_NOT_FOUND_OR_UNAUTHORIZED",
    });
  });
});
