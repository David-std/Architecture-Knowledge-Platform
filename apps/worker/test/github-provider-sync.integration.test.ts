import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Postgres,
  listActiveProviderPullObjects,
  registerSourceConnector,
} from "@akp/postgres";
import { GitHubSourceConnector } from "../src/external-work-connectors.js";
import { syncProviderSourceConnector } from "../src/provider-source-sync.js";

const databaseUrl = process.env.DATABASE_URL;
const describeDb = databaseUrl ? describe : describe.skip;

type SimulatedIssue = {
  number: number;
  title: string;
  state: "open" | "closed";
  updatedAt: string;
  pullRequest?: { merged_at: string | null };
  /** What a point read answers instead of the issue. */
  pointRead?: "DELETED" | "TRANSFERRED" | "NOT_FOUND";
};

function json(
  value: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describeDb("GitHub provider-pull lifecycle through the shared sync", () => {
  let db: Postgres;
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const vaultId = randomUUID();
  let connectorId = "";

  // Simulated GitHub: the repository's issues and pull requests.
  const issues = new Map<number, SimulatedIssue>();
  let rateLimited = false;
  let visibility = "private";
  const minutesAgo = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000)
      .toISOString()
      .replace(/\.\d{3}Z$/u, "Z");

  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.origin !== "https://api.github.com")
      throw new Error("OFF_ALLOWLIST");
    if (url.pathname === "/rate_limit") {
      return json({
        resources: { core: { limit: 5000, remaining: 4000, reset: 0 } },
      });
    }
    if (url.pathname === "/repos/acme/sandbox") {
      return json({ id: 501, private: visibility !== "public", visibility });
    }
    const payload = (entry: SimulatedIssue) => ({
      id: 9000 + entry.number,
      number: entry.number,
      title: entry.title,
      state: entry.state,
      body: `Body of ${entry.number}`,
      labels: [],
      assignees: [],
      user: { id: 42 },
      html_url: `https://github.com/acme/sandbox/issues/${entry.number}`,
      updated_at: entry.updatedAt,
      ...(entry.pullRequest ? { pull_request: entry.pullRequest } : {}),
    });
    if (url.pathname === "/repos/acme/sandbox/issues") {
      if (rateLimited) {
        return json({ message: "API rate limit exceeded" }, 403, {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600),
        });
      }
      const since = url.searchParams.get("since");
      const listed = [...issues.values()]
        .filter((entry) => !entry.pointRead)
        .filter(
          (entry) => !since || Date.parse(entry.updatedAt) >= Date.parse(since),
        )
        .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
      return json(listed.map(payload));
    }
    const match = /^\/repos\/acme\/sandbox\/issues\/(\d+)$/u.exec(url.pathname);
    const entry = match ? issues.get(Number(match[1])) : undefined;
    if (!entry || entry.pointRead === "NOT_FOUND") {
      return json({ message: "Not Found" }, 404);
    }
    if (entry.pointRead === "DELETED") {
      return json({ message: "This issue was deleted" }, 410);
    }
    if (entry.pointRead === "TRANSFERRED") {
      return new Response(null, {
        status: 301,
        headers: { location: "https://api.github.com/repositories/9/issues/1" },
      });
    }
    return json(payload(entry));
  }) as typeof fetch;

  const sync = () =>
    syncProviderSourceConnector(
      db,
      connectorId,
      {},
      {
        providerPort: () =>
          new GitHubSourceConnector({
            authorizationHeader: "Bearer test-only",
            repositories: ["acme/sandbox"],
            fetchImpl,
            sleep: async () => undefined,
          }),
      },
    );

  async function projections() {
    const result = await db.pool.query<{
      object_id: string;
      object_type: string;
      lifecycle: string;
      title: string | null;
      content: string | null;
      status: string | null;
    }>(
      `select object_id,object_type,lifecycle,title,content,
              metadata->>'status' status
         from source_connector_objects
        where connector_id=$1
        order by object_id`,
      [connectorId],
    );
    return Object.fromEntries(result.rows.map((row) => [row.object_id, row]));
  }

  async function makeRecheckDue(): Promise<void> {
    await db.pool.query(
      `update source_connector_objects
          set provider_last_checked_at=null
        where connector_id=$1`,
      [connectorId],
    );
  }

  async function checkpoint() {
    const result = await db.pool.query<{
      value: string | null;
      health: string | null;
      error: string | null;
    }>(
      `select provider_checkpoint_value value,provider_health health,
              provider_last_error_code error
         from source_connector_checkpoints where connector_id=$1`,
      [connectorId],
    );
    return result.rows[0];
  }

  beforeAll(async () => {
    db = new Postgres(databaseUrl!);
    await db.pool.query(
      "insert into organizations(id,slug,name) values($1,$2,$3)",
      [organizationId, `github-${organizationId.slice(0, 8)}`, "GitHub"],
    );
    await db.pool.query(
      `insert into spaces(
         id,organization_id,slug,name,visibility,knowledge_repo_path
       ) values($1,$2,$3,$4,'PRIVATE',$5)`,
      [
        spaceId,
        organizationId,
        `github-${spaceId.slice(0, 8)}`,
        "GitHub",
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
        `test/github/${vaultId}`,
        "GitHub vault",
        `github-${vaultId}`,
      ],
    );
    const connector = await registerSourceConnector(db, {
      spaceId,
      vaultId,
      connectorKey: "github-sandbox",
      sourceSystem: "github",
      publicKeyPem: null,
      connectorMode: "PROVIDER_PULL",
      credentialRef: "AKP_TEST_GITHUB_TOKEN",
      providerConfig: {
        repositories: ["acme/sandbox"],
        authorizationScheme: "BEARER",
      },
      descriptor: {
        schemaVersion: 1,
        sourceSystem: "github",
        objectTypes: ["ISSUE", "PULL_REQUEST"],
        checkpointModel: "OPAQUE_CURSOR",
        contentTrust: "UNTRUSTED_EXTERNAL",
        replication: "REFERENCE",
        deletionPropagation: "TOMBSTONE",
      },
    });
    connectorId = String(connector.id);
  });

  afterAll(async () => {
    if (!db) return;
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

  it("imports, updates, withholds, tombstones, restores and backs off on rate limits", async () => {
    // First sync imports everything that already exists, issues and PRs.
    issues.set(1, {
      number: 1,
      title: "First issue",
      state: "open",
      updatedAt: minutesAgo(600),
    });
    issues.set(2, {
      number: 2,
      title: "A pull request",
      state: "open",
      updatedAt: minutesAgo(500),
      pullRequest: { merged_at: null },
    });
    issues.set(3, {
      number: 3,
      title: "Third issue",
      state: "open",
      updatedAt: minutesAgo(400),
    });
    expect(await sync()).toMatchObject({
      discovered: 3,
      appended: 3,
      applied: 3,
      checkpointAdvanced: true,
      health: "AVAILABLE",
    });
    let rows = await projections();
    expect(rows["acme/sandbox#1"]).toMatchObject({
      object_type: "ISSUE",
      lifecycle: "ACTIVE",
      content: "Body of 1",
    });
    expect(rows["acme/sandbox#2"]).toMatchObject({
      object_type: "PULL_REQUEST",
      lifecycle: "ACTIVE",
      status: "open",
    });
    const served = await listActiveProviderPullObjects(db, {
      spaceId,
      vaultId,
      limit: 10,
    });
    expect(served.map((row) => String(row.object_id)).sort()).toEqual([
      "acme/sandbox#1",
      "acme/sandbox#2",
      "acme/sandbox#3",
    ]);
    const firstCheckpoint = (await checkpoint())?.value;

    // Edits and state changes arrive incrementally; merged and closed are
    // statuses of an active projection.
    issues.set(1, {
      ...issues.get(1)!,
      title: "First issue, renamed",
      updatedAt: minutesAgo(1),
    });
    issues.set(2, {
      ...issues.get(2)!,
      state: "closed",
      updatedAt: minutesAgo(1),
      pullRequest: { merged_at: minutesAgo(1) },
    });
    expect(await sync()).toMatchObject({
      discovered: 2,
      appended: 2,
      applied: 2,
      checkpointAdvanced: true,
    });
    rows = await projections();
    expect(rows["acme/sandbox#1"]).toMatchObject({
      lifecycle: "ACTIVE",
      title: "First issue, renamed",
    });
    expect(rows["acme/sandbox#2"]).toMatchObject({
      lifecycle: "ACTIVE",
      status: "merged",
    });
    expect((await checkpoint())?.value).not.toBe(firstCheckpoint);

    // #3 is deleted (410 Gone): an explicit signal, so a tombstone.
    // #1 is transferred to another repository (301): ambiguous, so withheld.
    issues.set(3, { ...issues.get(3)!, pointRead: "DELETED" });
    issues.set(1, { ...issues.get(1)!, pointRead: "TRANSFERRED" });
    await makeRecheckDue();
    expect(await sync()).toMatchObject({
      withheld: 1,
      checkpointAdvanced: true,
      health: "AVAILABLE",
    });
    rows = await projections();
    expect(rows["acme/sandbox#3"]).toMatchObject({
      lifecycle: "DELETED_TOMBSTONE",
      content: null,
    });
    expect(rows["acme/sandbox#1"]).toMatchObject({ lifecycle: "WITHHELD" });
    const stillServed = await listActiveProviderPullObjects(db, {
      spaceId,
      vaultId,
      limit: 10,
    });
    expect(stillServed.map((row) => String(row.object_id))).toEqual([
      "acme/sandbox#2",
    ]);

    // A tombstone still reported deleted appends nothing on later rechecks.
    await makeRecheckDue();
    expect(await sync()).toMatchObject({
      appended: 0,
      withheld: 0,
      restored: 0,
    });

    // #1 is transferred back: a visible point read restores it.
    issues.set(1, { ...issues.get(1)!, pointRead: undefined });
    await makeRecheckDue();
    expect(await sync()).toMatchObject({
      restored: 1,
      checkpointAdvanced: true,
    });
    rows = await projections();
    expect(rows["acme/sandbox#1"]).toMatchObject({
      lifecycle: "ACTIVE",
      title: "First issue, renamed",
    });

    // An exhausted rate limit degrades and holds the checkpoint.
    const heldCheckpoint = (await checkpoint())?.value;
    rateLimited = true;
    expect(await sync()).toMatchObject({
      checkpointAdvanced: false,
      health: "DEGRADED",
      errorCode: "GITHUB_RATE_LIMITED",
    });
    expect(await checkpoint()).toMatchObject({
      value: heldCheckpoint,
      health: "DEGRADED",
      error: "GITHUB_RATE_LIMITED",
    });
    rows = await projections();
    expect(rows["acme/sandbox#2"]).toMatchObject({ lifecycle: "ACTIVE" });

    // Once the limit resets the next sync recovers.
    rateLimited = false;
    expect(await sync()).toMatchObject({
      checkpointAdvanced: true,
      health: "AVAILABLE",
    });
  });

  it("goes on when an object read twice changed without a newer version", async () => {
    // The repository becomes public: its issues change, `updated_at` does not,
    // and every sync reads the last minutes again.
    issues.set(4, {
      number: 4,
      title: "Fourth issue",
      state: "open",
      updatedAt: minutesAgo(1),
    });
    expect(await sync()).toMatchObject({ health: "AVAILABLE" });
    visibility = "public";
    expect(await sync()).toMatchObject({
      checkpointAdvanced: true,
      health: "AVAILABLE",
      errorCode: null,
    });
    // Read a third time, it is the same observation.
    expect(await sync()).toMatchObject({ appended: 0, health: "AVAILABLE" });
  });
});
