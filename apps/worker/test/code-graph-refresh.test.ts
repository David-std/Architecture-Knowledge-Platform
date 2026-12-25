import { createHash, randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { CodeMap } from "@akp/code-map/server";
import { projectCodeGraphIdentity } from "@akp/contracts";
import {
  Postgres,
  PostgresFederatedGraphStore,
  saveCodeMap,
  type OutboxEventRecord,
} from "@akp/postgres";
import { createCodeGraphRefreshHandlers } from "../src/code-graph-refresh.js";

const spaceId = "00000000-0000-0000-0000-000000000003";
const vaultId = randomUUID();
const slug = "payments-refresh";
const identity = projectCodeGraphIdentity(vaultId, slug);
let db: Postgres;

function codeMap(commit: string, functions: readonly string[]): CodeMap {
  const path = "src/entry.ts";
  const common = { hash: "a", rank: 1 };
  return {
    version: 1,
    repository: slug,
    commit,
    dirty: false,
    languages: [{ name: "TypeScript", files: 1, lines: 9, reading: "types" }],
    technologies: [],
    modules: [
      {
        id: ".",
        name: slug,
        kind: "folder",
        files: 1,
        lines: 9,
        languages: ["TypeScript"],
        technologies: [],
        dependsOn: [],
      },
    ],
    files: [
      {
        ...common,
        path,
        module: ".",
        language: "TypeScript",
        lines: 9,
        test: false,
        libraries: [],
      },
    ],
    symbols: functions.map((name, index) => ({
      ...common,
      id: `${path}#${name}`,
      file: path,
      name,
      kind: "function" as const,
      line: index + 1,
      end: index + 1,
      exported: true,
    })),
    edges: functions.slice(1).map((name) => ({
      from: `${path}#${functions[0]}`,
      to: `${path}#${name}`,
      kind: "calls" as const,
      lines: [1],
    })),
    gaps: [],
  };
}

async function push(map: CodeMap, sent = JSON.stringify(map)) {
  return saveCodeMap(db, {
    spaceId,
    vaultId,
    slug,
    commit: map.commit,
    dirty: map.dirty,
    contentHash: createHash("sha256").update(sent).digest("hex"),
    content: gzipSync(sent),
    files: map.files.length,
    symbols: map.symbols.length,
    principalId: null,
    graph: identity,
  });
}

async function requests(projectId: string): Promise<OutboxEventRecord[]> {
  const found = await db.pool.query<{ payload: Record<string, unknown> }>(
    `select payload from event_outbox
      where event_type='CodeGraphRefreshRequested' and resource_id=$1
      order by occurred_at,created_at`,
    [projectId],
  );
  return found.rows.map(({ payload }) => ({
    eventId: randomUUID(),
    eventType: "CodeGraphRefreshRequested",
    eventVersion: 1,
    resourceId: projectId,
    organizationId: null,
    spaceId,
    vaultId,
    correlationId: null,
    causationId: null,
    occurredAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    payload,
  }));
}

const refresh = (event: OutboxEventRecord) =>
  createCodeGraphRefreshHandlers(db).CodeGraphRefreshRequested!(event);
const status = async (projectId: string) =>
  (
    await db.pool.query<{ metadata: Record<string, unknown> }>(
      "select metadata from projects where id=$1",
      [projectId],
    )
  ).rows[0]!.metadata;
const state = () =>
  new PostgresFederatedGraphStore(db).revisionState(
    "CODE",
    spaceId,
    identity.scopeId,
  );
const named = async (name: string) =>
  new PostgresFederatedGraphStore(db).findNodes({
    authorization: {
      spaceId,
      vaults: [{ vaultId, pathPrefix: `projects/${slug}` }],
    },
    domains: ["CODE"],
    payloadContains: { repository: identity.repository, name },
    freshnessPolicy: "FRESH_ONLY",
    limit: 10,
  });

beforeAll(async () => {
  if (!process.env.DATABASE_URL) return;
  db = new Postgres(process.env.DATABASE_URL);
  await db.pool.query(
    `insert into vaults(
       id,space_id,canonical_path,name,read_only,current_revision,vault_key,
       local_path,visibility,enabled
     ) values($1,$2,$3,$4,true,'worker-code:r1',$5,$3,'PRIVATE',true)`,
    [
      vaultId,
      spaceId,
      `/tmp/worker-code-${vaultId}`,
      "Worker code graph test vault",
      `worker-code-${vaultId.slice(0, 8)}`,
    ],
  );
});

afterEach(async () => {
  if (!db) return;
  await db.pool.query("delete from projects where vault_id=$1", [vaultId]);
  await db.pool.query(
    "delete from federated_graph_projection_revisions where vault_id=$1",
    [vaultId],
  );
  await db.pool.query(
    `delete from federated_graph_edges
      where from_node_id in (
        select id from federated_graph_nodes where vault_id=$1
      )
         or to_node_id in (
           select id from federated_graph_nodes where vault_id=$1
         )`,
    [vaultId],
  );
  await db.pool.query("delete from federated_graph_nodes where vault_id=$1", [
    vaultId,
  ]);
});

afterAll(async () => {
  if (!db) return;
  await db.pool.query("update vaults set enabled=false where id=$1", [vaultId]);
  await db.close();
});

describe.skipIf(!process.env.DATABASE_URL)(
  "the code graph of a pushed map",
  () => {
    const first = codeMap("1".repeat(40), ["entry", "helper"]);
    const second = codeMap("2".repeat(40), ["entry", "renamed"]);

    it("follows the map in use, under the path of its project", async () => {
      const { projectId, mapId } = await push(first);
      const [event] = await requests(projectId);
      expect(event!.payload).toEqual({
        projectId,
        mapId,
        commit: first.commit,
        ...identity,
      });
      await refresh(event!);

      expect(await status(projectId)).toMatchObject({
        commit: first.commit,
        codeGraph: {
          ...identity,
          mapId,
          status: "ACTIVE",
          sourceRevision: first.commit,
          provider: "akp-code-map",
          nodeCount: 3,
          edgeCount: 3,
        },
      });
      const [entry] = await named("entry");
      expect(entry).toMatchObject({
        authorizationPath: `projects/${slug}/src/entry.ts`,
        payload: { path: "src/entry.ts", commitSha: first.commit },
        projection: { lifecycle: "ACTIVE", freshness: "FRESH" },
      });
    });

    it("asks once for a map, and again when an earlier one returns", async () => {
      const { projectId } = await push(first);
      await push(first);
      expect(await requests(projectId)).toHaveLength(1);
      await refresh((await requests(projectId)).at(-1)!);
      await push(first);
      expect(await requests(projectId)).toHaveLength(1);

      await push(second);
      await refresh((await requests(projectId)).at(-1)!);
      expect(await named("helper")).toHaveLength(0);
      expect(await named("renamed")).toHaveLength(1);
      // The graph it replaced can be made again, so it is not kept.
      const kept = await db.pool.query(
        "select distinct revision from federated_graph_nodes where vault_id=$1",
        [vaultId],
      );
      expect(kept.rows).toHaveLength(1);

      await push(first);
      expect(await requests(projectId)).toHaveLength(3);
      await refresh((await requests(projectId)).at(-1)!);
      expect(await named("helper")).toHaveLength(1);
      expect((await state()).active).toMatchObject({
        sourceRevision: first.commit,
        freshness: "FRESH",
      });
    });

    it("leaves a map that is no longer in use alone", async () => {
      const { projectId } = await push(first);
      const [old] = await requests(projectId);
      await push(second);
      await refresh(old!);
      expect((await state()).active).toBeNull();
    });

    it("refuses the event of another vault", async () => {
      const { projectId } = await push(first);
      const [event] = await requests(projectId);
      await expect(
        refresh({ ...event!, vaultId: randomUUID() }),
      ).rejects.toThrow("CODE_GRAPH_REFRESH_SCOPE_MISMATCH");
    });

    it("keeps the last good graph, marked old, when a map cannot be read", async () => {
      const { projectId } = await push(first);
      await refresh((await requests(projectId)).at(-1)!);
      await push(second, "not a map");
      await expect(
        refresh((await requests(projectId)).at(-1)!),
      ).rejects.toThrow("CODE_MAP_UNREADABLE");
      expect(await status(projectId)).toMatchObject({
        commit: second.commit,
        codeGraph: { status: "DEGRADED", errorCode: "CODE_MAP_UNREADABLE" },
      });
      expect((await state()).active).toMatchObject({
        sourceRevision: first.commit,
        freshness: "STALE",
      });
    });
  },
);
