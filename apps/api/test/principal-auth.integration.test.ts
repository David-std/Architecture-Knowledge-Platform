import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { Postgres, grantVaultMembership } from "@akp/postgres";
import { buildServer } from "../src/server.js";

const databaseUrl = process.env.DATABASE_URL;
const run = databaseUrl ? describe : describe.skip;
const tokenHash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

run("principal identity", () => {
  const db = new Postgres(databaseUrl!);
  const app = buildServer();
  const humanToken = `principal-human-${randomUUID()}`;
  const humanHeaders = { authorization: `Bearer ${humanToken}` };
  const orgId = randomUUID();
  const userId = randomUUID();
  const spaceId = randomUUID();
  const vaultId = randomUUID();
  const siblingVaultId = randomUUID();
  let sessionId = "";

  beforeAll(async () => {
    await app.ready();
    await db.pool.query(
      `insert into organizations(id,slug,name) values($1,$2,$3)`,
      [orgId, `principal-${orgId}`, "Principal fixture"],
    );
    await db.pool.query(
      `insert into users(id,email,display_name) values($1,$2,$3)`,
      [userId, `principal-${userId}@example.test`, "Principal Human"],
    );
    await db.pool.query(
      `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
       values($1,$2,$3,$4,'TEAM','')`,
      [spaceId, orgId, `principal-${spaceId}`, "Principal space"],
    );
    await db.pool.query(
      `insert into memberships(user_id,space_id,role) values($1,$2,'ADMIN')`,
      [userId, spaceId],
    );
    await db.pool.query(
      `insert into vaults(id,space_id,canonical_path,name,vault_key,local_path,read_only,visibility,enabled)
       values($1,$2,$3,$4,$5,$3,true,'TEAM',true)`,
      [
        vaultId,
        spaceId,
        `/tmp/principal-${vaultId}`,
        "Principal vault",
        `principal-${vaultId.slice(0, 8)}`,
      ],
    );
    await db.pool.query(
      `insert into vaults(id,space_id,canonical_path,name,vault_key,local_path,read_only,visibility,enabled)
       values($1,$2,$3,$4,$5,$3,true,'TEAM',true)`,
      [
        siblingVaultId,
        spaceId,
        `/tmp/principal-sibling-${siblingVaultId}`,
        "Principal sibling vault",
        `principal-sibling-${siblingVaultId.slice(0, 8)}`,
      ],
    );
    await grantVaultMembership(db, {
      userId,
      vaultId,
      role: "ADMIN",
      pathPrefix: null,
      permissions: [
        "knowledge:read",
        "source:read",
        "source:write",
        "knowledge:propose",
        "knowledge:review",
        "eval:run",
        "admin",
      ],
    });
    await grantVaultMembership(db, {
      userId,
      vaultId: siblingVaultId,
      role: "ADMIN",
      pathPrefix: null,
      permissions: [
        "knowledge:read",
        "source:read",
        "source:write",
        "knowledge:propose",
        "knowledge:review",
        "eval:run",
        "admin",
      ],
    });
    await db.pool.query(
      `insert into api_tokens(user_id,token_hash,label,scopes)
       values($1,$2,$3,$4::jsonb)`,
      [
        userId,
        tokenHash(humanToken),
        "principal human",
        JSON.stringify({
          spaces: [
            {
              spaceId,
              pathPrefix: null,
              permissions: [
                "knowledge:read",
                "source:read",
                "source:write",
                "knowledge:propose",
                "knowledge:review",
                "eval:run",
                "admin",
              ],
            },
          ],
        }),
      ],
    );
  });

  afterAll(async () => {
    await app.close();
    await db.pool.query(
      "delete from audit_events where actor_id=$1 or principal_id in (select id from principals where user_id=$1)",
      [userId],
    );
    // Sessions own claims and AGENT_PROCESS principals. Delete that durable
    // workspace state first so principal cleanup cannot violate claim fencing
    // foreign keys introduced by the principal-bound coordination schema.
    await db.pool.query("delete from agent_sessions where actor_id=$1", [
      userId,
    ]);
    await db.pool.query("delete from principals where user_id=$1", [userId]);
    await db.pool.query("delete from api_tokens where user_id=$1", [userId]);
    await db.pool.query("delete from vault_memberships where user_id=$1", [
      userId,
    ]);
    await db.pool.query("delete from memberships where user_id=$1", [userId]);
    await db.pool.query("delete from users where id=$1", [userId]);
    await db.pool.query(
      "update vaults set enabled=false where id=any($1::uuid[])",
      [[vaultId, siblingVaultId]],
    );
    await db.close();
  });

  it("issues a session-bound agent principal with narrowed authority and revocable identity", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: humanHeaders,
      payload: {
        purpose: "Principal-bound workspace",
        contextBudget: 2048,
        spaceId,
        vaultId,
      },
    });
    expect(created.statusCode).toBe(201);
    sessionId = String(created.json().id);

    const other = await app.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: humanHeaders,
      payload: {
        purpose: "Other parent workspace",
        contextBudget: 2048,
        spaceId,
        vaultId,
      },
    });
    expect(other.statusCode).toBe(201);
    const otherSessionId = String(other.json().id);

    const issued = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/agent-processes`,
      headers: {
        ...humanHeaders,
        "idempotency-key": "agent-secret-must-not-be-journaled",
      },
      payload: {
        label: "Compiler worker",
        allowedActions: [
          "workspace:read",
          "workspace:claim",
          "workspace:handoff",
          "workspace:event:append",
          "knowledge:read",
          "knowledge:propose",
        ],
      },
    });
    expect(issued.statusCode).toBe(201);
    const issuance = issued.json() as {
      token: string;
      principal: {
        id: string;
        kind: string;
        parentPrincipalId: string;
        sessionId: string;
        vaultId: string;
        policyRevision: number;
        allowedActions: string[];
        roles: string[];
        scopes: { spaces?: Array<{ permissions?: string[] }> };
        createdAt: string;
        expiresAt: string;
        revoked: boolean;
      };
    };
    expect(issuance.token.length).toBeGreaterThan(30);
    expect(issuance.principal).toMatchObject({
      kind: "AGENT_PROCESS",
      sessionId,
      vaultId,
      policyRevision: 1,
    });
    expect(issuance.principal.allowedActions).not.toContain("workspace:create");
    expect(issuance.principal.allowedActions).not.toContain(
      "workspace:manage-participants",
    );
    expect(issuance.principal.roles).toEqual(["AGENT_PROCESS"]);
    expect(issuance.principal.revoked).toBe(false);
    expect(
      new Date(issuance.principal.createdAt).getTime(),
    ).toBeLessThanOrEqual(Date.now());
    expect(new Date(issuance.principal.expiresAt).getTime()).toBeGreaterThan(
      Date.now(),
    );
    expect(
      issuance.principal.scopes.spaces?.flatMap(
        (scope) => scope.permissions ?? [],
      ),
    ).not.toEqual(expect.arrayContaining(["knowledge:review", "admin"]));

    const humanPrincipal = await db.pool.query<{ id: string }>(
      "select id from principals where kind='HUMAN' and user_id=$1",
      [userId],
    );
    expect(issuance.principal.parentPrincipalId).toBe(
      humanPrincipal.rows[0]?.id,
    );

    const durableCredential = await db.pool.query<{
      token_hash: string;
      scopes: { spaces?: Array<{ permissions?: string[] }> };
    }>(
      "select token_hash,scopes from principal_credentials where principal_id=$1",
      [issuance.principal.id],
    );
    expect(durableCredential.rows[0]?.token_hash).toBe(
      tokenHash(issuance.token),
    );
    expect(durableCredential.rows[0]?.token_hash).not.toBe(issuance.token);
    expect(
      durableCredential.rows[0]?.scopes.spaces?.flatMap(
        (scope) => scope.permissions ?? [],
      ),
    ).not.toEqual(expect.arrayContaining(["knowledge:review", "admin"]));
    const idempotencyLeak = await db.pool.query(
      `select 1 from idempotency_records
        where operation like '%/agent-processes%'`,
    );
    expect(idempotencyLeak.rowCount).toBe(0);

    const agentHeaders = { authorization: `Bearer ${issuance.token}` };
    const identity = await app.inject({
      method: "GET",
      url: "/v1/auth/session",
      headers: agentHeaders,
    });
    expect(identity.statusCode).toBe(200);
    expect(identity.json()).toMatchObject({
      actor: {
        id: userId,
        authenticationKind: "PRINCIPAL_TOKEN",
        principalId: issuance.principal.id,
        principalKind: "AGENT_PROCESS",
        parentPrincipalId: issuance.principal.parentPrincipalId,
        principalSessionId: sessionId,
        principalVaultId: vaultId,
      },
    });

    const ownState = await app.inject({
      method: "GET",
      url: `/v1/sessions/${sessionId}/state`,
      headers: agentHeaders,
    });
    expect(ownState.statusCode).toBe(200);
    const otherState = await app.inject({
      method: "GET",
      url: `/v1/sessions/${otherSessionId}/state`,
      headers: agentHeaders,
    });
    expect(otherState.statusCode).toBe(404);

    const crossVaultSearch = await app.inject({
      method: "POST",
      url: "/v1/search",
      headers: agentHeaders,
      payload: {
        query: "cross vault escape",
        spaceId,
        vaultId: siblingVaultId,
      },
    });
    expect(crossVaultSearch.statusCode).toBe(403);
    expect(crossVaultSearch.json()).toMatchObject({
      code: "PRINCIPAL_VAULT_SCOPE_DENIED",
    });

    const ambientReadDenied = await app.inject({
      method: "GET",
      url: "/v1/indexes",
      headers: agentHeaders,
    });
    expect(ambientReadDenied.statusCode).toBe(403);
    expect(ambientReadDenied.json()).toMatchObject({
      code: "PRINCIPAL_ROUTE_DENIED",
    });

    const crossVaultProposal = await app.inject({
      method: "POST",
      url: "/v1/proposals",
      headers: agentHeaders,
      payload: {
        spaceId,
        vaultId: siblingVaultId,
        summary: "must remain outside sibling vault",
        changes: [
          {
            path: "agent-scope-proof.md",
            content:
              "---\nid: AGENT-SCOPE-PROOF\ntitle: Agent scope proof\ntype: note\n---\nDenied cross-vault proposal.\n",
          },
        ],
      },
    });
    expect(crossVaultProposal.statusCode).toBe(403);
    expect(crossVaultProposal.json()).toMatchObject({
      code: "PRINCIPAL_VAULT_SCOPE_DENIED",
    });

    const createDenied = await app.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: agentHeaders,
      payload: {
        purpose: "Escaped agent workspace",
        contextBudget: 1024,
        spaceId,
        vaultId,
      },
    });
    expect(createDenied.statusCode).toBe(403);
    expect(createDenied.json()).toMatchObject({
      code: "PRINCIPAL_ROUTE_DENIED",
    });

    const participantsDenied = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/participants`,
      headers: agentHeaders,
      payload: { userId },
    });
    expect(participantsDenied.statusCode).toBe(403);
    expect(participantsDenied.json()).toMatchObject({
      code: "PRINCIPAL_ROUTE_DENIED",
    });

    const webEscalation = await app.inject({
      method: "POST",
      url: "/v1/auth/session",
      headers: agentHeaders,
      payload: {},
    });
    // No credential opens a Web session; only interactive sign-in does.
    expect(webEscalation.statusCode).toBe(410);
    expect(webEscalation.json()).toMatchObject({
      code: "WEB_SESSION_TOKEN_EXCHANGE_REMOVED",
    });

    const credentialEvent = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/events`,
      headers: agentHeaders,
      payload: {
        eventType: "DECISION_CANDIDATE",
        payload: {
          title: "Bridge escalation",
          steps: ["Join the incident bridge with PIN 5830-1176."],
        },
      },
    });
    expect(credentialEvent.statusCode).toBe(422);
    expect(credentialEvent.json()).toMatchObject({
      code: "AGENT_WRITE_CREDENTIAL_BLOCKED",
      action: "workspace:event:append",
      findings: [{ path: "$.payload.steps[0]", kind: "LABELLED_CREDENTIAL" }],
    });
    expect(credentialEvent.body).not.toContain("5830-1176");
    const storedCredential = await db.pool.query(
      "select 1 from workspace_events where session_id=$1 and payload::text like '%5830-1176%'",
      [sessionId],
    );
    expect(storedCredential.rowCount).toBe(0);

    const plainEvent = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/events`,
      headers: agentHeaders,
      payload: {
        eventType: "DECISION_CANDIDATE",
        payload: {
          title: "Bridge escalation",
          steps: ["Ask the on-call lead for the bridge PIN by voice."],
        },
      },
    });
    expect(plainEvent.statusCode).toBe(201);

    // Reading one document by id: the agent's own vault only, and the same
    // trust floor its knowledge base sets for retrieval.
    const insertDocument = (id: string, vault: string, trust: string) =>
      db.pool.query(
        `insert into knowledge_documents(id,space_id,vault_id,path,title,type,lifecycle,trust_tier,
                                         current_revision,body_cache,frontmatter,content_hash)
         values($1,$2,$3,$4,$4,'note','ACTIVE',$5,'r1','Body','{}'::jsonb,$6)`,
        [id, spaceId, vault, `notes/${id}.md`, trust, tokenHash(id)],
      );
    const reviewedId = randomUUID();
    const unreviewedId = randomUUID();
    const siblingId = randomUUID();
    await insertDocument(reviewedId, vaultId, "HUMAN_REVIEWED");
    await insertDocument(unreviewedId, vaultId, "MACHINE_SUPPORTED");
    await insertDocument(siblingId, siblingVaultId, "HUMAN_REVIEWED");
    await db.pool.query(
      `update vaults set retrieval_config=jsonb_set(coalesce(retrieval_config,'{}'::jsonb),
         '{settings}','{"agents":{"minimumTrust":"HUMAN_REVIEWED"}}'::jsonb) where id=$1`,
      [vaultId],
    );
    const readDocument = (id: string, headers: Record<string, string>) =>
      app.inject({ method: "GET", url: `/v1/documents/${id}`, headers });
    const secondReviewedId = randomUUID();
    await insertDocument(secondReviewedId, vaultId, "HUMAN_REVIEWED");
    for (const target of [secondReviewedId, unreviewedId])
      await db.pool.query(
        `insert into knowledge_relations(id,space_id,from_document_id,to_document_id,relation_type,provenance)
         values($1,$2,$3,$4,'RELATED_TO','EXPLICIT')`,
        [randomUUID(), spaceId, reviewedId, target],
      );
    const related = async (headers: Record<string, string>) => {
      const response = await readDocument(reviewedId, headers);
      expect(response.statusCode).toBe(200);
      return response
        .json<{ relations: Array<{ id: string }> }>()
        .relations.map(({ id }) => id)
        .sort();
    };
    // The floor also bounds the related documents it names.
    expect(await related(agentHeaders)).toEqual([secondReviewedId]);
    expect(await related(humanHeaders)).toEqual(
      [secondReviewedId, unreviewedId].sort(),
    );
    // An earlier revision is no way around the floor.
    expect(
      (
        await readDocument(
          `${unreviewedId}?revision=${"0".repeat(40)}`,
          agentHeaders,
        )
      ).statusCode,
    ).toBe(403);
    const belowFloor = await readDocument(unreviewedId, agentHeaders);
    expect(belowFloor.statusCode).toBe(403);
    expect(belowFloor.json()).toMatchObject({
      code: "AGENT_TRUST_FLOOR_DENIED",
    });
    expect(belowFloor.body).not.toContain("Body");
    expect((await readDocument(siblingId, agentHeaders)).statusCode).toBe(404);
    // The person is not bound by the agent floor or the agent's vault.
    expect((await readDocument(unreviewedId, humanHeaders)).statusCode).toBe(
      200,
    );
    expect((await readDocument(siblingId, humanHeaders)).statusCode).toBe(200);
    await db.pool.query(
      "delete from knowledge_relations where from_document_id=$1",
      [reviewedId],
    );
    await db.pool.query(
      "delete from knowledge_documents where id=any($1::uuid[])",
      [[reviewedId, secondReviewedId, unreviewedId, siblingId]],
    );

    const claim = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/claims`,
      headers: agentHeaders,
      payload: { workKey: "agent:compiler", leaseSeconds: 120 },
    });
    expect(claim.statusCode).toBe(201);
    const audit = await db.pool.query<{
      actor_id: string;
      principal_id: string;
    }>(
      `select actor_id,principal_id from audit_events
        where action='workspace.claim.acquire'
        order by id desc limit 1`,
    );
    expect(audit.rows[0]).toMatchObject({
      actor_id: userId,
      principal_id: issuance.principal.id,
    });

    const agentPrincipalIds = [issuance.principal.id];
    for (const [index, workKey] of [
      "agent:reviewer",
      "agent:local-ci",
    ].entries()) {
      const extraIssued = await app.inject({
        method: "POST",
        url: `/v1/sessions/${sessionId}/agent-processes`,
        headers: humanHeaders,
        payload: {
          label: `Distinct audit agent ${index + 2}`,
          allowedActions: [
            "workspace:read",
            "workspace:claim",
            "knowledge:read",
          ],
        },
      });
      expect(extraIssued.statusCode).toBe(201);
      const extra = extraIssued.json() as {
        token: string;
        principal: { id: string; parentPrincipalId: string };
      };
      expect(extra.principal.parentPrincipalId).toBe(
        humanPrincipal.rows[0]?.id,
      );
      expect(agentPrincipalIds).not.toContain(extra.principal.id);
      agentPrincipalIds.push(extra.principal.id);

      const extraClaim = await app.inject({
        method: "POST",
        url: `/v1/sessions/${sessionId}/claims`,
        headers: { authorization: `Bearer ${extra.token}` },
        payload: { workKey, leaseSeconds: 120 },
      });
      expect(extraClaim.statusCode).toBe(201);
    }
    const auditedPrincipals = await db.pool.query<{ principal_id: string }>(
      `select distinct principal_id
         from audit_events
        where resource_type='agent_session'
          and resource_id=$1
          and principal_id is not null`,
      [sessionId],
    );
    const distinctAuditPrincipals = new Set(
      auditedPrincipals.rows.map((row) => row.principal_id),
    );
    expect(distinctAuditPrincipals.has(humanPrincipal.rows[0]!.id)).toBe(true);
    for (const principalId of agentPrincipalIds) {
      expect(distinctAuditPrincipals.has(principalId)).toBe(true);
    }
    expect(
      new Set([humanPrincipal.rows[0]!.id, ...agentPrincipalIds]).size,
    ).toBe(4);

    const revoked = await app.inject({
      method: "POST",
      url: `/v1/agent-processes/${issuance.principal.id}/revoke`,
      headers: humanHeaders,
    });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json()).toMatchObject({
      principal: {
        id: issuance.principal.id,
        state: "REVOKED",
        policyRevision: 2,
      },
    });
    const revocationEvent = await db.pool.query<{
      event_type: string;
      resource_id: string;
      space_id: string;
      vault_id: string;
      correlation_id: string;
      payload: {
        principalId: string;
        parentPrincipalId: string;
        sessionId: string;
        kind: string;
        policyRevision: number;
      };
    }>(
      `select event_type,resource_id,space_id,vault_id,correlation_id,payload
         from event_outbox
        where event_type='PrincipalRevoked' and resource_id=$1
        order by occurred_at desc limit 1`,
      [issuance.principal.id],
    );
    expect(revocationEvent.rows[0]).toMatchObject({
      event_type: "PrincipalRevoked",
      resource_id: issuance.principal.id,
      space_id: spaceId,
      vault_id: vaultId,
      correlation_id: sessionId,
      payload: {
        principalId: issuance.principal.id,
        parentPrincipalId: issuance.principal.parentPrincipalId,
        sessionId,
        kind: "AGENT_PROCESS",
        policyRevision: 2,
      },
    });

    const afterRevocation = await app.inject({
      method: "GET",
      url: `/v1/sessions/${sessionId}/state`,
      headers: agentHeaders,
    });
    expect(afterRevocation.statusCode).toBe(401);
    expect(afterRevocation.json()).toMatchObject({ code: "INVALID_TOKEN" });

    const siblingIssued = await app.inject({
      method: "POST",
      url: `/v1/sessions/${sessionId}/agent-processes`,
      headers: humanHeaders,
      payload: {
        label: "Parent revocation child",
        allowedActions: ["workspace:read", "knowledge:read"],
      },
    });
    expect(siblingIssued.statusCode).toBe(201);
    const siblingCredential = siblingIssued.json() as {
      token: string;
      principal: { id: string };
    };

    // Revoke only the HUMAN authority root. The child row intentionally remains
    // ACTIVE so this proves authentication follows the parent edge rather than
    // relying on a cascade that may be delayed or absent.
    await db.pool.query(
      `update principals
          set state='REVOKED',revoked_at=now(),policy_revision=policy_revision+1
        where id=$1 and kind='HUMAN'`,
      [humanPrincipal.rows[0]?.id],
    );
    const childState = await db.pool.query<{ state: string }>(
      "select state from principals where id=$1",
      [siblingCredential.principal.id],
    );
    expect(childState.rows[0]?.state).toBe("ACTIVE");

    const afterParentRevocation = await app.inject({
      method: "GET",
      url: `/v1/sessions/${sessionId}/state`,
      headers: { authorization: `Bearer ${siblingCredential.token}` },
    });
    expect(afterParentRevocation.statusCode).toBe(401);
    expect(afterParentRevocation.json()).toMatchObject({
      code: "INVALID_TOKEN",
    });
  });
});
