import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Postgres } from "@akp/postgres";

// `akp vault register` sends exactly this body to POST /v1/vaults; see
// apps/cli/src/vault-registration.ts.
const spaceId = "00000000-0000-0000-0000-000000000003";
const adminId = "00000000-0000-0000-0000-000000000002";
const adminToken = `vault-registration-${randomUUID()}`;
const viewerToken = `vault-registration-viewer-${randomUUID()}`;
const vaultKey = `cli-registration-${randomUUID().slice(0, 8)}`;

let app: FastifyInstance;
let db: Postgres;

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function registrationBody(key: string): Record<string, unknown> {
  return {
    vaultKey: key,
    name: "CLI registration fixture",
    spaceId,
    visibility: "PRIVATE",
    gitRepository: null,
    defaultBranch: "main",
    localPath: path.join(tmpdir(), key),
    contentRoots: ["."],
    sourceRoots: [],
    evalPack: {
      name: "generic",
      version: "1",
      enabled: true,
      criticalCases: [],
    },
  };
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required for integration tests.");
  }
  process.env.NODE_ENV = "test";
  db = new Postgres(process.env.DATABASE_URL);
  for (const [token, permissions] of [
    [adminToken, ["admin", "knowledge:read"]],
    [viewerToken, ["knowledge:read"]],
  ] as const) {
    await db.pool.query(
      `insert into api_tokens(user_id,token_hash,label,scopes)
       values($1,$2,'vault registration integration',$3::jsonb)`,
      [
        adminId,
        tokenHash(token),
        JSON.stringify({
          spaces: [{ spaceId, pathPrefix: null, permissions }],
        }),
      ],
    );
  }
  const module = await import("../src/server.js");
  app = module.buildServer();
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  if (db) {
    const vault = await db.pool.query<{ id: string }>(
      "select id from vaults where vault_key=$1",
      [vaultKey],
    );
    const vaultId = vault.rows[0]?.id;
    if (vaultId) {
      await db.pool.query("delete from audit_events where resource_id=$1", [
        vaultId,
      ]);
      await db.pool.query("delete from vault_memberships where vault_id=$1", [
        vaultId,
      ]);
      await db.pool.query("delete from vaults where id=$1", [vaultId]);
    }
    await db.pool.query("delete from api_tokens where token_hash=any($1)", [
      [tokenHash(adminToken), tokenHash(viewerToken)],
    ]);
    await db.close();
  }
});

describe("vault registration through the API", () => {
  it("refuses a credential without admin", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v1/vaults",
      headers: { authorization: `Bearer ${viewerToken}` },
      payload: registrationBody(`${vaultKey}-denied`),
    });
    expect(response.statusCode).toBe(403);
  });

  it("registers the vault, grants the registrant access and audits it", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v1/vaults",
      headers: {
        authorization: `Bearer ${adminToken}`,
        "idempotency-key": `register-${vaultKey}`,
      },
      payload: registrationBody(vaultKey),
    });
    expect(response.statusCode).toBe(201);
    const vault = response.json<{ vault: { id: string; vault_key: string } }>()
      .vault;
    expect(vault.vault_key).toBe(vaultKey);

    const visible = await app.inject({
      method: "GET",
      url: "/v1/vaults",
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(visible.statusCode).toBe(200);
    expect(
      visible
        .json<{ vaults: Array<{ id: string }> }>()
        .vaults.map((entry) => entry.id),
    ).toContain(vault.id);

    const audit = await db.pool.query<{ action: string; actor_id: string }>(
      "select action,actor_id from audit_events where resource_id=$1",
      [vault.id],
    );
    expect(audit.rows).toEqual([
      { action: "vault.register", actor_id: adminId },
    ]);
  });
});
