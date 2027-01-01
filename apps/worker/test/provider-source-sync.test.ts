import { describe, expect, it, vi } from "vitest";
import type { SourceConnectorPort } from "@akp/domain";
import type { Postgres } from "@akp/postgres";
import {
  LinearSourceConnector,
  ProviderRateLimitedError,
  type ProviderHealthState,
} from "../src/external-work-connectors.js";
import {
  PROVIDER_RECHECK_BATCH_SIZE,
  PROVIDER_RECHECK_SPACING_MINUTES,
  PROVIDER_TOMBSTONE_RECHECK_RETENTION_DAYS,
  syncProviderSourceConnector,
} from "../src/provider-source-sync.js";

function fakeDatabase(
  activeObjects: Array<Record<string, unknown>> = [],
  registration: Record<string, unknown> = {},
) {
  const checkpointUpdates: unknown[][] = [];
  const objectCheckUpdates: unknown[][] = [];
  const linkedHealthUpdates: unknown[][] = [];
  const poolQuery = vi.fn(async (sql: string, values?: unknown[]) => {
    if (sql.includes("from spaces s join organizations o"))
      return { rows: [{ places: [], shared: false }] };
    if (sql.includes("from source_connector_registrations r")) {
      return {
        rows: [
          {
            id: "11111111-1111-4111-8111-111111111111",
            space_id: "22222222-2222-4222-8222-222222222222",
            vault_id: "33333333-3333-4333-8333-333333333333",
            source_system: "linear",
            credential_ref: "LINEAR_TEST_TOKEN",
            provider_config: {},
            provider_checkpoint_kind: "OPAQUE_CURSOR",
            provider_checkpoint_value: "2026-09-27T00:00:00.000Z",
            ...registration,
          },
        ],
      };
    }
    if (sql.includes("select greatest(")) {
      return { rows: [{ sequence: 7 }] };
    }
    if (
      sql.includes("from source_connector_events") &&
      sql.includes("event_id=$2")
    ) {
      return { rows: [] };
    }
    if (sql.includes("from source_connector_objects o")) {
      expect(sql).toContain("o.lifecycle in ('ACTIVE','WITHHELD')");
      expect(sql).toContain("o.updated_at > now() - make_interval(days => $4)");
      expect(sql).toContain(
        "provider_last_checked_at < now() - make_interval(mins => $2)",
      );
      expect(sql).toContain("limit $3");
      expect(values).toEqual([
        "11111111-1111-4111-8111-111111111111",
        PROVIDER_RECHECK_SPACING_MINUTES,
        PROVIDER_RECHECK_BATCH_SIZE,
        PROVIDER_TOMBSTONE_RECHECK_RETENTION_DAYS,
      ]);
      return { rows: activeObjects };
    }
    if (
      sql.includes("select count(*)::int count") &&
      sql.includes("from source_connector_events") &&
      sql.includes("status<>'APPLIED'")
    ) {
      return { rows: [{ count: 0 }] };
    }
    if (
      sql.includes("update source_connector_objects") &&
      sql.includes("provider_last_checked_at")
    ) {
      objectCheckUpdates.push(values ?? []);
      return { rows: [] };
    }
    if (sql.includes("update external_object_refs r")) {
      linkedHealthUpdates.push(values ?? []);
      return { rows: [] };
    }
    if (
      sql.includes("update source_connector_checkpoints") &&
      sql.includes("provider_checkpoint_kind")
    ) {
      checkpointUpdates.push(values ?? []);
      return { rows: [] };
    }
    if (sql.includes("update source_connector_checkpoints")) {
      return { rows: [] };
    }
    throw new Error(`UNEXPECTED_POOL_QUERY:${sql}`);
  });
  const lockClient = {
    query: vi.fn(async (sql: string) => {
      if (sql.includes("pg_try_advisory_lock")) {
        return { rows: [{ locked: true }] };
      }
      if (sql.includes("pg_advisory_unlock")) {
        return { rows: [{ pg_advisory_unlock: true }] };
      }
      throw new Error(`UNEXPECTED_LOCK_QUERY:${sql}`);
    }),
    release: vi.fn(),
  };
  const db = {
    pool: {
      query: poolQuery,
      connect: vi.fn(async () => lockClient),
    },
  } as unknown as Postgres;
  return {
    db,
    poolQuery,
    checkpointUpdates,
    objectCheckUpdates,
    linkedHealthUpdates,
    lockClient,
  };
}

describe("provider source sync", () => {
  it("advances a provider checkpoint only after discovered events are durably applied", async () => {
    const { db, checkpointUpdates, linkedHealthUpdates, lockClient } =
      fakeDatabase();
    const appendEvent = vi.fn(async () => ({
      id: "event-row",
      status: "PENDING",
      duplicate: false,
      sequence: 8,
    }));
    const applied = {
      eventId: "linear:event",
      connectorId: "11111111-1111-4111-8111-111111111111",
      spaceId: "22222222-2222-4222-8222-222222222222",
      vaultId: "33333333-3333-4333-8333-333333333333",
      sequence: 8,
      operation: "UPSERT" as const,
      objectId: "lin-1",
    };
    const applyNextEvent = vi
      .fn()
      .mockResolvedValueOnce(applied)
      .mockResolvedValueOnce(null);

    const port = {
      describe: () => ({
        schemaVersion: 1 as const,
        connectorId: "linear-test",
        sourceSystem: "linear",
        objectTypes: ["ISSUE"],
        incremental: { cursor: true, webhook: false },
        permissionFidelity: "SOURCE_ACL_MAPPED" as const,
        replication: "REFERENCE" as const,
        dataResidency: "EXTERNAL" as const,
        attachments: { supported: false },
        rateLimit: { kind: "NONE" as const },
        checkpointModel: "OPAQUE_CURSOR" as const,
        deletionPropagation: "NONE" as const,
        sourceVersioning: true,
        contentTrust: "UNTRUSTED_EXTERNAL" as const,
      }),
      checkpoint: vi.fn(async () => ({
        kind: "OPAQUE_CURSOR" as const,
        value: "2026-09-28T00:00:00.000Z",
      })),
      pull: async function* () {
        yield {
          objectId: "lin-1",
          objectType: "ISSUE",
          sourceSystem: "linear",
          sourceVersion: "2026-09-27T12:00:00.000Z",
          operation: "UPSERT" as const,
          title: "Provider issue",
          contentTrust: "UNTRUSTED_EXTERNAL" as const,
          permissions: {
            fidelity: "SOURCE_ACL_MAPPED" as const,
            uncertain: true,
            aclFingerprint: "acl-1",
          },
          attachments: [],
          metadata: {
            provider: "linear",
            providerVerified: true,
            updatedAt: "2026-09-27T12:00:00.000Z",
          },
        };
      },
      fetchById: vi.fn(async () => null),
      verifyWebhook: vi.fn(async () => ({
        accepted: false,
        reason: "NOT_USED",
      })),
      health: vi.fn(
        async (): Promise<{
          state: ProviderHealthState;
        }> => ({ state: "AVAILABLE" }),
      ),
    } as unknown as SourceConnectorPort & {
      health(): Promise<{ state: ProviderHealthState; reason?: string }>;
    };

    const result = await syncProviderSourceConnector(
      db,
      "11111111-1111-4111-8111-111111111111",
      { LINEAR_TEST_TOKEN: "test-secret" },
      {
        providerPort: () => port,
        appendEvent,
        applyNextEvent,
      },
    );

    expect(result).toMatchObject({
      provider: "linear",
      discovered: 1,
      appended: 1,
      applied: 1,
      checkpointAdvanced: true,
      health: "AVAILABLE",
      errorCode: null,
    });
    expect(appendEvent).toHaveBeenCalledOnce();
    expect(appendEvent.mock.calls[0]?.[1]).toMatchObject({
      connectorId: "11111111-1111-4111-8111-111111111111",
      objectId: "lin-1",
      metadata: {
        provider: "linear",
        providerVerified: true,
        _akpProviderObservation: {
          providerVerified: true,
          observedVia: "AUTHENTICATED_PROVIDER_ADAPTER",
          sourceVersion: "2026-09-27T12:00:00.000Z",
        },
      },
    });
    expect(checkpointUpdates).toEqual([
      [
        "11111111-1111-4111-8111-111111111111",
        "OPAQUE_CURSOR",
        "2026-09-28T00:00:00.000Z",
        "AVAILABLE",
        null,
      ],
    ]);
    expect(linkedHealthUpdates).toContainEqual([
      "11111111-1111-4111-8111-111111111111",
      "AVAILABLE",
      null,
    ]);
    expect(applyNextEvent).toHaveBeenCalledTimes(2);
    expect(lockClient.release).toHaveBeenCalledOnce();
  });

  it("keeps the recheck rotation bounded to 10 objects every 15 minutes", () => {
    expect(PROVIDER_RECHECK_BATCH_SIZE).toBe(10);
    expect(PROVIDER_RECHECK_SPACING_MINUTES).toBe(15);
    expect(PROVIDER_TOMBSTONE_RECHECK_RETENTION_DAYS).toBe(30);
  });

  it("withholds an ambiguously absent projection and keeps the connector healthy", async () => {
    const { db, checkpointUpdates, objectCheckUpdates, linkedHealthUpdates } =
      fakeDatabase([
        {
          object_id: "lin-missing",
          lifecycle: "ACTIVE",
          source_sequence: 4,
        },
      ]);
    const appendEvent = vi.fn();
    const applyNextEvent = vi.fn().mockResolvedValue(null);
    const withholdObject = vi.fn(async () => true);
    const port = providerPort({ fetchById: vi.fn(async () => null) });

    const result = await syncProviderSourceConnector(
      db,
      "11111111-1111-4111-8111-111111111111",
      { LINEAR_TEST_TOKEN: "test-secret" },
      {
        providerPort: () => port,
        appendEvent,
        applyNextEvent,
        withholdObject,
      },
    );

    expect(result).toMatchObject({
      provider: "linear",
      discovered: 0,
      appended: 0,
      applied: 0,
      withheld: 1,
      restored: 0,
      checkpointAdvanced: true,
      health: "AVAILABLE",
      errorCode: null,
    });
    expect(port.fetchById).toHaveBeenCalledWith({
      scope: {
        spaceId: "22222222-2222-4222-8222-222222222222",
        vaultId: "33333333-3333-4333-8333-333333333333",
      },
      objectId: "lin-missing",
      checkpoint: {
        kind: "OPAQUE_CURSOR",
        value: "2026-09-28T00:00:00.000Z",
      },
    });
    expect(withholdObject).toHaveBeenCalledWith(db, {
      connectorId: "11111111-1111-4111-8111-111111111111",
      objectId: "lin-missing",
      sourceSequence: 4,
    });
    expect(appendEvent).not.toHaveBeenCalled();
    expect(objectCheckUpdates).toEqual([
      ["11111111-1111-4111-8111-111111111111", "lin-missing"],
    ]);
    expect(checkpointUpdates).toEqual([
      [
        "11111111-1111-4111-8111-111111111111",
        "OPAQUE_CURSOR",
        "2026-09-28T00:00:00.000Z",
        "AVAILABLE",
        null,
      ],
    ]);
    expect(linkedHealthUpdates).toContainEqual([
      "11111111-1111-4111-8111-111111111111",
      "AVAILABLE",
      null,
    ]);
  });

  it("tombstones a Linear issue the provider reports as trashed", async () => {
    const { db, checkpointUpdates } = fakeDatabase([
      {
        object_id: "lin-trashed",
        lifecycle: "ACTIVE",
        source_sequence: 5,
      },
    ]);
    const appendEvent = vi.fn(async () => ({
      id: "event-row",
      status: "PENDING" as const,
      duplicate: false,
      sequence: 8,
    }));
    const applyNextEvent = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        eventId: "linear:delete",
        connectorId: "11111111-1111-4111-8111-111111111111",
        spaceId: "22222222-2222-4222-8222-222222222222",
        vaultId: "33333333-3333-4333-8333-333333333333",
        sequence: 8,
        operation: "DELETE" as const,
        objectId: "lin-trashed",
      })
      .mockResolvedValueOnce(null);
    const withholdObject = vi.fn(async () => true);
    const fetchImpl = vi.fn(async () =>
      Response.json({
        data: {
          issues: {
            nodes: [
              {
                id: "lin-trashed",
                identifier: "ENG-12",
                title: "Trashed issue",
                updatedAt: "2026-09-27T10:00:00.000Z",
                archivedAt: "2026-09-27T11:00:00.000Z",
                trashed: true,
                url: "https://linear.app/example/issue/ENG-12",
                team: { id: "team-1", key: "ENG" },
                state: { name: "Todo" },
                assignee: null,
              },
            ],
          },
        },
      }),
    );
    const linear = new LinearSourceConnector({
      authorizationHeader: "test-only-key",
      endpoint: "https://linear.invalid/graphql",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const port = providerPort({
      fetchById: vi.fn((input) => linear.fetchById(input)),
    });

    const result = await syncProviderSourceConnector(
      db,
      "11111111-1111-4111-8111-111111111111",
      { LINEAR_TEST_TOKEN: "test-secret" },
      { providerPort: () => port, appendEvent, applyNextEvent, withholdObject },
    );

    expect(result).toMatchObject({
      appended: 1,
      applied: 1,
      withheld: 0,
      checkpointAdvanced: true,
      health: "AVAILABLE",
    });
    expect(withholdObject).not.toHaveBeenCalled();
    expect(appendEvent.mock.calls[0]?.[1]).toMatchObject({
      operation: "DELETE",
      objectId: "lin-trashed",
      sourceVersion: "2026-09-27T11:00:00.000Z",
      content: null,
      metadata: { trashed: true, archivedAt: "2026-09-27T11:00:00.000Z" },
    });
    expect(checkpointUpdates).toHaveLength(1);
  });

  it("restores a withheld projection once the provider shows it again", async () => {
    const { db } = fakeDatabase([
      {
        object_id: "lin-back",
        lifecycle: "WITHHELD",
        source_sequence: 4,
      },
    ]);
    const appendEvent = vi.fn(async () => ({
      id: "event-row",
      status: "PENDING" as const,
      duplicate: false,
      sequence: 8,
    }));
    const applyNextEvent = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        eventId: "linear:restore",
        connectorId: "11111111-1111-4111-8111-111111111111",
        spaceId: "22222222-2222-4222-8222-222222222222",
        vaultId: "33333333-3333-4333-8333-333333333333",
        sequence: 8,
        operation: "UPSERT" as const,
        objectId: "lin-back",
      })
      .mockResolvedValueOnce(null);
    const visible = issueObject("lin-back", "2026-09-26T12:00:00.000Z");
    const port = providerPort({ fetchById: vi.fn(async () => visible) });

    const result = await syncProviderSourceConnector(
      db,
      "11111111-1111-4111-8111-111111111111",
      { LINEAR_TEST_TOKEN: "test-secret" },
      {
        providerPort: () => port,
        appendEvent,
        applyNextEvent,
        withholdObject: vi.fn(),
      },
    );

    expect(result).toMatchObject({
      appended: 1,
      applied: 1,
      withheld: 0,
      restored: 1,
      checkpointAdvanced: true,
      health: "AVAILABLE",
    });
    const restore = appendEvent.mock.calls[0]?.[1] as unknown as {
      eventId: string;
      operation: string;
      sourceVersion: string;
    };
    expect(restore).toMatchObject({
      operation: "UPSERT",
      objectId: "lin-back",
      sourceVersion: "2026-09-26T12:00:00.000Z",
      restoresSourceSequence: 4,
      occurredAt: "2026-09-28T00:00:00.000Z",
    });

    // The same provider version observed in a pull keeps its plain identity,
    // so the restore cannot be swallowed as a duplicate of the import.
    const plain = vi.fn(async () => ({
      id: "event-row",
      status: "PENDING" as const,
      duplicate: false,
      sequence: 9,
    }));
    await syncProviderSourceConnector(
      fakeDatabase().db,
      "11111111-1111-4111-8111-111111111111",
      { LINEAR_TEST_TOKEN: "test-secret" },
      {
        providerPort: () =>
          providerPort({
            pull: async function* () {
              yield visible;
            },
          }),
        appendEvent: plain,
        applyNextEvent: vi.fn().mockResolvedValue(null),
      },
    );
    expect(
      (plain.mock.calls[0]?.[1] as unknown as { eventId: string }).eventId,
    ).not.toBe(restore.eventId);
  });

  it("restores a provider tombstone from a visible point read with an older version", async () => {
    const { db } = fakeDatabase([
      {
        object_id: "lin-untrashed",
        lifecycle: "DELETED_TOMBSTONE",
        source_sequence: 6,
      },
    ]);
    const appendEvent = vi.fn(async () => ({
      id: "event-row",
      status: "PENDING" as const,
      duplicate: false,
      sequence: 9,
    }));
    // Linear keeps updatedAt when an issue leaves the trash, so the visible
    // version predates the archive timestamp the tombstone carries.
    const visible = issueObject("lin-untrashed", "2026-09-27T07:26:58.666Z");
    const port = providerPort({ fetchById: vi.fn(async () => visible) });
    const result = await syncProviderSourceConnector(
      db,
      "11111111-1111-4111-8111-111111111111",
      { LINEAR_TEST_TOKEN: "test-secret" },
      {
        providerPort: () => port,
        appendEvent,
        applyNextEvent: vi.fn().mockResolvedValue(null),
        withholdObject: vi.fn(),
      },
    );
    expect(result).toMatchObject({ appended: 1, restored: 1, withheld: 0 });
    expect(appendEvent.mock.calls[0]?.[1]).toMatchObject({
      operation: "UPSERT",
      objectId: "lin-untrashed",
      sourceVersion: "2026-09-27T07:26:58.666Z",
      restoresSourceSequence: 6,
    });
  });

  it("leaves a tombstone alone while the provider still reports it deleted or absent", async () => {
    for (const pointRead of [
      null,
      {
        ...issueObject("lin-gone", "2026-09-27T07:27:08.312Z"),
        operation: "DELETE" as const,
      },
    ]) {
      const { db } = fakeDatabase([
        {
          object_id: "lin-gone",
          lifecycle: "DELETED_TOMBSTONE",
          source_sequence: 6,
        },
      ]);
      const appendEvent = vi.fn(async () => ({
        id: "event-row",
        status: "APPLIED" as const,
        duplicate: true,
        sequence: 6,
      }));
      const withholdObject = vi.fn();
      const result = await syncProviderSourceConnector(
        db,
        "11111111-1111-4111-8111-111111111111",
        { LINEAR_TEST_TOKEN: "test-secret" },
        {
          providerPort: () =>
            providerPort({ fetchById: vi.fn(async () => pointRead) }),
          appendEvent,
          applyNextEvent: vi.fn().mockResolvedValue(null),
          withholdObject,
        },
      );
      expect(result).toMatchObject({ restored: 0, withheld: 0, appended: 0 });
      expect(withholdObject).not.toHaveBeenCalled();
      for (const call of appendEvent.mock.calls as unknown as Array<
        [unknown, { restoresSourceSequence?: number }]
      >) {
        expect(call[1].restoresSourceSequence).toBeUndefined();
      }
    }
  });

  it("degrades without withholding when a point read fails", async () => {
    const { db, checkpointUpdates } = fakeDatabase([
      {
        object_id: "lin-error",
        lifecycle: "ACTIVE",
        source_sequence: 4,
      },
    ]);
    const withholdObject = vi.fn();
    const port = providerPort({
      fetchById: vi.fn(async () => {
        throw new Error("LINEAR_HTTP_503");
      }),
    });
    const result = await syncProviderSourceConnector(
      db,
      "11111111-1111-4111-8111-111111111111",
      { LINEAR_TEST_TOKEN: "test-secret" },
      {
        providerPort: () => port,
        appendEvent: vi.fn(),
        applyNextEvent: vi.fn().mockResolvedValue(null),
        withholdObject,
      },
    );
    expect(result).toMatchObject({
      checkpointAdvanced: false,
      health: "DEGRADED",
      errorCode: "LINEAR_HTTP_503",
    });
    expect(withholdObject).not.toHaveBeenCalled();
    expect(checkpointUpdates).toEqual([]);
  });
});

describe("provider source sync rate limits and repeated deletions", () => {
  it("backs off without pulling while the GitHub core rate limit is exhausted", async () => {
    const { db, checkpointUpdates } = fakeDatabase([], {
      source_system: "github",
      credential_ref: "AKP_TEST_GITHUB_TOKEN",
      provider_config: {
        repositories: ["acme/sandbox"],
        authorizationScheme: "BEARER",
      },
    });
    const requested: string[] = [];
    const fetchStub = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        requested.push(String(input));
        expect((init?.headers as Record<string, string>).authorization).toBe(
          "Bearer test-secret",
        );
        return new Response(
          JSON.stringify({
            resources: {
              core: {
                limit: 5000,
                remaining: 0,
                reset: Math.floor(Date.now() / 1000) + 600,
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    );
    vi.stubGlobal("fetch", fetchStub);
    try {
      const result = await syncProviderSourceConnector(
        db,
        "11111111-1111-4111-8111-111111111111",
        { AKP_TEST_GITHUB_TOKEN: "test-secret" },
      );
      expect(result).toMatchObject({
        provider: "github",
        discovered: 0,
        checkpointAdvanced: false,
        health: "DEGRADED",
        errorCode: "GITHUB_RATE_LIMITED",
      });
      expect(requested).toEqual(["https://api.github.com/rate_limit"]);
      expect(checkpointUpdates).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects a GitHub registration whose credential is not a bearer token", async () => {
    const { db } = fakeDatabase([], {
      source_system: "github",
      credential_ref: "AKP_TEST_GITHUB_TOKEN",
      provider_config: {
        repositories: ["acme/sandbox"],
        authorizationScheme: "RAW",
      },
    });
    const result = await syncProviderSourceConnector(
      db,
      "11111111-1111-4111-8111-111111111111",
      { AKP_TEST_GITHUB_TOKEN: "test-secret" },
    );
    expect(result).toMatchObject({
      health: "UNAVAILABLE",
      errorCode: "GITHUB_AUTHORIZATION_SCHEME_INVALID",
    });
  });

  it("reports a rate limit hit mid-pull as degraded and holds the checkpoint", async () => {
    const { db, checkpointUpdates } = fakeDatabase();
    const result = await syncProviderSourceConnector(
      db,
      "11111111-1111-4111-8111-111111111111",
      { LINEAR_TEST_TOKEN: "test-secret" },
      {
        providerPort: () =>
          providerPort({
            pull: async function* () {
              yield* [];
              throw new ProviderRateLimitedError(
                "GITHUB_RATE_LIMITED",
                "2026-09-28T01:00:00.000Z",
              );
            },
          }),
        appendEvent: vi.fn(),
        applyNextEvent: vi.fn().mockResolvedValue(null),
      },
    );
    expect(result).toMatchObject({
      checkpointAdvanced: false,
      health: "DEGRADED",
      errorCode: "GITHUB_RATE_LIMITED",
    });
    expect(checkpointUpdates).toEqual([]);
  });

  it("appends nothing for a tombstone the provider reports deleted at a new version", async () => {
    const { db } = fakeDatabase([
      {
        object_id: "acme/sandbox#3",
        lifecycle: "DELETED_TOMBSTONE",
        source_sequence: 6,
      },
    ]);
    const appendEvent = vi.fn();
    const result = await syncProviderSourceConnector(
      db,
      "11111111-1111-4111-8111-111111111111",
      { LINEAR_TEST_TOKEN: "test-secret" },
      {
        providerPort: () =>
          providerPort({
            fetchById: vi.fn(async () => ({
              ...issueObject("acme/sandbox#3", "2026-09-28T00:00:00.000Z"),
              operation: "DELETE" as const,
            })),
          }),
        appendEvent,
        applyNextEvent: vi.fn().mockResolvedValue(null),
      },
    );
    expect(result).toMatchObject({ appended: 0, checkpointAdvanced: true });
    expect(appendEvent).not.toHaveBeenCalled();
  });
});

function issueObject(objectId: string, sourceVersion: string) {
  return {
    objectId,
    objectType: "ISSUE",
    sourceSystem: "linear",
    sourceVersion,
    operation: "UPSERT" as const,
    title: "Visible again",
    contentTrust: "UNTRUSTED_EXTERNAL" as const,
    permissions: {
      fidelity: "SOURCE_ACL_MAPPED" as const,
      uncertain: true,
      aclFingerprint: "acl-1",
    },
    attachments: [],
    metadata: { provider: "linear", updatedAt: sourceVersion },
  };
}

function providerPort(
  overrides: Partial<SourceConnectorPort> = {},
): SourceConnectorPort & {
  health(): Promise<{ state: ProviderHealthState; reason?: string }>;
} {
  return {
    describe: () => ({
      schemaVersion: 1 as const,
      connectorId: "linear-test",
      sourceSystem: "linear",
      objectTypes: ["ISSUE"],
      incremental: { cursor: true, webhook: false },
      permissionFidelity: "SOURCE_ACL_MAPPED" as const,
      replication: "REFERENCE" as const,
      dataResidency: "EXTERNAL" as const,
      attachments: { supported: false },
      rateLimit: { kind: "NONE" as const },
      checkpointModel: "OPAQUE_CURSOR" as const,
      deletionPropagation: "TOMBSTONE" as const,
      sourceVersioning: true,
      contentTrust: "UNTRUSTED_EXTERNAL" as const,
    }),
    checkpoint: vi.fn(async () => ({
      kind: "OPAQUE_CURSOR" as const,
      value: "2026-09-28T00:00:00.000Z",
    })),
    pull: async function* () {
      return;
    },
    fetchById: vi.fn(async () => null),
    health: vi.fn(async () => ({ state: "AVAILABLE" as const })),
    ...overrides,
  };
}
