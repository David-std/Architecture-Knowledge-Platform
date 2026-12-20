import { describe, expect, it, vi } from "vitest";
import {
  GITHUB_CONTENT_MAX_CHARS,
  GitHubSourceConnector,
  ProviderRateLimitedError,
} from "../src/external-work-connectors.js";

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];
  for await (const value of iterable) values.push(value);
  return values;
}

function jsonResponse(
  value: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

const REPOSITORY = {
  id: 501,
  full_name: "Acme/Sandbox",
  private: true,
  visibility: "private",
};

function issue(
  number: number,
  updatedAt: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 9000 + number,
    number,
    title: `Issue ${number}`,
    state: "open",
    state_reason: null,
    body: `Body of ${number}`,
    labels: [{ name: "bug" }],
    assignees: [{ id: 77 }],
    user: { id: 42 },
    html_url: `https://github.com/acme/sandbox/issues/${number}`,
    updated_at: updatedAt,
    ...overrides,
  };
}

type Route = (url: URL) => Response | Promise<Response>;

function fakeGitHub(route: Route) {
  const requests: URL[] = [];
  const fetchImpl = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      requests.push(url);
      expect(url.origin).toBe("https://api.github.com");
      expect(init?.method).toBe("GET");
      expect(init?.redirect).toBe("manual");
      const headers = init?.headers as Record<string, string>;
      expect(headers.authorization).toBe("Bearer test-only");
      expect(headers["x-github-api-version"]).toBe("2022-11-28");
      return route(url);
    },
  );
  return { fetchImpl: fetchImpl as unknown as typeof fetch, requests };
}

function connector(
  fetchImpl: typeof fetch,
  overrides: Partial<
    ConstructorParameters<typeof GitHubSourceConnector>[0]
  > = {},
) {
  return new GitHubSourceConnector({
    authorizationHeader: "Bearer test-only",
    repositories: ["Acme/Sandbox"],
    fetchImpl,
    now: () => Date.parse("2026-12-14T12:00:00.000Z"),
    sleep: async () => undefined,
    ...overrides,
  });
}

const TARGET = {
  kind: "OPAQUE_CURSOR" as const,
  value: "2026-12-14T12:00:00.000Z",
};

describe("GitHub source connector", () => {
  it("rejects repository lists that are empty or not owner/repo", () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    expect(() => connector(fetchImpl, { repositories: [] })).toThrow(
      "GITHUB_REPOSITORIES_INVALID",
    );
    for (const repository of [
      "acme",
      "acme/sandbox/extra",
      "../x",
      "acme/..",
    ]) {
      expect(() =>
        connector(fetchImpl, { repositories: [repository] }),
      ).toThrow("GITHUB_REPOSITORIES_INVALID");
    }
  });

  it("imports every existing issue and pull request on the first sync", async () => {
    const { fetchImpl, requests } = fakeGitHub((url) => {
      if (url.pathname === "/repos/acme/sandbox")
        return jsonResponse(REPOSITORY);
      expect(url.pathname).toBe("/repos/acme/sandbox/issues");
      // No checkpoint: no `since`, so nothing that already exists is skipped.
      expect(url.searchParams.has("since")).toBe(false);
      expect(url.searchParams.get("state")).toBe("all");
      expect(url.searchParams.get("sort")).toBe("updated");
      expect(url.searchParams.get("direction")).toBe("asc");
      return jsonResponse([
        issue(1, "2025-01-01T00:00:00Z", {
          state: "closed",
          state_reason: "completed",
        }),
        issue(2, "2026-03-01T00:00:00Z", {
          title: "Add feature",
          pull_request: { merged_at: "2026-03-01T00:00:00Z" },
          state: "closed",
        }),
        issue(3, "2026-04-01T00:00:00Z", {
          pull_request: { merged_at: null },
          state: "closed",
        }),
      ]);
    });
    const github = connector(fetchImpl);
    expect(github.describe()).toMatchObject({
      sourceSystem: "github",
      objectTypes: ["ISSUE", "PULL_REQUEST"],
      replication: "REFERENCE",
      permissionFidelity: "SOURCE_ACL_MAPPED",
      deletionPropagation: "TOMBSTONE",
      incremental: { cursor: true, webhook: false },
    });
    const objects = await collect(github.pull({ scope: {}, target: TARGET }));
    expect(objects.map((object) => object.objectId)).toEqual([
      "acme/sandbox#1",
      "acme/sandbox#2",
      "acme/sandbox#3",
    ]);
    expect(objects[0]).toMatchObject({
      objectType: "ISSUE",
      sourceSystem: "github",
      operation: "UPSERT",
      sourceVersion: "2025-01-01T00:00:00Z",
      title: "Issue 1",
      content: "Body of 1",
      contentType: "text/markdown",
      contentTrust: "UNTRUSTED_EXTERNAL",
      permissions: { fidelity: "SOURCE_ACL_MAPPED", uncertain: true },
      metadata: {
        provider: "github",
        providerVerified: true,
        repository: "acme/sandbox",
        repositoryVisibility: "private",
        number: 1,
        kind: "ISSUE",
        // Closed is a status, not a deletion.
        status: "closed",
        stateReason: "completed",
        labels: ["bug"],
        assigneeIds: ["77"],
        authorId: "42",
        canonicalUrl: "https://github.com/acme/sandbox/issues/1",
      },
    });
    expect(objects[1]).toMatchObject({
      objectType: "PULL_REQUEST",
      operation: "UPSERT",
      metadata: { kind: "PULL_REQUEST", status: "merged" },
    });
    expect(objects[2]).toMatchObject({
      objectType: "PULL_REQUEST",
      operation: "UPSERT",
      metadata: { status: "closed", mergedAt: null },
    });
    expect(requests).toHaveLength(2);
  });

  it("reads incrementally from the overlapped checkpoint and skips updates past the target", async () => {
    const { fetchImpl } = fakeGitHub((url) => {
      if (url.pathname === "/repos/acme/sandbox")
        return jsonResponse(REPOSITORY);
      // Five minutes of overlap before the stored checkpoint.
      expect(url.searchParams.get("since")).toBe("2026-12-14T10:55:00.000Z");
      return jsonResponse([
        issue(4, "2026-12-14T11:00:00Z"),
        issue(5, "2026-12-14T12:30:00Z"),
      ]);
    });
    const objects = await collect(
      connector(fetchImpl).pull({
        scope: {},
        from: { kind: "OPAQUE_CURSOR", value: "2026-12-14T11:00:00.000Z" },
        target: TARGET,
      }),
    );
    expect(objects.map((object) => object.objectId)).toEqual([
      "acme/sandbox#4",
    ]);
  });

  it("pages by update time from the Link header without skipping or repeating issues", async () => {
    const pages: Array<{ since: string | null; page: string | null }> = [];
    const { fetchImpl } = fakeGitHub((url) => {
      if (url.pathname === "/repos/acme/sandbox")
        return jsonResponse(REPOSITORY);
      const since = url.searchParams.get("since");
      const page = url.searchParams.get("page");
      pages.push({ since, page });
      const next = {
        link: '<https://api.github.com/repositories/501/issues?page=2>; rel="next"',
      };
      if (!since) {
        return jsonResponse(
          [issue(1, "2026-01-01T00:00:00Z"), issue(2, "2026-01-02T00:00:00Z")],
          200,
          next,
        );
      }
      if (since === "2026-01-01T23:59:59.000Z" && page === "1") {
        // Restart includes the boundary second: #2 again, deduplicated.
        return jsonResponse(
          [issue(2, "2026-01-02T00:00:00Z"), issue(3, "2026-01-03T00:00:00Z")],
          200,
          next,
        );
      }
      if (since === "2026-01-02T23:59:59.000Z" && page === "1") {
        return jsonResponse([issue(3, "2026-01-03T00:00:00Z")]);
      }
      throw new Error(`unexpected page ${since} ${page}`);
    });
    const objects = await collect(
      connector(fetchImpl).pull({ scope: {}, target: TARGET, pageSize: 2 }),
    );
    expect(objects.map((object) => object.objectId)).toEqual([
      "acme/sandbox#1",
      "acme/sandbox#2",
      "acme/sandbox#3",
    ]);
    expect(pages).toHaveLength(3);
  });

  it("falls back to the next page number when a whole page shares one second", async () => {
    const { fetchImpl, requests } = fakeGitHub((url) => {
      if (url.pathname === "/repos/acme/sandbox")
        return jsonResponse(REPOSITORY);
      const page = url.searchParams.get("page");
      const next = { link: '<https://api.github.com/x?page=9>; rel="next"' };
      if (url.searchParams.get("since") === "2026-01-01T00:00:00.000Z") {
        if (page === "1") {
          return jsonResponse(
            [
              issue(1, "2026-01-01T00:00:01Z"),
              issue(2, "2026-01-01T00:00:01Z"),
            ],
            200,
            next,
          );
        }
        if (page === "2")
          return jsonResponse([issue(3, "2026-01-01T00:00:01Z")]);
      }
      throw new Error(`unexpected ${url.search}`);
    });
    const objects = await collect(
      connector(fetchImpl).pull({
        scope: {},
        from: { kind: "OPAQUE_CURSOR", value: "2026-01-01T00:05:00.000Z" },
        target: TARGET,
        pageSize: 2,
      }),
    );
    expect(objects.map((object) => object.objectId)).toEqual([
      "acme/sandbox#1",
      "acme/sandbox#2",
      "acme/sandbox#3",
    ]);
    expect(requests).toHaveLength(3);
  });

  it("skips a repository the credential can no longer read but keeps the others", async () => {
    const { fetchImpl } = fakeGitHub((url) => {
      if (url.pathname === "/repos/acme/gone") {
        return jsonResponse({ message: "Not Found" }, 404);
      }
      if (url.pathname === "/repos/acme/sandbox")
        return jsonResponse(REPOSITORY);
      expect(url.pathname).toBe("/repos/acme/sandbox/issues");
      return jsonResponse([issue(1, "2026-01-01T00:00:00Z")]);
    });
    const objects = await collect(
      connector(fetchImpl, {
        repositories: ["acme/gone", "acme/sandbox"],
      }).pull({ scope: {}, target: TARGET }),
    );
    expect(objects.map((object) => object.objectId)).toEqual([
      "acme/sandbox#1",
    ]);
  });

  it("maps a public repository as certain visibility and bounds untrusted content", async () => {
    const longBody = "x".repeat(GITHUB_CONTENT_MAX_CHARS + 10);
    const { fetchImpl } = fakeGitHub((url) => {
      if (url.pathname === "/repos/acme/sandbox") {
        return jsonResponse({
          ...REPOSITORY,
          private: false,
          visibility: "public",
        });
      }
      return jsonResponse([
        issue(1, "2026-01-01T00:00:00Z", { body: longBody }),
      ]);
    });
    const [object] = await collect(
      connector(fetchImpl).pull({ scope: {}, target: TARGET }),
    );
    expect(object?.permissions.uncertain).toBe(false);
    expect(object?.metadata.repositoryVisibility).toBe("public");
    expect(object?.content).toHaveLength(GITHUB_CONTENT_MAX_CHARS);
    expect(object?.metadata.contentTruncated).toBe(true);
  });

  it("waits out a short secondary rate limit and retries", async () => {
    let issueCalls = 0;
    const sleep = vi.fn(async () => undefined);
    const { fetchImpl } = fakeGitHub((url) => {
      if (url.pathname === "/repos/acme/sandbox")
        return jsonResponse(REPOSITORY);
      issueCalls += 1;
      if (issueCalls === 1) {
        return jsonResponse(
          { message: "You have exceeded a secondary rate limit." },
          403,
          { "retry-after": "3" },
        );
      }
      return jsonResponse([issue(1, "2026-01-01T00:00:00Z")]);
    });
    const objects = await collect(
      connector(fetchImpl, { sleep }).pull({ scope: {}, target: TARGET }),
    );
    expect(objects).toHaveLength(1);
    expect(sleep).toHaveBeenCalledWith(3000);
  });

  it("raises a rate-limit error instead of returning partial or absent data", async () => {
    const { fetchImpl } = fakeGitHub((url) => {
      if (url.pathname === "/repos/acme/sandbox")
        return jsonResponse(REPOSITORY);
      if (url.pathname === "/repos/acme/sandbox/issues/7") {
        return jsonResponse({ message: "API rate limit exceeded" }, 429);
      }
      return jsonResponse({ message: "API rate limit exceeded" }, 403, {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(Date.parse("2026-12-14T13:00:00Z") / 1000),
      });
    });
    const github = connector(fetchImpl);
    const pull = collect(github.pull({ scope: {}, target: TARGET }));
    await expect(pull).rejects.toBeInstanceOf(ProviderRateLimitedError);
    await expect(pull).rejects.toMatchObject({
      message: "GITHUB_RATE_LIMITED",
      retryAt: "2026-12-14T13:00:00.000Z",
    });
    // A rate-limited point read is never mistaken for absence.
    await expect(
      github.fetchById({ scope: {}, objectId: "acme/sandbox#7" }),
    ).rejects.toBeInstanceOf(ProviderRateLimitedError);
  });

  it("reports an exhausted core limit as degraded health and a bad token as unavailable", async () => {
    const exhausted = fakeGitHub(() =>
      jsonResponse({
        resources: {
          core: {
            limit: 5000,
            remaining: 0,
            reset: Date.parse("2026-12-14T12:30:00Z") / 1000,
          },
        },
      }),
    );
    await expect(
      connector(exhausted.fetchImpl).health(),
    ).resolves.toMatchObject({
      state: "DEGRADED",
      reason: "GITHUB_RATE_LIMITED",
    });
    const healthy = fakeGitHub(() =>
      jsonResponse({
        resources: { core: { limit: 5000, remaining: 4999, reset: 0 } },
      }),
    );
    await expect(connector(healthy.fetchImpl).health()).resolves.toMatchObject({
      state: "AVAILABLE",
    });
    const unauthorized = fakeGitHub(() =>
      jsonResponse({ message: "Bad credentials" }, 401),
    );
    await expect(
      connector(unauthorized.fetchImpl).health(),
    ).resolves.toMatchObject({
      state: "UNAVAILABLE",
      reason: "GITHUB_HTTP_401",
    });
  });

  it("maps point reads: visible, deleted (410), lost access (404/403), transferred (301)", async () => {
    const responses = new Map<string, () => Response>([
      [
        "/repos/acme/sandbox/issues/1",
        () => jsonResponse(issue(1, "2026-01-01T00:00:00Z")),
      ],
      [
        "/repos/acme/sandbox/issues/2",
        () => jsonResponse({ message: "This issue was deleted" }, 410),
      ],
      [
        "/repos/acme/sandbox/issues/3",
        () =>
          jsonResponse({ message: "Issues are disabled for this repo" }, 410),
      ],
      [
        "/repos/acme/sandbox/issues/4",
        () => jsonResponse({ message: "Not Found" }, 404),
      ],
      [
        "/repos/acme/sandbox/issues/5",
        () =>
          jsonResponse(
            { message: "Resource not accessible by personal access token" },
            403,
          ),
      ],
      [
        "/repos/acme/sandbox/issues/6",
        () =>
          new Response(null, {
            status: 301,
            headers: {
              location: "https://api.github.com/repositories/9/issues/1",
            },
          }),
      ],
      [
        "/repos/acme/sandbox/issues/7",
        () => jsonResponse({ message: "boom" }, 502),
      ],
    ]);
    const { fetchImpl } = fakeGitHub((url) => {
      if (url.pathname === "/repos/acme/sandbox")
        return jsonResponse(REPOSITORY);
      const response = responses.get(url.pathname);
      if (!response) throw new Error(`unexpected ${url.pathname}`);
      return response();
    });
    const github = connector(fetchImpl);
    const read = (objectId: string) =>
      github.fetchById({ scope: {}, objectId, checkpoint: TARGET });

    await expect(read("acme/sandbox#1")).resolves.toMatchObject({
      objectId: "acme/sandbox#1",
      operation: "UPSERT",
    });
    await expect(read("acme/sandbox#2")).resolves.toMatchObject({
      objectId: "acme/sandbox#2",
      operation: "DELETE",
      // Versioned at the observation, newer than any edit seen before.
      sourceVersion: "2026-12-14T12:00:00.000Z",
      metadata: { deleted: true },
    });
    const deleted = await read("acme/sandbox#2");
    expect(deleted?.content).toBeUndefined();
    await expect(read("acme/sandbox#3")).resolves.toBeNull();
    await expect(read("acme/sandbox#4")).resolves.toBeNull();
    await expect(read("acme/sandbox#5")).resolves.toBeNull();
    await expect(read("acme/sandbox#6")).resolves.toBeNull();
    await expect(read("acme/sandbox#7")).rejects.toThrow("GITHUB_HTTP_502");
    // A repository outside the configured list is out of scope, not read.
    await expect(read("other/repo#1")).resolves.toBeNull();
    await expect(read("not-an-id")).rejects.toThrow("GITHUB_OBJECT_ID_INVALID");
  });

  it("withholds every object of a repository whose access was lost", async () => {
    const { fetchImpl, requests } = fakeGitHub(() =>
      jsonResponse({ message: "Not Found" }, 404),
    );
    await expect(
      connector(fetchImpl).fetchById({ scope: {}, objectId: "acme/sandbox#1" }),
    ).resolves.toBeNull();
    expect(requests.map((url) => url.pathname)).toEqual([
      "/repos/acme/sandbox",
    ]);
  });
});
