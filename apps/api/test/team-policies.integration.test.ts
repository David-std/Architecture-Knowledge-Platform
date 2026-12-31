import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { resolveGovernedActionDecision } from "@akp/contracts";
import {
  Postgres,
  grantVaultMembership,
  vaultGovernancePolicyRules,
  registerSourceConnector,
} from "@akp/postgres";
import { personWebSessionHeaders } from "./support/person-web-session.js";

const organizationId = randomUUID();
const spaceId = randomUUID();
const otherSpaceId = randomUUID();
const vaultId = randomUUID();
const otherVaultId = randomUUID();
const adminId = randomUUID();
const tokenHash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const token = `team-policy-${randomUUID()}`;
const wideToken = `team-policy-wide-${randomUUID()}`;
const tokenHeaders = { authorization: `Bearer ${token}` };
const wideHeaders = { authorization: `Bearer ${wideToken}` };

let app: FastifyInstance;
let db: Postgres;
let connectorId = "";
let sessionId = "";
let web: Record<string, string> = {};
let agent: { id: string; headers: Record<string, string> };
let plainAgent: { id: string; headers: Record<string, string> };

const request = (
  method: "GET" | "PUT" | "POST" | "DELETE",
  url: string,
  headers: Record<string, string>,
  payload?: Record<string, unknown>,
) => app.inject({ method, url, headers, ...(payload ? { payload } : {}) });

const setPolicy = (payload: Record<string, unknown>, headers = web) =>
  request("PUT", "/v1/team-policies", headers, { spaceId, ...payload });

const requestAction = (
  headers: Record<string, string>,
  payload: Record<string, unknown> = {},
  key = randomUUID(),
) =>
  request(
    "POST",
    `/v1/sessions/${sessionId}/ticket-actions`,
    { ...headers, "idempotency-key": key },
    {
      connectorId,
      action: "CREATE_ISSUE",
      target: "acme/sandbox",
      title: "Add metrics",
      body: "From the agent",
      ...payload,
    },
  );

async function issueAgent(allowedActions: string[]) {
  const issued = await request(
    "POST",
    `/v1/sessions/${sessionId}/agent-processes`,
    web,
    { label: `agent-${randomUUID().slice(0, 6)}`, allowedActions },
  );
  expect(issued.statusCode, issued.body).toBe(201);
  return {
    id: String(issued.json().principal.id),
    headers: { authorization: `Bearer ${String(issued.json().token)}` },
  };
}

async function pendingReview(inVault = vaultId): Promise<string> {
  const id = randomUUID();
  await db.pool.query(
    `insert into reviews(
       id,space_id,vault_id,branch_name,base_commit,head_commit,status,
       author_id,impact_manifest,validation_report
     ) values($1,$2,$3,$4,'base','head','PENDING',$5,$6::jsonb,'{}'::jsonb)`,
    [
      id,
      spaceId,
      inVault,
      `draft/${id}`,
      adminId,
      JSON.stringify({ proposedChanges: [{ path: "notes/a.md" }] }),
    ],
  );
  return id;
}

const requestChanges = (reviewId: string, headers: Record<string, string>) =>
  request("POST", `/v1/reviews/${reviewId}/decision`, headers, {
    decision: "REQUEST_CHANGES",
    reason: "Needs a source",
  });

describe("team governance policies", () => {
  beforeAll(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL is required for integration tests.");
    }
    process.env.NODE_ENV = "test";
    // The organizations of the other tests share this database.
    process.env.AKP_CONNECTOR_CREDENTIALS =
      "AKP_TP_GITHUB_READ=*,AKP_TP_GITHUB_WRITE=*";
    db = new Postgres(process.env.DATABASE_URL);
    await db.pool.query(
      "insert into organizations(id,slug,name) values($1,$2,'Team policies')",
      [organizationId, `tp-${organizationId.slice(0, 8)}`],
    );
    for (const id of [spaceId, otherSpaceId])
      await db.pool.query(
        `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
         values($1,$2,$3,'Team policies','PRIVATE',$4)`,
        [id, organizationId, `tp-${id.slice(0, 8)}`, `test/${id}`],
      );
    for (const id of [vaultId, otherVaultId])
      await db.pool.query(
        `insert into vaults(
           id,space_id,canonical_path,name,read_only,current_revision,vault_key,
           local_path,visibility,enabled
         ) values($1,$2,$3,'Policy vault',true,'rev-1',$4,$3,'PRIVATE',true)`,
        [id, spaceId, `/tmp/tp-${id}`, `tp-${id.slice(0, 8)}`],
      );
    await db.pool.query(
      "insert into users(id,email,display_name) values($1,$2,'Team admin')",
      [adminId, `${adminId}@example.test`],
    );
    await db.pool.query(
      `insert into memberships(user_id,space_id,role,path_prefix)
       values($1,$2,'ADMIN',null),($1,$3,'ADMIN',null)`,
      [adminId, spaceId, otherSpaceId],
    );
    for (const id of [vaultId, otherVaultId])
      await grantVaultMembership(db, {
        userId: adminId,
        vaultId: id,
        role: "ADMIN",
        pathPrefix: null,
      });
    const permissions = [
      "knowledge:read",
      "knowledge:propose",
      "knowledge:review",
      "admin",
    ];
    for (const [value, spaces] of [
      [token, [spaceId]],
      [wideToken, [spaceId, otherSpaceId]],
    ] as const)
      await db.pool.query(
        `insert into api_tokens(user_id,token_hash,label,scopes)
         values($1,$2,'team policy test',$3::jsonb)`,
        [
          adminId,
          tokenHash(value),
          JSON.stringify({
            spaces: spaces.map((id) => ({
              spaceId: id,
              pathPrefix: null,
              permissions,
            })),
          }),
        ],
      );
    connectorId = String(
      (
        await registerSourceConnector(db, {
          spaceId,
          vaultId,
          connectorKey: "tp-github",
          sourceSystem: "github",
          publicKeyPem: null,
          connectorMode: "PROVIDER_PULL",
          credentialRef: "AKP_TP_GITHUB_READ",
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
        })
      ).id,
    );
    app = (await import("../src/server.js")).buildServer();
    web = await personWebSessionHeaders(app, tokenHeaders);
    const enabled = await request(
      "PUT",
      `/v1/source-connectors/${connectorId}/write-back`,
      web,
      {
        enabled: true,
        writeCredentialRef: "AKP_TP_GITHUB_WRITE",
        actionSettings: { mergeMethod: "squash" },
      },
    );
    expect(enabled.statusCode, enabled.body).toBe(200);
    expect(enabled.json()).toMatchObject({
      mode: "DRY_RUN",
      actionSettings: { mergeMethod: "squash", createIssueTargets: [] },
    });
    const session = await request("POST", "/v1/sessions", web, {
      spaceId,
      vaultId,
      purpose: "Governed work",
      contextBudget: 2048,
    });
    expect(session.statusCode, session.body).toBe(201);
    sessionId = String(session.json().id);
    agent = await issueAgent([
      "workspace:read",
      "knowledge:read",
      "knowledge:review",
      "tickets:write",
    ]);
    plainAgent = await issueAgent(["workspace:read", "knowledge:read"]);
  });

  afterAll(async () => {
    if (app) await app.close();
    if (!db) return;
    await db.pool.query("delete from ticket_write_intents where vault_id=$1", [
      vaultId,
    ]);
    await db.pool.query("delete from api_tokens where user_id=$1", [adminId]);
    await db.pool.query(
      "update vaults set enabled=false where id=any($1::uuid[])",
      [[vaultId, otherVaultId]],
    );
    await db.close();
  });

  it("lists every action with its default and the fixed rules", async () => {
    const response = await request(
      "GET",
      `/v1/team-policies?spaceId=${spaceId}&vaultId=${vaultId}`,
      web,
    );
    expect(response.statusCode, response.body).toBe(200);
    const view = response.json();
    expect(view.actions).toHaveLength(12);
    expect(
      view.actions.find(
        (entry: { action: string }) => entry.action === "MERGE_PULL_REQUEST",
      ),
    ).toMatchObject({
      defaultDecision: "DENY",
      currentDecision: null,
      effectiveDecision: "DENY",
    });
    expect(view.fixedRules).toHaveLength(4);
    expect(view.agents.map((entry: { id: string }) => entry.id)).toContain(
      agent.id,
    );
    for (const headers of [agent.headers, plainAgent.headers])
      expect(
        (
          await request(
            "GET",
            `/v1/team-policies?spaceId=${spaceId}&vaultId=${vaultId}`,
            headers,
          )
        ).statusCode,
      ).toBe(403);
  });

  it("holds for the application whatever session it works in", async () => {
    const connectionId = randomUUID();
    const first = await issueAgent(["workspace:read", "knowledge:read"]);
    const second = await issueAgent(["workspace:read", "knowledge:read"]);
    await db.pool.query(
      `insert into agent_connections(id,user_id,kind,client_name,token_hash,lifetime_days)
       values($1,$2,'AGENT','Editor',$3,30)`,
      [connectionId, adminId, randomUUID().replaceAll("-", "").repeat(2)],
    );
    await db.pool.query(
      "update principals set connection_id=$2 where id=any($1::uuid[])",
      [[first.id, second.id], connectionId],
    );
    const decided = async (agentId: string) =>
      resolveGovernedActionDecision(
        await vaultGovernancePolicyRules(db.pool, vaultId),
        "REVIEW_DECISION",
        agentId,
      );
    const said = (agentPrincipalId: string, decision: string) =>
      setPolicy({
        vaultId,
        agentPrincipalId,
        action: "REVIEW_DECISION",
        decision,
      });
    expect((await said(first.id, "ALLOW")).statusCode).toBe(200);
    expect(await decided(second.id)).toBe("ALLOW");
    expect(await decided(agent.id)).toBe("DENY");
    // Said again of its new session, there is one rule and not two.
    expect((await said(second.id, "DENY")).statusCode).toBe(200);
    expect(await decided(first.id)).toBe("DENY");
    const view = (
      await request(
        "GET",
        `/v1/team-policies?spaceId=${spaceId}&vaultId=${vaultId}`,
        web,
      )
    ).json();
    expect(view.agentRules).toEqual([
      expect.objectContaining({ decision: "DENY", agentActive: true }),
    ]);
    // The application is offered once, not each of its sessions.
    expect(
      view.agents.filter(({ id }: { id: string }) =>
        [first.id, second.id].includes(id),
      ),
    ).toHaveLength(1);
    await db.pool.query(
      "delete from team_governance_policies where vault_id=$1",
      [vaultId],
    );
  });

  it("sets, overrides per agent, resets and audits a policy", async () => {
    const allowed = await setPolicy({
      vaultId,
      action: "CLOSE",
      decision: "ALLOW",
    });
    expect(allowed.statusCode, allowed.body).toBe(200);
    expect(allowed.json()).toMatchObject({ decision: "ALLOW", relaxed: true });
    const agentRule = await setPolicy({
      vaultId,
      agentPrincipalId: agent.id,
      action: "CLOSE",
      decision: "DENY",
    });
    expect(agentRule.statusCode, agentRule.body).toBe(200);
    const unsupported = await setPolicy({
      vaultId,
      action: "REVIEW_DECISION",
      decision: "REQUIRE_APPROVAL",
    });
    expect(unsupported.json().code).toBe("GOVERNANCE_DECISION_NOT_SUPPORTED");
    const foreignAgent = await setPolicy({
      vaultId: otherVaultId,
      agentPrincipalId: agent.id,
      action: "CLOSE",
      decision: "ALLOW",
    });
    expect(foreignAgent.json().code).toBe(
      "GOVERNANCE_AGENT_PRINCIPAL_NOT_FOUND",
    );
    const reset = await request(
      "DELETE",
      `/v1/team-policies?spaceId=${spaceId}&vaultId=${vaultId}&action=CLOSE`,
      web,
    );
    expect(reset.json()).toMatchObject({
      removed: true,
      defaultDecision: "REQUIRE_APPROVAL",
    });
    // The agent's own rule is another rule: resetting the vault rule keeps it.
    const view = (
      await request(
        "GET",
        `/v1/team-policies?spaceId=${spaceId}&vaultId=${vaultId}`,
        web,
      )
    ).json();
    expect(view.agentRules).toEqual([
      expect.objectContaining({
        agentPrincipalId: agent.id,
        action: "CLOSE",
        decision: "DENY",
      }),
    ]);
    const audit = await db.pool.query<{
      action: string;
      metadata: Record<string, unknown>;
    }>(
      `select action,metadata from audit_events
        where space_id=$1 and resource_type='team_governance_policy'
          and resource_id=$2 order by created_at`,
      [spaceId, `${vaultId}:*:CLOSE`],
    );
    expect(audit.rows).toEqual([
      {
        action: "team_policy.update",
        metadata: expect.objectContaining({
          previousDecision: null,
          decision: "ALLOW",
        }),
      },
      {
        action: "team_policy.reset",
        metadata: expect.objectContaining({ previousDecision: "ALLOW" }),
      },
    ]);
  });

  it("decides an agent's requested action by policy", async () => {
    expect((await requestAction(plainAgent.headers)).json().code).toBe(
      "PRINCIPAL_ROUTE_DENIED",
    );
    const key = randomUUID();
    const held = await requestAction(agent.headers, {}, key);
    expect(held.statusCode, held.body).toBe(201);
    expect(held.json()).toMatchObject({
      status: "PENDING_APPROVAL",
      actionType: "CREATE_ISSUE",
      reason: "AGENT_REQUEST",
      agentPrincipalId: agent.id,
      objectId: "acme/sandbox",
      actionParameters: {
        title: "Add metrics",
        body: expect.stringContaining(`akp-intent:${held.json().id}`),
      },
    });
    const replay = await requestAction(agent.headers, {}, key);
    expect(replay.json().id).toBe(held.json().id);

    for (const [decision, status] of [
      ["ALLOW", "READY"],
      ["DENY", "DENIED"],
    ] as const) {
      await setPolicy({
        vaultId,
        agentPrincipalId: agent.id,
        action: "CREATE_ISSUE",
        decision,
      });
      const decided = await requestAction(agent.headers);
      expect(decided.json()).toMatchObject({
        policyDecision: decision,
        status,
      });
    }
    const outside = await requestAction(agent.headers, {
      target: "other/repo",
    });
    expect(outside.statusCode).toBe(422);
    expect(outside.json().code).toBe("TICKET_CREATE_TARGET_NOT_ALLOWED");
    const unlinked = await requestAction(agent.headers, {
      action: "MERGE_PULL_REQUEST",
      externalRefId: randomUUID(),
    });
    expect(unlinked.json().code).toBe("TICKET_ACTION_TARGET_NOT_FOUND");
    // Neither an allowed agent nor its policy lets it approve a held intent.
    const decide = await request(
      "POST",
      `/v1/ticket-write-back/intents/${held.json().id}/decision`,
      agent.headers,
      { decision: "APPROVE", reason: "I checked it" },
    );
    expect(decide.statusCode).toBe(403);
  });

  it("lets an agent decide reviews only when the policy grants it", async () => {
    const reviewId = await pendingReview();
    const denied = await requestChanges(reviewId, agent.headers);
    expect(denied.statusCode, denied.body).toBe(403);
    expect(denied.json().code).toBe("TEAM_POLICY_DENIED");
    await setPolicy({
      vaultId,
      agentPrincipalId: agent.id,
      action: "REVIEW_DECISION",
      decision: "ALLOW",
    });
    const decided = await requestChanges(reviewId, agent.headers);
    expect(decided.statusCode, decided.body).toBe(200);
    expect(decided.json().status).toBe("CHANGES_REQUESTED");
    // The grant is for one agent with the issued action, in its own vault.
    const second = await pendingReview();
    expect((await requestChanges(second, plainAgent.headers)).json().code).toBe(
      "PRINCIPAL_ROUTE_DENIED",
    );
    const elsewhere = await pendingReview(otherVaultId);
    expect((await requestChanges(elsewhere, agent.headers)).json().code).toBe(
      "PATH_SCOPE_DENIED",
    );
    const audit = await db.pool.query<{ action: string; principal_id: string }>(
      `select action,principal_id::text from audit_events
        where resource_type='review' and resource_id=$1 order by created_at`,
      [reviewId],
    );
    expect(audit.rows).toEqual([
      { action: "review.agent_decision_denied", principal_id: agent.id },
      { action: "review.request_changes", principal_id: agent.id },
    ]);
  });

  it("opens governance to person API tokens only with the acknowledged toggle", async () => {
    const reviewId = await pendingReview();
    const toggle = { action: "PERSON_TOKEN_GOVERNANCE", decision: "ALLOW" };
    const refused = await requestChanges(reviewId, tokenHeaders);
    expect(refused.json().code).toBe("PERSON_TOKEN_GOVERNANCE_DENIED");
    // The token cannot open the door for itself.
    expect((await setPolicy(toggle, tokenHeaders)).json().code).toBe(
      "PERSON_TOKEN_GOVERNANCE_DENIED",
    );
    const unacknowledged = await setPolicy(toggle);
    expect(unacknowledged.statusCode).toBe(422);
    expect(unacknowledged.json()).toMatchObject({
      code: "TEAM_POLICY_RISK_ACKNOWLEDGEMENT_REQUIRED",
      warning: expect.stringContaining("WARNING"),
    });
    const enabled = await setPolicy({ ...toggle, acknowledgeRisk: true });
    expect(enabled.statusCode, enabled.body).toBe(200);
    const session = await request("GET", "/v1/auth/session", tokenHeaders);
    expect(session.json().actor.personTokenGovernanceAllowed).toBe(true);
    // A token that also reaches a space that did not opt in stays refused.
    expect((await requestChanges(reviewId, wideHeaders)).json().code).toBe(
      "PERSON_TOKEN_GOVERNANCE_DENIED",
    );
    const decided = await requestChanges(reviewId, tokenHeaders);
    expect(decided.statusCode, decided.body).toBe(200);
    await request(
      "DELETE",
      `/v1/team-policies?spaceId=${spaceId}&action=PERSON_TOKEN_GOVERNANCE`,
      web,
    );
    expect((await requestChanges(reviewId, tokenHeaders)).json().code).toBe(
      "PERSON_TOKEN_GOVERNANCE_DENIED",
    );
  });
});
