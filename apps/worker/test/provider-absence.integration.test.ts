import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SourceConnectorObject, SourceConnectorPort } from "@akp/domain";
import {
  Postgres,
  SERVABLE_EXTERNAL_REF_PREDICATE,
  listActiveProviderPullObjects,
  registerSourceConnector,
  withholdProviderSourceConnectorObject,
} from "@akp/postgres";
import type { ProviderHealthState } from "../src/external-work-connectors.js";
import { syncProviderSourceConnector } from "../src/provider-source-sync.js";

const databaseUrl = process.env.DATABASE_URL;
const describeDb = databaseUrl ? describe : describe.skip;

function issue(
  objectId: string,
  sourceVersion: string,
  overrides: Partial<SourceConnectorObject> = {},
): SourceConnectorObject {
  return {
    objectId,
    objectType: "ISSUE",
    sourceSystem: "linear",
    sourceVersion,
    operation: "UPSERT",
    title: `Issue ${objectId}`,
    content: `Body of ${objectId}`,
    contentType: "text/plain",
    contentTrust: "UNTRUSTED_EXTERNAL",
    permissions: {
      fidelity: "SOURCE_ACL_MAPPED",
      uncertain: true,
      aclFingerprint: `acl-${objectId}`,
    },
    attachments: [],
    metadata: { provider: "linear", updatedAt: sourceVersion },
    ...overrides,
  };
}

describeDb("provider-pull absence reconciliation", () => {
  let db: Postgres;
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const vaultId = randomUUID();
  let connectorId = "";
  let refId = "";

  // Simulated provider: what a pull returns and what a point read returns.
  let pulled: SourceConnectorObject[] = [];
  const pointReads = new Map<string, SourceConnectorObject | null>();
  let pointReadCount = 0;
  const port: SourceConnectorPort & {
    health(): Promise<{ state: ProviderHealthState; reason?: string }>;
  } = {
    describe: () => ({
      schemaVersion: 1,
      connectorId: "linear-sim",
      sourceSystem: "linear",
      objectTypes: ["ISSUE"],
      incremental: { cursor: true, webhook: false },
      permissionFidelity: "SOURCE_ACL_MAPPED",
      replication: "REFERENCE",
      dataResidency: "EXTERNAL",
      attachments: { supported: false },
      rateLimit: { kind: "NONE" },
      checkpointModel: "OPAQUE_CURSOR",
      deletionPropagation: "TOMBSTONE",
      sourceVersioning: true,
      contentTrust: "UNTRUSTED_EXTERNAL",
    }),
    checkpoint: async () => ({
      kind: "OPAQUE_CURSOR",
      value: new Date().toISOString(),
    }),
    pull: async function* () {
      yield* pulled;
    },
    fetchById: async (input) => {
      pointReadCount += 1;
      return pointReads.has(input.objectId)
        ? (pointReads.get(input.objectId) ?? null)
        : null;
    },
    health: async () => ({ state: "AVAILABLE" }),
  };

  const sync = () =>
    syncProviderSourceConnector(
      db,
      connectorId,
      {},
      { providerPort: () => port },
    );

  async function projection(objectId: string) {
    const result = await db.pool.query<{
      lifecycle: string;
      title: string | null;
      content: string | null;
      source_version: string;
      provider_withheld_at: Date | null;
    }>(
      `select lifecycle,title,content,source_version,provider_withheld_at
         from source_connector_objects
        where connector_id=$1 and object_id=$2`,
      [connectorId, objectId],
    );
    return result.rows[0];
  }

  async function makeRecheckDue(): Promise<void> {
    await db.pool.query(
      `update source_connector_objects
          set provider_last_checked_at=null
        where connector_id=$1`,
      [connectorId],
    );
  }

  async function servedObjectIds(): Promise<string[]> {
    const rows = await listActiveProviderPullObjects(db, {
      spaceId,
      vaultId,
      limit: 100,
    });
    return rows.map((row) => String(row.object_id)).sort();
  }

  async function refServed(): Promise<boolean> {
    const result = await db.pool.query(
      `select r.id from external_object_refs r
        where r.id=$1 and ${SERVABLE_EXTERNAL_REF_PREDICATE}`,
      [refId],
    );
    return result.rowCount === 1;
  }

  async function refLifecycle(): Promise<unknown> {
    const result = await db.pool.query<{ lifecycle: string | null }>(
      `select metadata->'_akpProvenance'->>'lifecycle' lifecycle
         from external_object_refs where id=$1`,
      [refId],
    );
    return result.rows[0]?.lifecycle;
  }

  beforeAll(async () => {
    db = new Postgres(databaseUrl!);
    await db.pool.query(
      "insert into organizations(id,slug,name) values($1,$2,$3)",
      [organizationId, `absence-${organizationId.slice(0, 8)}`, "Absence"],
    );
    await db.pool.query(
      `insert into spaces(
         id,organization_id,slug,name,visibility,knowledge_repo_path
       ) values($1,$2,$3,$4,'PRIVATE',$5)`,
      [
        spaceId,
        organizationId,
        `absence-${spaceId.slice(0, 8)}`,
        "Absence",
        `test/${spaceId}`,
      ],
    );
    await db.pool.query(
      `insert into vaults(
         id,space_id,canonical_path,name,read_only,current_revision,
         vault_key,local_path
       ) values($1,$2,$3,$4,true,'rev-1',$5,$3)`,
      [
        vaultId,
        spaceId,
        `test/absence/${vaultId}`,
        "Absence vault",
        `absence-${vaultId}`,
      ],
    );
    const connector = await registerSourceConnector(db, {
      spaceId,
      vaultId,
      connectorKey: "absence-linear",
      sourceSystem: "linear",
      publicKeyPem: null,
      connectorMode: "PROVIDER_PULL",
      credentialRef: "AKP_TEST_PROVIDER_TOKEN",
      providerConfig: {},
      descriptor: {
        schemaVersion: 1,
        sourceSystem: "linear",
        checkpointModel: "OPAQUE_CURSOR",
        contentTrust: "UNTRUSTED_EXTERNAL",
        replication: "REFERENCE",
      },
    });
    connectorId = String(connector.id);
  });

  afterAll(async () => {
    if (!db) return;
    if (refId) {
      await db.pool.query("delete from external_object_refs where id=$1", [
        refId,
      ]);
    }
    await db.pool.query(
      "delete from source_connector_registrations where id=$1",
      [connectorId],
    );
    await db.pool.query("delete from vaults where id=$1", [vaultId]);
    await db.pool.query("delete from spaces where id=$1", [spaceId]);
    await db.pool.query("delete from organizations where id=$1", [
      organizationId,
    ]);
    await db.close();
  });

  it("withholds ambiguous absence, tombstones explicit deletion and restores visible objects", async () => {
    // Import two visible issues.
    const a1 = issue("lin-a", "2026-12-01T10:00:00.000Z");
    const b1 = issue("lin-b", "2026-12-01T10:00:00.000Z");
    pulled = [a1, b1];
    pointReads.set("lin-a", a1);
    pointReads.set("lin-b", b1);
    expect(await sync()).toMatchObject({
      appended: 2,
      applied: 2,
      withheld: 0,
      checkpointAdvanced: true,
      health: "AVAILABLE",
    });
    expect(await servedObjectIds()).toEqual(["lin-a", "lin-b"]);

    // A session reference linked to the provider projection of A.
    const ref = await db.pool.query<{ id: string }>(
      `insert into external_object_refs(
         space_id,vault_id,provider,object_type,external_id,title,authority,
         metadata
       ) values($1,$2,'linear','ISSUE','ENG-A','Issue lin-a',
                'MIRRORED_PROJECTION',
                '{"_akpProvenance":{"lifecycle":"ACTIVE"}}'::jsonb)
       returning id`,
      [spaceId, vaultId],
    );
    refId = String(ref.rows[0]?.id);
    await db.pool.query(
      `insert into external_object_provider_links(
         external_ref_id,connector_id,object_id
       ) values($1,$2,'lin-a')`,
      [refId, connectorId],
    );
    expect(await refServed()).toBe(true);

    // A disappears from point reads (deleted or no longer visible); B is
    // explicitly trashed by the provider at a newer version.
    pulled = [];
    pointReads.set("lin-a", null);
    pointReads.set(
      "lin-b",
      issue("lin-b", "2026-12-02T10:00:00.000Z", {
        operation: "DELETE",
        content: undefined,
      }),
    );
    await makeRecheckDue();
    const withheld = await sync();
    expect(withheld).toMatchObject({
      appended: 1,
      applied: 1,
      withheld: 1,
      restored: 0,
      checkpointAdvanced: true,
      health: "AVAILABLE",
      errorCode: null,
    });
    expect(await projection("lin-a")).toMatchObject({
      lifecycle: "WITHHELD",
      title: "Issue lin-a",
      content: "Body of lin-a",
      provider_withheld_at: expect.any(Date),
    });
    expect(await projection("lin-b")).toMatchObject({
      lifecycle: "DELETED_TOMBSTONE",
      content: null,
      source_version: "2026-12-02T10:00:00.000Z",
    });
    const health = await db.pool.query<{ provider_health: string }>(
      "select provider_health from source_connector_checkpoints where connector_id=$1",
      [connectorId],
    );
    expect(health.rows[0]?.provider_health).toBe("AVAILABLE");

    // Neither the withheld nor the tombstoned projection is served.
    expect(await servedObjectIds()).toEqual([]);
    expect(await refServed()).toBe(false);
    expect(await refLifecycle()).toBe("WITHHELD");

    // The rotation spacing holds rechecks back until they are due again.
    const readsBefore = pointReadCount;
    expect(await sync()).toMatchObject({ withheld: 0, appended: 0 });
    expect(pointReadCount).toBe(readsBefore);

    // A withheld object stays withheld while it remains absent.
    await makeRecheckDue();
    expect(await sync()).toMatchObject({
      withheld: 0,
      restored: 0,
      appended: 0,
      health: "AVAILABLE",
    });
    expect((await projection("lin-a"))?.lifecycle).toBe("WITHHELD");

    // A becomes visible again at the same provider version: it is restored
    // through the inbox with the content the provider returns now.
    pointReads.set(
      "lin-a",
      issue("lin-a", "2026-12-01T10:00:00.000Z", {
        title: "Issue lin-a (visible again)",
      }),
    );
    await makeRecheckDue();
    expect(await sync()).toMatchObject({
      appended: 1,
      applied: 1,
      restored: 1,
      checkpointAdvanced: true,
      health: "AVAILABLE",
    });
    expect(await projection("lin-a")).toMatchObject({
      lifecycle: "ACTIVE",
      title: "Issue lin-a (visible again)",
      content: "Body of lin-a",
      provider_withheld_at: null,
    });
    expect(await servedObjectIds()).toEqual(["lin-a"]);
    expect(await refServed()).toBe(true);
    expect(await refLifecycle()).toBe("ACTIVE");

    // A further recheck of a visible object appends nothing.
    await makeRecheckDue();
    expect(await sync()).toMatchObject({ appended: 0, restored: 0 });

    // A second withholding episode ends through a newer pulled version.
    pointReads.set("lin-a", null);
    await makeRecheckDue();
    expect(await sync()).toMatchObject({ withheld: 1 });
    expect((await projection("lin-a"))?.lifecycle).toBe("WITHHELD");
    pulled = [
      issue("lin-a", "2026-12-03T10:00:00.000Z", { title: "Issue lin-a v3" }),
    ];
    expect(await sync()).toMatchObject({ appended: 1, applied: 1 });
    expect(await projection("lin-a")).toMatchObject({
      lifecycle: "ACTIVE",
      title: "Issue lin-a v3",
      provider_withheld_at: null,
    });
  });

  it("fences a withhold against a projection that changed since it was read", async () => {
    const current = await db.pool.query<{ source_sequence: string }>(
      `select source_sequence from source_connector_objects
        where connector_id=$1 and object_id='lin-a'`,
      [connectorId],
    );
    const sequence = Number(current.rows[0]?.source_sequence);
    expect(
      await withholdProviderSourceConnectorObject(db, {
        connectorId,
        objectId: "lin-a",
        sourceSequence: sequence - 1,
      }),
    ).toBe(false);
    expect((await projection("lin-a"))?.lifecycle).toBe("ACTIVE");
    await expect(
      db.pool.query(
        `update source_connector_objects set lifecycle='WITHHELD'
          where connector_id=$1 and object_id='lin-a'`,
        [connectorId],
      ),
    ).rejects.toThrow(/source_connector_objects_withheld_at_check/u);
  });

  it("never resurrects a tombstone from a stale pull but restores it from a visible point read", async () => {
    expect((await projection("lin-b"))?.lifecycle).toBe("DELETED_TOMBSTONE");
    pointReads.set(
      "lin-a",
      issue("lin-a", "2026-12-03T10:00:00.000Z", { title: "Issue lin-a v3" }),
    );

    // A delayed pull re-delivers B at a version older than its tombstone.
    pulled = [issue("lin-b", "2026-12-01T11:00:00.000Z", { title: "Stale B" })];
    pointReads.set(
      "lin-b",
      issue("lin-b", "2026-12-02T10:00:00.000Z", {
        operation: "DELETE",
        content: undefined,
      }),
    );
    await makeRecheckDue();
    expect(await sync()).toMatchObject({
      appended: 1,
      applied: 1,
      restored: 0,
      health: "AVAILABLE",
    });
    expect(await projection("lin-b")).toMatchObject({
      lifecycle: "DELETED_TOMBSTONE",
      content: null,
      source_version: "2026-12-02T10:00:00.000Z",
    });

    // Outside the retention window a tombstone is no longer rechecked.
    pulled = [];
    pointReads.set(
      "lin-b",
      issue("lin-b", "2026-12-01T09:30:00.000Z", { title: "Restored B" }),
    );
    await db.pool.query(
      `update source_connector_objects
          set updated_at=now() - interval '31 days'
        where connector_id=$1 and object_id='lin-b'`,
      [connectorId],
    );
    await makeRecheckDue();
    expect(await sync()).toMatchObject({ restored: 0, appended: 0 });
    expect((await projection("lin-b"))?.lifecycle).toBe("DELETED_TOMBSTONE");

    // Within the window, the provider restoring B from the trash without a
    // newer version is proved by the visible point read and restores it.
    await db.pool.query(
      `update source_connector_objects
          set updated_at=now() - interval '1 day'
        where connector_id=$1 and object_id='lin-b'`,
      [connectorId],
    );
    await makeRecheckDue();
    expect(await sync()).toMatchObject({
      appended: 1,
      applied: 1,
      restored: 1,
      health: "AVAILABLE",
    });
    expect(await projection("lin-b")).toMatchObject({
      lifecycle: "ACTIVE",
      title: "Restored B",
      content: "Body of lin-b",
      source_version: "2026-12-01T09:30:00.000Z",
    });
    expect(await servedObjectIds()).toEqual(["lin-a", "lin-b"]);

    // The restore is recorded once; a further recheck appends nothing.
    await makeRecheckDue();
    expect(await sync()).toMatchObject({ appended: 0, restored: 0 });

    // The provider trashes B again: a newer deletion tombstones it again.
    pointReads.set(
      "lin-b",
      issue("lin-b", "2026-12-04T10:00:00.000Z", {
        operation: "DELETE",
        content: undefined,
      }),
    );
    await makeRecheckDue();
    expect(await sync()).toMatchObject({ appended: 1, applied: 1 });
    expect((await projection("lin-b"))?.lifecycle).toBe("DELETED_TOMBSTONE");
  });
});
