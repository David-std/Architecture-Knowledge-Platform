import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  Postgres,
  grantVaultMembership,
  registerSourceConnector,
} from "@akp/postgres";
import { personWebSessionHeaders } from "./support/person-web-session.js";

const spaceId = "00000000-0000-0000-0000-000000000003";
const vaultId = randomUUID();
const adminId = randomUUID();
const contributorId = randomUUID();
const adminToken = `twb-admin-${randomUUID()}`;
const contributorToken = `twb-contributor-${randomUUID()}`;
const tokenHash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const adminHeaders = { authorization: `Bearer ${adminToken}` };
const contributorHeaders = { authorization: `Bearer ${contributorToken}` };

let app: FastifyInstance;
let db: Postgres;
let connectorId = "";
let githubConnectorId = "";
let intentId = "";
let sessionId = "";

async function insertToken(
  userId: string,
  token: string,
  permissions: string[],
): Promise<void> {
  await db.pool.query(
    `insert into api_tokens(user_id,token_hash,label,scopes)
     values($1,$2,$3,$4::jsonb)`,
    [
      userId,
      tokenHash(token),
      "ticket write-back test",
      JSON.stringify({ spaces: [{ spaceId, pathPrefix: null, permissions }] }),
    ],
  );
}

describe("ticket write-back operator API", () => {
  beforeAll(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL is required for integration tests.");
    }
    process.env.NODE_ENV = "test";
    db = new Postgres(process.env.DATABASE_URL);
    await db.pool.query(
      `insert into vaults(
         id,space_id,canonical_path,name,read_only,current_revision,vault_key,
         local_path,visibility,enabled
       ) values($1,$2,$3,$4,true,'twb:initial',$5,$3,'PRIVATE',true)`,
      [
        vaultId,
        spaceId,
        `/tmp/twb-${vaultId}`,
        "Ticket write-back vault",
        `twb-${vaultId.slice(0, 8)}`,
      ],
    );
    await db.pool.query(
      `insert into users(id,email,display_name) values
         ($1,$2,'Write-back operator'),($3,$4,'Write-back contributor')`,
      [
        adminId,
        `${adminId}@example.test`,
        contributorId,
        `${contributorId}@example.test`,
      ],
    );
    await db.pool.query(
      `insert into memberships(user_id,space_id,role,path_prefix) values
         ($1,$3,'ADMIN',null),($2,$3,'CONTRIBUTOR',null)`,
      [adminId, contributorId, spaceId],
    );
    await grantVaultMembership(db, {
      userId: adminId,
      vaultId,
      role: "ADMIN",
      pathPrefix: null,
    });
    await grantVaultMembership(db, {
      userId: contributorId,
      vaultId,
      role: "CONTRIBUTOR",
      pathPrefix: null,
    });
    await insertToken(adminId, adminToken, [
      "knowledge:read",
      "knowledge:propose",
      "source:read",
      "admin",
    ]);
    await insertToken(contributorId, contributorToken, [
      "knowledge:read",
      "knowledge:propose",
      "source:read",
    ]);
    const connector = await registerSourceConnector(db, {
      spaceId,
      vaultId,
      connectorKey: "twb-api-jira",
      sourceSystem: "jira",
      publicKeyPem: null,
      connectorMode: "PROVIDER_PULL",
      credentialRef: "AKP_TWB_JIRA_READ",
      providerConfig: { baseUrl: "https://sandbox.atlassian.net" },
      descriptor: {
        schemaVersion: 1,
        sourceSystem: "jira",
        checkpointModel: "OPAQUE_CURSOR",
        contentTrust: "UNTRUSTED_EXTERNAL",
        replication: "REFERENCE",
        writeBack: "NONE",
      },
    });
    connectorId = String(connector.id);
    const github = await registerSourceConnector(db, {
      spaceId,
      vaultId,
      connectorKey: "twb-api-github",
      sourceSystem: "github",
      publicKeyPem: null,
      connectorMode: "PROVIDER_PULL",
      credentialRef: "AKP_TWB_GITHUB_READ",
      providerConfig: {
        repositories: ["acme/sandbox"],
        authorizationScheme: "BEARER",
      },
      descriptor: {
        schemaVersion: 1,
        sourceSystem: "github",
        checkpointModel: "OPAQUE_CURSOR",
        contentTrust: "UNTRUSTED_EXTERNAL",
        replication: "REFERENCE",
        writeBack: "NONE",
      },
    });
    githubConnectorId = String(github.id);
    intentId = randomUUID();
    await db.pool.query(
      `insert into ticket_write_intents(
         id,space_id,vault_id,connector_id,provider,object_id,ticket_key,
         action_type,target_category,reason,policy_decision,status,
         idempotency_key,observed
       ) values($1,$2,$3,$4,'jira','10001','KAN-1','CLOSE','DONE',
                'VERIFIED_COMPLETION','REQUIRE_APPROVAL','PENDING_APPROVAL',
                $5,'{"status":"In Progress"}'::jsonb)`,
      [
        intentId,
        spaceId,
        vaultId,
        connectorId,
        `ticket-write:test:${intentId}`,
      ],
    );
    const module = await import("../src/server.js");
    app = module.buildServer();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (!db) return;
    await db.pool.query("delete from ticket_write_intents where vault_id=$1", [
      vaultId,
    ]);
    await db.pool.query(
      "delete from ticket_write_back_policies where vault_id=$1",
      [vaultId],
    );
    await db.pool.query(
      "delete from source_connector_registrations where id=any($1::uuid[])",
      [[connectorId, githubConnectorId]],
    );
    if (sessionId) {
      await db.pool.query("delete from agent_sessions where id=$1", [
        sessionId,
      ]);
    }
    await db.pool.query(
      "delete from api_tokens where token_hash=any($1::text[])",
      [[tokenHash(adminToken), tokenHash(contributorToken)]],
    );
    await db.pool.query(
      "delete from memberships where user_id=any($1::uuid[]) and space_id=$2",
      [[adminId, contributorId], spaceId],
    );
    await db.pool.query("update vaults set enabled=false where id=$1", [
      vaultId,
    ]);
    await db.close();
  });

  it("restricts the operator surface to whole-vault admins", async () => {
    const denied = await app.inject({
      method: "GET",
      url: `/v1/ticket-write-back/intents?spaceId=${spaceId}&vaultId=${vaultId}`,
      headers: contributorHeaders,
    });
    expect(denied.statusCode).toBe(403);

    const pending = await app.inject({
      method: "GET",
      url: `/v1/ticket-write-back/intents?spaceId=${spaceId}&vaultId=${vaultId}&status=PENDING_APPROVAL`,
      headers: adminHeaders,
    });
    expect(pending.statusCode).toBe(200);
    expect(pending.json().intents).toEqual([
      expect.objectContaining({
        id: intentId,
        actionType: "CLOSE",
        status: "PENDING_APPROVAL",
        ticketKey: "KAN-1",
      }),
    ]);
  });

  it("configures write-back with a separate write credential only", async () => {
    const same = await app.inject({
      method: "PUT",
      url: `/v1/source-connectors/${connectorId}/write-back`,
      headers: adminHeaders,
      payload: { enabled: true, writeCredentialRef: "AKP_TWB_JIRA_READ" },
    });
    expect(same.statusCode).toBe(422);
    expect(same.json().code).toBe("TICKET_WRITE_CREDENTIAL_MUST_DIFFER");

    const enabled = await app.inject({
      method: "PUT",
      url: `/v1/source-connectors/${connectorId}/write-back`,
      headers: adminHeaders,
      payload: { enabled: true, writeCredentialRef: "AKP_TWB_JIRA_WRITE" },
    });
    expect(enabled.statusCode).toBe(200);
    expect(enabled.json()).toMatchObject({
      writeBack: "BOUNDED_ACTIONS",
      enabled: true,
      mode: "DRY_RUN",
      writeCredentialRef: "AKP_TWB_JIRA_WRITE",
      authorizationScheme: "BASIC",
    });

    const closeAllowed = await app.inject({
      method: "PUT",
      url: "/v1/ticket-write-back/policies",
      headers: adminHeaders,
      payload: { spaceId, vaultId, actionType: "CLOSE", decision: "ALLOW" },
    });
    expect(closeAllowed.statusCode).toBe(422);
    expect(closeAllowed.json().code).toBe("TICKET_CLOSE_REQUIRES_APPROVAL");

    const commentAllowed = await app.inject({
      method: "PUT",
      url: "/v1/ticket-write-back/policies",
      headers: adminHeaders,
      payload: { spaceId, vaultId, actionType: "COMMENT", decision: "ALLOW" },
    });
    expect(commentAllowed.statusCode).toBe(200);
    const policies = await app.inject({
      method: "GET",
      url: `/v1/ticket-write-back/policies?spaceId=${spaceId}&vaultId=${vaultId}`,
      headers: adminHeaders,
    });
    expect(policies.json().vaultDefaults).toEqual({
      COMMENT: "ALLOW",
      TRANSITION: "REQUIRE_APPROVAL",
      CLOSE: "REQUIRE_APPROVAL",
    });
  });

  it("configures GitHub write-back with a Bearer token and work-state labels", async () => {
    const url = `/v1/source-connectors/${githubConnectorId}/write-back`;
    const raw = await app.inject({
      method: "PUT",
      url,
      headers: adminHeaders,
      payload: {
        enabled: true,
        writeCredentialRef: "AKP_TWB_GITHUB_WRITE",
        authorizationScheme: "RAW",
      },
    });
    expect(raw.statusCode).toBe(422);
    expect(raw.json().code).toBe("TICKET_WRITE_GITHUB_BEARER_REQUIRED");
    const same = await app.inject({
      method: "PUT",
      url,
      headers: adminHeaders,
      payload: {
        enabled: true,
        writeCredentialRef: "AKP_TWB_GITHUB_WRITE",
        workStateLabels: { inProgress: "akp:done" },
      },
    });
    expect(same.statusCode).toBe(422);
    expect(same.json().code).toBe("TICKET_WRITE_LABELS_MUST_DIFFER");
    const spaced = await app.inject({
      method: "PUT",
      url,
      headers: adminHeaders,
      payload: {
        enabled: true,
        writeCredentialRef: "AKP_TWB_GITHUB_WRITE",
        workStateLabels: { completed: "has space" },
      },
    });
    expect(spaced.statusCode).toBe(400);
    const jiraLabels = await app.inject({
      method: "PUT",
      url: `/v1/source-connectors/${connectorId}/write-back`,
      headers: adminHeaders,
      payload: {
        enabled: true,
        writeCredentialRef: "AKP_TWB_JIRA_WRITE",
        workStateLabels: { inProgress: "wip" },
      },
    });
    expect(jiraLabels.statusCode).toBe(422);
    expect(jiraLabels.json().code).toBe("TICKET_WRITE_LABELS_GITHUB_ONLY");

    const enabled = await app.inject({
      method: "PUT",
      url,
      headers: adminHeaders,
      payload: {
        enabled: true,
        writeCredentialRef: "AKP_TWB_GITHUB_WRITE",
        workStateLabels: { inProgress: "akp:working" },
      },
    });
    expect(enabled.statusCode).toBe(200);
    expect(enabled.json()).toEqual({
      connectorId: githubConnectorId,
      provider: "github",
      writeBack: "BOUNDED_ACTIONS",
      enabled: true,
      mode: "DRY_RUN",
      writeCredentialRef: "AKP_TWB_GITHUB_WRITE",
      authorizationScheme: "BEARER",
      workStateLabels: { inProgress: "akp:working", completed: "akp:done" },
    });
    const read = await app.inject({
      method: "GET",
      url,
      headers: adminHeaders,
    });
    expect(read.json()).toEqual(enabled.json());
  });

  it("lets only a human principal decide an intent", async () => {
    const session = await app.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: adminHeaders,
      payload: {
        spaceId,
        vaultId,
        purpose: "Agent that must not approve its own ticket write",
        contextBudget: 2048,
      },
    });
    expect(session.statusCode).toBe(201);
    sessionId = String(session.json().id);
    const issued = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/agent-processes`,
      headers: adminHeaders,
      payload: {
        label: "Self-approving agent",
        allowedActions: ["workspace:read", "knowledge:read"],
      },
    });
    expect(issued.statusCode).toBe(201);
    const agentHeaders = {
      authorization: `Bearer ${String(issued.json().token)}`,
    };
    const agentDecision = await app.inject({
      method: "POST",
      url: `/v1/ticket-write-back/intents/${intentId}/decision`,
      headers: agentHeaders,
      payload: { decision: "APPROVE", reason: "I verified it myself" },
    });
    expect(agentDecision.statusCode).toBe(403);

    const contributorDecision = await app.inject({
      method: "POST",
      url: `/v1/ticket-write-back/intents/${intentId}/decision`,
      headers: contributorHeaders,
      payload: { decision: "APPROVE", reason: "Looks right" },
    });
    expect(contributorDecision.statusCode).toBe(403);

    const approved = await app.inject({
      method: "POST",
      url: `/v1/ticket-write-back/intents/${intentId}/decision`,
      headers: await personWebSessionHeaders(app, adminHeaders),
      payload: { decision: "APPROVE", reason: "Evidence and tests verified" },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({
      status: "READY",
      decisionReason: "Evidence and tests verified",
    });

    const again = await app.inject({
      method: "POST",
      url: `/v1/ticket-write-back/intents/${intentId}/decision`,
      headers: await personWebSessionHeaders(app, adminHeaders),
      payload: { decision: "REJECT", reason: "Changed my mind" },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe("TICKET_WRITE_INTENT_NOT_PENDING");

    const audit = await db.pool.query<{ action: string }>(
      `select action from audit_events
        where resource_type='ticket_write_intent' and resource_id=$1`,
      [intentId],
    );
    expect(audit.rows.map((row) => row.action)).toEqual([
      "ticket_write_intent.approve",
    ]);
  });
});
