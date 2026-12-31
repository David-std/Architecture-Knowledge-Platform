import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  JiraCloudSourceConnector,
  LinearSourceConnector,
} from "../src/external-work-connectors.js";

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];
  for await (const value of iterable) values.push(value);
  return values;
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

it("never sends Jira a search without a limit", async () => {
  const sent: string[] = [];
  const connector = new JiraCloudSourceConnector({
    baseUrl: "https://team.atlassian.net",
    authorizationHeader: "Basic x",
    fetchImpl: async (_url, init) => {
      sent.push(String(JSON.parse(String(init?.body)).jql));
      return new Response(JSON.stringify({ issues: [], isLast: true }));
    },
  });
  await collect(
    connector.pull({
      scope: {},
      target: { kind: "OPAQUE_CURSOR", value: "2026-09-28T06:00:00.000Z" },
      pageSize: 10,
    }),
  );
  expect(sent).toEqual([
    'updated >= "1970-01-02" ORDER BY updated ASC, key ASC',
  ]);
});

describe("external work source connectors", () => {
  it("maps Jira issues as read-only verified provider references with mapped ACL provenance", async () => {
    const fetchImpl = vi.fn(
      async (_url: string | URL | Request, init?: RequestInit) => {
        expect(init?.method).toBe("POST");
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(String(body.jql)).toMatch(/updated >= "-\d+m"/u);
        expect(String(body.jql)).not.toContain("T23:55:00.000Z");
        expect(String(body.jql)).not.toContain("updated <=");
        return jsonResponse({
          issues: [
            {
              id: "10001",
              key: "ARCH-42",
              fields: {
                summary: "Bound provider issue",
                updated: "2026-09-28T05:00:00.000+0000",
                status: { name: "In Progress" },
                project: { id: "10000" },
                security: { id: "7" },
                assignee: { accountId: "acct-1" },
              },
            },
          ],
        });
      },
    );
    const connector = new JiraCloudSourceConnector({
      baseUrl: "https://example.atlassian.net",
      authorizationHeader: "Bearer test-only",
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(connector.describe()).toMatchObject({
      sourceSystem: "jira",
      replication: "REFERENCE",
      permissionFidelity: "SOURCE_ACL_MAPPED",
      deletionPropagation: "NONE",
      incremental: { cursor: true, webhook: false },
    });

    const objects = await collect(
      connector.pull({
        scope: {},
        from: { kind: "OPAQUE_CURSOR", value: "2026-09-27T00:00:00.000Z" },
        target: { kind: "OPAQUE_CURSOR", value: "2026-09-28T06:00:00.000Z" },
        pageSize: 25,
      }),
    );

    expect(objects).toHaveLength(1);
    expect(objects[0]).toMatchObject({
      objectId: "10001",
      sourceSystem: "jira",
      sourceVersion: "2026-09-28T05:00:00.000+0000",
      operation: "UPSERT",
      contentTrust: "UNTRUSTED_EXTERNAL",
      permissions: {
        fidelity: "SOURCE_ACL_MAPPED",
        uncertain: true,
      },
      metadata: {
        provider: "jira",
        providerVerified: true,
        key: "ARCH-42",
        status: "In Progress",
        aclBasis: "API_VISIBILITY_PLUS_PROJECT_SECURITY_HINTS",
      },
    });
  });

  it("reports provider webhook capability without requiring the polling adapter to own the signing secret", () => {
    const jira = new JiraCloudSourceConnector({
      baseUrl: "https://example.atlassian.net",
      authorizationHeader: "Bearer test-only",
      webhookEnabled: true,
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    const linear = new LinearSourceConnector({
      authorizationHeader: "test-only-key",
      webhookEnabled: true,
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });

    expect(jira.describe().incremental).toEqual({
      cursor: true,
      webhook: false,
    });
    expect(linear.describe().incremental).toEqual({
      cursor: true,
      webhook: true,
    });
  });

  it("fails Jira webhook verification closed unless a deployment verifier is supplied", async () => {
    const request = {
      rawBody: new TextEncoder().encode(
        JSON.stringify({
          webhookEvent: "jira:issue_updated",
          issue: { id: "10001" },
        }),
      ),
      headers: {},
    };
    const connector = new JiraCloudSourceConnector({
      baseUrl: "https://example.atlassian.net",
      authorizationHeader: "Bearer test-only",
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    await expect(connector.verifyWebhook(request)).resolves.toEqual({
      accepted: false,
      reason: "JIRA_WEBHOOK_VERIFIER_REQUIRED",
    });

    const verified = new JiraCloudSourceConnector({
      baseUrl: "https://example.atlassian.net",
      authorizationHeader: "Bearer test-only",
      fetchImpl: vi.fn() as unknown as typeof fetch,
      webhookVerifier: () => true,
    });
    await expect(verified.verifyWebhook(request)).resolves.toMatchObject({
      accepted: true,
      eventId: "jira:issue_updated",
    });
  });

  it("reads every existing Linear issue on the first pull, without a checkpoint", async () => {
    const filters: unknown[] = [];
    const fetchImpl = vi.fn(
      async (_url: string | URL | Request, init?: RequestInit) => {
        filters.push(JSON.parse(String(init?.body)).variables.filter);
        return jsonResponse({
          data: {
            issues: {
              nodes: [],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        });
      },
    );
    const connector = new LinearSourceConnector({
      authorizationHeader: "test-only-key",
      endpoint: "https://linear.invalid/graphql",
      fetchImpl: fetchImpl as typeof fetch,
    });
    await collect(
      connector.pull({
        scope: {},
        target: { kind: "OPAQUE_CURSOR", value: "2026-09-28T06:00:00.000Z" },
        pageSize: 50,
      }),
    );
    expect(filters).toEqual([
      { updatedAt: { lte: "2026-09-28T06:00:00.000Z" } },
    ]);
  });

  it("includes archived Linear issues only in incremental pulls and maps them as deletions", async () => {
    const requests: Array<{
      query: string;
      variables: Record<string, unknown>;
    }> = [];
    const fetchImpl = vi.fn(
      async (_url: string | URL | Request, init?: RequestInit) => {
        requests.push(JSON.parse(String(init?.body)));
        return jsonResponse({
          data: {
            issues: {
              nodes: [
                {
                  id: "lin-archived",
                  identifier: "ENG-30",
                  title: "Archived issue",
                  updatedAt: "2026-09-28T05:00:00.000Z",
                  archivedAt: "2026-09-28T05:10:00.000Z",
                  trashed: false,
                  team: { id: "team-1", key: "ENG" },
                },
              ],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        });
      },
    );
    const connector = new LinearSourceConnector({
      authorizationHeader: "test-only-key",
      endpoint: "https://linear.invalid/graphql",
      fetchImpl: fetchImpl as typeof fetch,
    });
    const target = {
      kind: "OPAQUE_CURSOR" as const,
      value: "2026-09-28T06:00:00.000Z",
    };
    await collect(connector.pull({ scope: {}, target }));
    const incremental = await collect(
      connector.pull({
        scope: {},
        from: { kind: "OPAQUE_CURSOR", value: "2026-09-27T00:00:00.000Z" },
        target,
      }),
    );
    expect(
      requests.map((request) => request.variables.includeArchived),
    ).toEqual([false, true]);
    expect(requests[0]?.query).toContain("trashed archivedAt");
    expect(incremental).toEqual([
      expect.objectContaining({
        objectId: "lin-archived",
        operation: "DELETE",
        sourceVersion: "2026-09-28T05:10:00.000Z",
        metadata: expect.objectContaining({
          trashed: false,
          archivedAt: "2026-09-28T05:10:00.000Z",
        }),
      }),
    ]);
    expect(incremental[0]).not.toHaveProperty("title");
    expect(incremental[0]).not.toHaveProperty("content");
  });

  it("reads Linear trash state on point reads and returns null only for absence", async () => {
    const responses = [
      {
        issue: {
          id: "lin-trashed",
          identifier: "ENG-31",
          title: "Trashed issue",
          updatedAt: "2026-09-28T05:00:00.000Z",
          archivedAt: null,
          trashed: true,
        },
      },
      {
        issue: {
          id: "lin-live",
          identifier: "ENG-32",
          title: "Live issue",
          updatedAt: "2026-09-28T05:00:00.000Z",
          archivedAt: null,
          trashed: false,
        },
      },
      { issue: null },
    ].map(({ issue }) => ({ issues: { nodes: issue ? [issue] : [] } }));
    const queries: string[] = [];
    const fetchImpl = vi.fn(
      async (_url: string | URL | Request, init?: RequestInit) => {
        queries.push(JSON.parse(String(init?.body)).query);
        return jsonResponse({ data: responses.shift() });
      },
    );
    const connector = new LinearSourceConnector({
      authorizationHeader: "test-only-key",
      endpoint: "https://linear.invalid/graphql",
      fetchImpl: fetchImpl as typeof fetch,
    });
    const trashed = await connector.fetchById({
      scope: {},
      objectId: "lin-trashed",
    });
    expect(trashed).toMatchObject({
      operation: "DELETE",
      // Without an archive timestamp the deletion keeps the last edit version;
      // the inbox resolves an equal version in favor of the deletion.
      sourceVersion: "2026-09-28T05:00:00.000Z",
      metadata: { trashed: true, archivedAt: null },
    });
    await expect(
      connector.fetchById({ scope: {}, objectId: "lin-live" }),
    ).resolves.toMatchObject({ operation: "UPSERT", title: "Live issue" });
    await expect(
      connector.fetchById({ scope: {}, objectId: "lin-gone" }),
    ).resolves.toBeNull();
    expect(queries[0]).toContain("trashed archivedAt");
    // `issue(id:)` is never null in Linear's schema: absence is an error there.
    expect(queries[0]).toMatch(/issues\(first:1.*includeArchived:true/u);
  });

  it("reads as missing an issue of a team or project that is not read any more", async () => {
    const asked: Array<{ url: string; body: string }> = [];
    const answering = (answers: unknown[]) =>
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        asked.push({ url: String(url), body: String(init?.body ?? "") });
        return jsonResponse(answers.shift());
      }) as unknown as typeof fetch;
    const linear = new LinearSourceConnector({
      authorizationHeader: "test-only-key",
      teams: ["team-a"],
      fetchImpl: answering([{ data: { issues: { nodes: [] } } }]),
    });
    await expect(
      linear.fetchById({ scope: {}, objectId: "lin-other-team" }),
    ).resolves.toBeNull();
    expect(JSON.parse(asked[0]!.body).variables.filter).toEqual({
      id: { eq: "lin-other-team" },
      team: { id: { in: ["team-a"] } },
    });

    const issue = {
      id: "10042",
      key: "OLD-1",
      fields: { summary: "Moved", updated: "2026-09-28T05:00:00.000Z" },
    };
    const jira = new JiraCloudSourceConnector({
      baseUrl: "https://jira.invalid",
      authorizationHeader: "test-only-key",
      jql: "project in (NEW)",
      fetchImpl: answering([
        issue,
        { issues: [] },
        issue,
        { issues: [{ id: "10042" }] },
      ]),
    });
    await expect(
      jira.fetchById({ scope: {}, objectId: "10042" }),
    ).resolves.toBeNull();
    expect(JSON.parse(asked[2]!.body).jql).toBe(
      '(project in (NEW)) AND id = "10042"',
    );
    await expect(
      jira.fetchById({ scope: {}, objectId: "10042" }),
    ).resolves.toMatchObject({ objectId: "10042", operation: "UPSERT" });
  });

  it("maps Linear GraphQL issues and advances cursor pagination without write-back", async () => {
    const fetchImpl = vi.fn(
      async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          variables: {
            after: string | null;
            filter: { updatedAt: { gt?: string; lte: string } };
          };
        };
        if (body.variables.after === null) {
          expect(body.variables.filter.updatedAt).toEqual({
            gt: "2026-09-26T23:55:00.000Z",
            lte: "2026-09-28T06:00:00.000Z",
          });
          return jsonResponse({
            data: {
              issues: {
                nodes: [
                  {
                    id: "lin-1",
                    identifier: "ENG-7",
                    title: "Bound Linear issue",
                    updatedAt: "2026-09-28T05:30:00.000Z",
                    url: "https://linear.app/example/issue/ENG-7",
                    team: { id: "team-1", key: "ENG" },
                    state: { name: "Started" },
                    assignee: { id: "user-1" },
                  },
                ],
                pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
              },
            },
          });
        }
        return jsonResponse({
          data: {
            issues: {
              nodes: [],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        });
      },
    );
    const connector = new LinearSourceConnector({
      authorizationHeader: "test-only-key",
      endpoint: "https://linear.invalid/graphql",
      fetchImpl: fetchImpl as typeof fetch,
    });

    const objects = await collect(
      connector.pull({
        scope: {},
        from: { kind: "OPAQUE_CURSOR", value: "2026-09-27T00:00:00.000Z" },
        target: { kind: "OPAQUE_CURSOR", value: "2026-09-28T06:00:00.000Z" },
        pageSize: 50,
      }),
    );

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(objects).toHaveLength(1);
    expect(objects[0]).toMatchObject({
      objectId: "lin-1",
      sourceSystem: "linear",
      sourceVersion: "2026-09-28T05:30:00.000Z",
      operation: "UPSERT",
      permissions: {
        fidelity: "SOURCE_ACL_MAPPED",
        uncertain: true,
      },
      metadata: {
        provider: "linear",
        providerVerified: true,
        identifier: "ENG-7",
        teamKey: "ENG",
        status: "Started",
        aclBasis: "API_VISIBILITY_PLUS_TEAM_SCOPE_HINTS",
      },
    });
    expect(connector.describe()).toMatchObject({
      replication: "REFERENCE",
      dataResidency: "EXTERNAL",
      deletionPropagation: "TOMBSTONE",
      incremental: { cursor: true, webhook: false },
      rateLimit: { kind: "DECLARED", requestsPerMinute: 40 },
    });
  });

  it("verifies Linear webhook HMAC and freshness before accepting provider events", async () => {
    const secret = "linear-test-secret";
    const now = Date.parse("2026-09-28T06:00:00.000Z");
    const payload = JSON.stringify({
      id: "delivery-1",
      webhookTimestamp: now,
      data: { id: "lin-1" },
    });
    const signature = createHmac("sha256", secret)
      .update(payload)
      .digest("hex");
    const connector = new LinearSourceConnector({
      authorizationHeader: "test-only-key",
      webhookSecret: secret,
      fetchImpl: vi.fn() as unknown as typeof fetch,
      now: () => now,
    });

    await expect(
      connector.verifyWebhook({
        rawBody: new TextEncoder().encode(payload),
        headers: { "linear-signature": signature },
      }),
    ).resolves.toMatchObject({
      accepted: true,
      eventId: "delivery-1",
    });

    const stalePayload = JSON.stringify({
      id: "delivery-2",
      webhookTimestamp: now - 120_000,
      data: { id: "lin-2" },
    });
    const staleSignature = createHmac("sha256", secret)
      .update(stalePayload)
      .digest("hex");
    await expect(
      connector.verifyWebhook({
        rawBody: new TextEncoder().encode(stalePayload),
        headers: { "linear-signature": staleSignature },
      }),
    ).resolves.toEqual({
      accepted: false,
      reason: "LINEAR_WEBHOOK_TIMESTAMP_INVALID",
    });
  });
});
